"""A Nemesis player as a Home Assistant media player, controlled by the paired server."""

from __future__ import annotations

import asyncio
import secrets
import json
import logging
import math
import re
from datetime import datetime
from typing import Any

from homeassistant.components import mqtt
from homeassistant.components.media_player import (
    BrowseMedia,
    MediaClass,
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
    MediaType,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import ATTR_ENTITY_ID, ATTR_SUPPORTED_FEATURES, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import Event, HomeAssistant, State, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util

from . import mqtt_devices
from .control import connect
from .const import CONF_NAME, CONF_PLAYER, CONF_REMOTE, CONF_VOLUME, topic

_LOGGER = logging.getLogger(__name__)
FEATURE = MediaPlayerEntityFeature
CONTENT_ID = re.compile(r"tt[0-9]{1,10}(?::[0-9]{1,4}:[0-9]{1,5})?")
DEEP_LINK = re.compile(r"nemesis://play/(movie|series)/(tt[0-9]{1,10}(?::[0-9]{1,4}:[0-9]{1,5})?)")
PLAYBACK = {
    "playing": MediaPlayerState.PLAYING,
    "paused": MediaPlayerState.PAUSED,
    "buffering": MediaPlayerState.BUFFERING,
}
VOLUME_COMMANDS = {"volume_set", "volume_up", "volume_down", "mute"}


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    """Create the media player, on the player's MQTT device."""
    player = entry.data[CONF_PLAYER]
    device = mqtt_devices(hass).get(player)
    async_add_entities([NemesisPlayer(entry, device)])
    if device is None:
        # MQTT has not created the player's device yet: link up as soon as it does.
        @callback
        def created(event: Event) -> None:
            if event.data.get("action") == "create" and player in mqtt_devices(hass):
                hass.config_entries.async_schedule_reload(entry.entry_id)

        entry.async_on_unload(hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, created))


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def _json(payload: str) -> dict[str, Any]:
    try:
        value = json.loads(payload)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


