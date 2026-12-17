"""An AtlasMedia player as a Home Assistant media player, fed by AtlasMedia Server."""

from __future__ import annotations

import logging
import math
import re
from datetime import datetime
from typing import Any

import voluptuous as vol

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
from homeassistant.core import Event, HomeAssistant, ServiceResponse, State, SupportsResponse, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_platform
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_state_change_event

from .const import CONF_NAME, CONF_PLAYER, CONF_REMOTE, CONF_VOLUME, DOMAIN
from .player import NemesisConnection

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


CAST_SCHEMA = {
    vol.Optional("device"): cv.string,
    vol.Optional("media_id"): cv.string,
    vol.Optional("position"): vol.All(vol.Coerce(float), vol.Range(min=0)),
    vol.Optional("skip_mode"): vol.In(["auto", "button", "off"]),
}


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    """Create the media player for one paired AtlasMedia player."""
    connection: NemesisConnection = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([NemesisPlayer(entry, connection)])
    platform = entity_platform.async_get_current_platform()
    platform.async_register_entity_service(
        "cast", CAST_SCHEMA, "async_cast", supports_response=SupportsResponse.OPTIONAL
    )
    platform.async_register_entity_service(
        "stop_cast", {vol.Optional("session_id"): cv.string}, "async_stop_cast", supports_response=SupportsResponse.OPTIONAL
    )
    platform.async_register_entity_service(
        "cast_devices", {}, "async_cast_devices", supports_response=SupportsResponse.OPTIONAL
    )


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


class NemesisPlayer(MediaPlayerEntity):
    """Playback, artwork, position and volume come from the player itself; so do the controls."""

    _attr_should_poll = False
    _attr_icon = "mdi:play-box-outline"
    _attr_media_image_remotely_accessible = True
    _attr_app_name = "AtlasMedia Player"

    def __init__(self, entry: ConfigEntry, connection: NemesisConnection) -> None:
        self._entry = entry
        self._conn = connection
        self._player: str = entry.data[CONF_PLAYER]
        self._remote: str | None = entry.data.get(CONF_REMOTE)
        self._volume_entity: str | None = entry.data.get(CONF_VOLUME)
        self._attr_unique_id = entry.entry_id
        self._attr_name = entry.data.get(CONF_NAME) or entry.title
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, self._player)},
            name=self._attr_name,
            manufacturer="AtlasMedia",
            model="AtlasMedia Player",
        )

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._conn.add_listener(self.async_write_ha_state))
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
        return self._conn.active

    async def _command(self, command: str, **data: Any) -> None:
        await self._conn.command(command, **data)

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
        if not self._conn.online:
            return MediaPlayerState.OFF
        return PLAYBACK.get(self._conn.playback, MediaPlayerState.IDLE)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        attributes: dict[str, Any] = {"player_id": self._player, "transport": "native" if self._conn.online else "offline"}
        for key in ("player", "resolution", "progress"):
            if self._active and self._conn.details.get(key) not in (None, ""):
                attributes[key] = self._conn.details[key]
        return attributes

    def _detail(self, key: str) -> Any:
        return self._conn.detail(key)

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
        return self._conn.details_at if self._active else None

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
        return _number(self._conn.volume.get("level")) if self._conn.online else None

    @property
    def is_volume_muted(self) -> bool | None:
        if device := self._volume_device:
            return device.attributes.get("is_volume_muted")
        muted = self._conn.volume.get("muted")
        return muted if self._conn.online and isinstance(muted, bool) else None

    @property
    def supported_features(self) -> MediaPlayerEntityFeature:
        features = FEATURE(0)
        if self._state_of(self._remote):
            features |= FEATURE.TURN_ON | FEATURE.TURN_OFF
        if self._conn.online:
            features |= FEATURE.PLAY_MEDIA | FEATURE.TURN_ON
            if "browse" in self._conn.commands:
                features |= FEATURE.BROWSE_MEDIA
            if self._active:
                features |= FEATURE.PLAY | FEATURE.PAUSE | FEATURE.STOP
                if self.media_duration:
                    features |= FEATURE.SEEK
                if self._conn.details.get("can_next"):
                    features |= FEATURE.NEXT_TRACK
            if self._volume_device is None and VOLUME_COMMANDS <= self._conn.commands:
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

    async def async_browse_media(
        self, media_content_type: MediaType | str | None = None, media_content_id: str | None = None
    ) -> BrowseMedia:
        """Browse the selected player's profile without storing a second server login."""
        folder = media_content_id or "root"

        def directory(key: str, title: str, children: list[BrowseMedia] | None = None) -> BrowseMedia:
            return BrowseMedia(media_class=MediaClass.DIRECTORY, media_content_type="nemesis",
                               media_content_id=key, title=title, can_play=False, can_expand=True, children=children)

        if folder == "root":
            return directory("root", "AtlasMedia", [directory("library", "Library"), directory("discover", "Discover")])
        if not re.fullmatch(r"(?:library|discover)(?:/[0-9]{1,6})?|series/tt[0-9]{1,10}(?:/[0-9]{1,4})?", folder):
            raise ServiceValidationError("Unknown AtlasMedia folder")
        result = await self._conn.browse(folder)
        if result.get("error"):
            raise HomeAssistantError("AtlasMedia could not load this folder. Check the player pairing.")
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
                "Use an IMDb id like tt1219024, an episode id like tt1219024:1:1, or a nemesis://play/... link"
            )
        await self._command("play_media", id=media_id, type=kind)

    @staticmethod
    def _cast_reference(media_id: str) -> tuple[str, str]:
        link = DEEP_LINK.fullmatch(media_id)
        if link:
            return link.group(1), link.group(2)
        if CONTENT_ID.fullmatch(media_id):
            return ("series" if ":" in media_id else "movie"), media_id
        raise ServiceValidationError(
            "Use an IMDb id like tt1219024, an episode id like tt1219024:1:1, or a nemesis://play/... link"
        )

    async def async_cast(
        self,
        device: str | None = None,
        media_id: str | None = None,
        position: float | None = None,
        skip_mode: str | None = None,
    ) -> ServiceResponse:
        """Cast the playing stream (or media_id) with subtitles to a Google Cast device."""
        if media_id:
            kind, target = self._cast_reference(media_id)
        else:
            target = self.media_content_id
            if not self._active or not target:
                raise HomeAssistantError(
                    "Play a stream on the AtlasMedia player first, or pass a media id such as tt1219024."
                )
            kind = "series" if ":" in target else "movie"
        if position is None:
            position = float(self.media_position or 0)
        request: dict[str, Any] = {
            "player": self._player,
            "id": target,
            "type": kind,
            "position": max(0.0, float(position)),
            "title": self.media_title or "",
        }
        if device:
            request["device"] = device
        if skip_mode:
            request["mode"] = skip_mode
        return await self._conn.cast_request("start", **request)

    async def async_stop_cast(self, session_id: str | None = None) -> ServiceResponse:
        """Stop casting started from this AtlasMedia player."""
        request: dict[str, Any] = {"player": self._player}
        if session_id:
            request["session_id"] = session_id
        return await self._conn.cast_request("stop", **request)

    async def async_cast_devices(self) -> ServiceResponse:
        """List the Google Cast devices found on the home network."""
        return await self._conn.cast_request("devices", player=self._player)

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