class NemesisPlayer(MediaPlayerEntity):
    """Playback, artwork, position and volume come from the player itself; so do the controls."""

    _attr_should_poll = False
    _attr_icon = "mdi:play-box-outline"
    _attr_media_image_remotely_accessible = True
    _attr_app_name = "Nemesis Player"

    def __init__(self, entry: ConfigEntry, device: dr.DeviceEntry | None) -> None:
        self._player: str = entry.data[CONF_PLAYER]
        self._remote: str | None = entry.data.get(CONF_REMOTE)
        self._volume_entity: str | None = entry.data.get(CONF_VOLUME)
        self._attr_unique_id = entry.entry_id
        if device is None:
            # Not linked to the player's MQTT device (yet): name it after the entry.
            self._attr_name = entry.data.get(CONF_NAME) or entry.title
        else:
            self._attr_has_entity_name = True
            self._attr_name = None
        # Linked to the MQTT integration's device of this player, next to its sensors.
        self.device_entry = device
        self._online = False
        self._playback = "stopped"
        self._details: dict[str, Any] = {}
        self._details_at: datetime | None = None
        self._volume: dict[str, Any] = {}
        self._commands: set[str] = set()
        self._writer: asyncio.StreamWriter | None = None
        self._native = False
        self._browse_requests: dict[str, asyncio.Future[dict[str, Any]]] = {}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        task = self.hass.async_create_background_task(self._listen(), "Nemesis control " + self._player)
        self.async_on_remove(task.cancel)

        @callback
        def availability(msg: mqtt.ReceiveMessage) -> None:
            self._online = msg.payload == "online"
            self.async_write_ha_state()

        @callback
        def playback(msg: mqtt.ReceiveMessage) -> None:
            self._playback = str(msg.payload).lower()
            self.async_write_ha_state()

        @callback
        def details(msg: mqtt.ReceiveMessage) -> None:
            self._details = _json(msg.payload)
            stamp = self._details.get("updated_at")
            self._details_at = (dt_util.parse_datetime(stamp) if isinstance(stamp, str) else None) or dt_util.utcnow()
            self.async_write_ha_state()

        @callback
        def volume(msg: mqtt.ReceiveMessage) -> None:
            self._volume = _json(msg.payload)
            self.async_write_ha_state()

        @callback
        def info(msg: mqtt.ReceiveMessage) -> None:
            commands = _json(msg.payload).get("commands")
            self._commands = {c for c in commands if isinstance(c, str)} if isinstance(commands, list) else set()
            self.async_write_ha_state()

        # Older players continue to work when the broker integration is already loaded.
        if "mqtt" in self.hass.config.components and any(
            entry.state.value == "loaded" for entry in self.hass.config_entries.async_entries("mqtt")
        ):
            def legacy(handler):
                @callback
                def deliver(message):
                    if not self._native:
                        handler(message)
                return deliver

            for leaf, handler in (
                # Subscribe for the entity lifetime. HA batches MQTT subscriptions, so
                # subscribing immediately before publishing loses fast replies.
                ("browse", self._browse_reply),
                ("availability", availability),
                ("playback", playback),
                ("details", details),
                ("volume", volume),
                ("info", info),
            ):
                self.async_on_remove(await mqtt.async_subscribe(self.hass, topic(self._player, leaf), legacy(handler), qos=1))

        watched = [entity for entity in (self._remote, self._volume_entity) if entity]
        if watched:

            @callback
            def changed(_event: Event) -> None:
                self.async_write_ha_state()

            self.async_on_remove(async_track_state_change_event(self.hass, watched, changed))

    # ------------------------------------------------------------------ helpers
    def _state_of(self, entity_id: str | None) -> State | None:
        if not entity_id:
            return None
        state = self.hass.states.get(entity_id)
        if state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
            return None
        return state

    @property
    def _active(self) -> bool:
        return self._online and self._playback in PLAYBACK

    async def _listen(self) -> None:
        while True:
            try:
                reader, writer = await connect(self.hass)
                self._writer = writer
                writer.write((json.dumps({"player": self._player}) + "\n").encode())
                await writer.drain()
                while line := await reader.readline():
                    payload = json.loads(line)
                    if payload.get("event") == "browse":
                        self._resolve_reply(payload)
                        continue
                    if payload.get("event") == "state":
                        self._native = True
                        self._online = True
                        self._playback = payload.get("playback", "stopped")
                        self._details = payload.get("details") or {}
                        self._details_at = dt_util.utcnow()
                        self._volume = payload.get("volume") or {}
                        self._commands = set(payload.get("commands", []))
                    elif self._native:
                        self._online = False
                    self.async_write_ha_state()
            except (OSError, ValueError, TypeError) as err:
                _LOGGER.debug("Nemesis control reconnecting: %s", err)
            finally:
                if self._writer is not None:
                    self._writer.close()
                    self._writer = None
                if self._native:
                    self._online = False
                    self.async_write_ha_state()
                    for future in self._browse_requests.values():
                        if not future.done():
                            future.set_result({"error": True})
            await asyncio.sleep(3)

    async def _command(self, command: str, **data: Any) -> None:
        if not self._online:
            raise HomeAssistantError("The Nemesis player is offline")
        if self._native:
            writer = self._writer
            if writer is None or writer.is_closing():
                raise HomeAssistantError("Nemesis Server is reconnecting")
            try:
                writer.write((json.dumps({"command": command, **data}) + "\n").encode())
                await writer.drain()
            except OSError as err:
                raise HomeAssistantError("Nemesis Server disconnected") from err
            return
        await mqtt.async_publish(
            self.hass, topic(self._player, "command"), json.dumps({"command": command, **data}), qos=1, retain=False
        )

    async def _remote_call(self, service: str, **data: Any) -> None:
        if not self._state_of(self._remote):
            raise HomeAssistantError("The Android TV remote is unavailable")
        await self.hass.services.async_call(
            "remote", service, {ATTR_ENTITY_ID: self._remote, **data}, blocking=True, context=self._context
        )

    async def _volume_call(self, service: str, **data: Any) -> None:
        await self.hass.services.async_call(
            "media_player", service, {ATTR_ENTITY_ID: self._volume_entity, **data}, blocking=True, context=self._context
        )

    @property
    def _volume_device(self) -> State | None:
        state = self._state_of(self._volume_entity)
        return state if state and state.state != "off" else None

    # ------------------------------------------------------------------ state
    @property
    def state(self) -> MediaPlayerState:
        # A player that is offline (TV box off, app closed) shows as off rather than unavailable.
        remote = self._state_of(self._remote)
        if remote and remote.state == "off":
            return MediaPlayerState.OFF
        if not self._online:
            return MediaPlayerState.OFF
        return PLAYBACK.get(self._playback, MediaPlayerState.IDLE)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        attributes: dict[str, Any] = {"player_id": self._player, "transport": "native" if self._native else "mqtt" if self._online else "offline"}
        for key in ("player", "resolution", "progress"):
            if self._active and self._details.get(key) not in (None, ""):
                attributes[key] = self._details[key]
        return attributes

    def _detail(self, key: str) -> Any:
        return self._details.get(key) if self._active else None

    @property
    def media_title(self) -> str | None:
        return self._detail("episode_title") or self._detail("title")

    @property
    def media_series_title(self) -> str | None:
        return self._detail("title") if self._detail("media_type") == "episode" else None

    @property
    def media_season(self) -> str | None:
        season = self._detail("season")
        return str(season) if season is not None else None

    @property
    def media_episode(self) -> str | None:
        episode = self._detail("episode_number")
        return str(episode) if episode is not None else None

    @property
    def media_content_type(self) -> MediaType | None:
        return {"movie": MediaType.MOVIE, "episode": MediaType.EPISODE}.get(self._detail("media_type"))

    @property
    def media_content_id(self) -> str | None:
        value = self._detail("id") or self._detail("imdb_id")
        return value if isinstance(value, str) and CONTENT_ID.fullmatch(value) else None

    @property
    def media_duration(self) -> int | None:
        duration = _number(self._detail("duration"))
        return int(duration) if duration and duration > 0 else None

    @property
    def media_position(self) -> int | None:
        position = _number(self._detail("position"))
        if position is None:
            return None
        duration = self.media_duration
        return max(0, min(int(position), duration)) if duration else max(0, int(position))

    @property
    def media_position_updated_at(self) -> datetime | None:
        return self._details_at if self._active else None

    @property
    def media_image_url(self) -> str | None:
        poster = self._detail("poster")
        return poster if isinstance(poster, str) and poster.startswith("https://") else None

    @property
    def source(self) -> str | None:
        source = self._detail("source")
        return {"online": "Online", "downloaded": "Downloads"}.get(source, source) if isinstance(source, str) else None

    @property
    def volume_level(self) -> float | None:
        if device := self._volume_device:
            return _number(device.attributes.get("volume_level"))
        return _number(self._volume.get("level")) if self._online else None

    @property
    def is_volume_muted(self) -> bool | None:
        if device := self._volume_device:
            return device.attributes.get("is_volume_muted")
        muted = self._volume.get("muted")
        return muted if self._online and isinstance(muted, bool) else None

    @property
    def supported_features(self) -> MediaPlayerEntityFeature:
        features = FEATURE(0)
        if self._state_of(self._remote):
            features |= FEATURE.TURN_ON | FEATURE.TURN_OFF
        if self._online:
            features |= FEATURE.PLAY_MEDIA | FEATURE.TURN_ON
            if "browse" in self._commands:
                features |= FEATURE.BROWSE_MEDIA
            if self._active:
                features |= FEATURE.PLAY | FEATURE.PAUSE | FEATURE.STOP
                if self.media_duration:
                    features |= FEATURE.SEEK
                if self._details.get("can_next"):
                    features |= FEATURE.NEXT_TRACK
            if self._volume_device is None and VOLUME_COMMANDS <= self._commands:
                features |= FEATURE.VOLUME_SET | FEATURE.VOLUME_STEP | FEATURE.VOLUME_MUTE
        if device := self._volume_device:
            features |= FEATURE(device.attributes.get(ATTR_SUPPORTED_FEATURES, 0)) & (
                FEATURE.VOLUME_SET | FEATURE.VOLUME_STEP | FEATURE.VOLUME_MUTE
            )
        return features

    # ------------------------------------------------------------------ actions
    async def async_turn_on(self) -> None:
        if self._state_of(self._remote):
            await self._remote_call("turn_on", activity="nemesis://open/home")
        else:
            await self._command("open")

    async def async_turn_off(self) -> None:
        await self._remote_call("turn_off")

    async def async_media_play(self) -> None:
        await self._command("play")

    async def async_media_pause(self) -> None:
        await self._command("pause")

    async def async_media_stop(self) -> None:
        await self._command("stop")

    async def async_media_seek(self, position: float) -> None:
        await self._command("seek", position=max(0.0, float(position)))

    async def async_media_next_track(self) -> None:
        await self._command("next")

    @callback
    def _browse_reply(self, msg: mqtt.ReceiveMessage) -> None:
        self._resolve_reply(_json(msg.payload))

    def _resolve_reply(self, payload: dict[str, Any]) -> None:
        nonce = payload.get("request")
        if isinstance(nonce, str):
            response = self._browse_requests.get(nonce)
            if response is not None and not response.done():
                response.set_result(payload)

    async def async_browse_media(
        self, media_content_type: MediaType | str | None = None, media_content_id: str | None = None
    ) -> BrowseMedia:
        """Browse the selected player's profile without storing a second server login."""
        folder = media_content_id or "root"

        def directory(key: str, title: str, children: list[BrowseMedia] | None = None) -> BrowseMedia:
            return BrowseMedia(media_class=MediaClass.DIRECTORY, media_content_type="nemesis",
                               media_content_id=key, title=title, can_play=False, can_expand=True, children=children)

        if folder == "root":
            return directory("root", "Nemesis", [directory("library", "Library"), directory("discover", "Discover")])
        if not re.fullmatch(r"(?:library|discover)(?:/[0-9]{1,6})?|series/tt[0-9]{1,10}(?:/[0-9]{1,4})?", folder):
            raise ServiceValidationError("Unknown Nemesis folder")
        request = secrets.token_hex(16)
        response = asyncio.get_running_loop().create_future()

        self._browse_requests[request] = response
        try:
            await self._command("browse", request=request, folder=folder)
            async with asyncio.timeout(25):
                result = await response
        except TimeoutError as err:
            raise HomeAssistantError("Nemesis did not respond. Open the player and try again.") from err
        finally:
            self._browse_requests.pop(request, None)
        if result.get("error"):
            raise HomeAssistantError("Nemesis could not load this folder. Check the player pairing.")
        children = []
        for item in result.get("items", []):
            key, kind, title = item["id"], item["kind"], item["title"]
            if kind == "folder":
                children.append(directory(key, title))
                continue
            series = kind == "series"
            media_class, media_type = {
                "movie": (MediaClass.MOVIE, MediaType.MOVIE),
                "episode": (MediaClass.EPISODE, MediaType.EPISODE),
                "series": (MediaClass.TV_SHOW, "nemesis"),
                "resume": (MediaClass.TV_SHOW, MediaType.TVSHOW),
            }[kind]
            children.append(BrowseMedia(
                media_class=media_class, media_content_type=media_type, title=title,
                media_content_id="series/" + key if series else key, thumbnail=item.get("poster"),
                can_play=not series, can_expand=series,
            ))
        name = {"library": "Library", "discover": "Discover", "series": "Episodes"}[folder.split("/")[0]]
        return directory(folder, name, children)

    async def async_play_media(self, media_type: MediaType | str, media_id: str, **kwargs: Any) -> None:
        link = DEEP_LINK.fullmatch(media_id)
        if link:
            kind, media_id = link.group(1), link.group(2)
        elif CONTENT_ID.fullmatch(media_id):
            kind = "series" if ":" in media_id or media_type in (MediaType.TVSHOW, MediaType.EPISODE) else "movie"
        else:
            raise ServiceValidationError(
                "Use an IMDb id like tt1219024, an episode id like tt1219024:1:1, or a nemesis://play/… link"
            )
        await self._command("play_media", id=media_id, type=kind)

    async def async_set_volume_level(self, volume: float) -> None:
        if self._volume_device:
            await self._volume_call("volume_set", volume_level=volume)
        else:
            await self._command("volume_set", level=max(0.0, min(1.0, float(volume))))

    async def async_mute_volume(self, mute: bool) -> None:
        if self._volume_device:
            await self._volume_call("volume_mute", is_volume_muted=mute)
        else:
            await self._command("mute", muted=bool(mute))

    async def async_volume_up(self) -> None:
        if self._volume_device:
            await self._volume_call("volume_up")
        else:
            await self._command("volume_up")

    async def async_volume_down(self) -> None:
        if self._volume_device:
            await self._volume_call("volume_down")
        else:
            await self._command("volume_down")
