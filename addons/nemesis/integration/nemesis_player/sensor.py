"""Sensors of a paired AtlasMedia player, fed by the native connection."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import EntityCategory
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .entities import NemesisEntity
from .player import NemesisConnection


def _text(value: Any) -> str | None:
    return str(value) if value not in (None, "") else None


def _int(value: Any) -> int | None:
    try:
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        return None


def _float(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def _timestamp(value: Any):
    if not isinstance(value, str):
        return None
    return dt_util.parse_datetime(value)


def _detail(key: str):
    return lambda c: _text(c.details.get(key))


class NemesisSensor(NemesisEntity, SensorEntity):
    """One value of the player's current state."""

    def __init__(
        self,
        entry: ConfigEntry,
        connection: NemesisConnection,
        *,
        key: str,
        label: str,
        entity_id: str,
        value: Callable[[NemesisConnection], Any],
        icon: str | None = None,
        unit: str | None = None,
        device_class: SensorDeviceClass | None = None,
        diagnostic: bool = False,
        prefix: str = "nemesis_",
    ) -> None:
        super().__init__(entry, connection)
        self._value = value
        self.entity_id = f"sensor.{entity_id}"
        self._attr_unique_id = f"{connection.player}_{prefix}{key}"
        self._attr_name = label
        self._attr_icon = icon
        self._attr_native_unit_of_measurement = unit
        self._attr_device_class = device_class
        if diagnostic:
            self._attr_entity_category = EntityCategory.DIAGNOSTIC
        self._prefix = prefix

    @property
    def native_value(self) -> Any:
        return self._value(self._conn) if self._conn.online else None

    @property
    def available(self) -> bool:
        return self._conn.online and self._value(self._conn) is not None


SENSORS: tuple[dict[str, Any], ...] = (
    # The player's own sensors, kept from the MQTT era with their names and ids.
    dict(key="playback", label="Playback status", prefix="", entity_id="{slug}_playback_status", value=lambda c: c.playback),
    dict(key="title", label="Current title", prefix="", entity_id="{slug}_current_title",
         value=lambda c: _text(c.details.get("title")) or ("Idle" if c.playback == "stopped" else None)),
    dict(key="foreground", label="Foreground app", prefix="", entity_id="{slug}_foreground_app", value=_detail("foreground")),
    dict(key="activity", label="Last remote or touch activity", prefix="", entity_id="{slug}_last_remote_or_touch_activity",
         value=lambda c: _timestamp(c.details.get("activity")), device_class=SensorDeviceClass.TIMESTAMP),
    # Detail sensors previously published by the AtlasMedia Server add-on.
    dict(key="session", label="Playback session", entity_id="{slug}_nemesis_session", icon="mdi:play-box-outline", value=lambda c: c.playback),
    dict(key="media_type", label="Media type", entity_id="{slug}_nemesis_media_type", icon="mdi:movie", value=_detail("media_type")),
    dict(key="imdb_id", label="IMDb ID", entity_id="{slug}_nemesis_imdb_id", icon="mdi:identifier", value=_detail("imdb_id")),
    dict(key="season", label="Season", entity_id="{slug}_nemesis_season", icon="mdi:television-classic", value=lambda c: _int(c.details.get("season"))),
    dict(key="episode_number", label="Episode number", entity_id="{slug}_nemesis_episode_number", icon="mdi:numeric", value=lambda c: _int(c.details.get("episode_number"))),
    dict(key="episode_title", label="Episode title", entity_id="{slug}_nemesis_episode_title", icon="mdi:movie-open", value=_detail("episode_title")),
    dict(key="position", label="Playback position", entity_id="{slug}_nemesis_position", icon="mdi:timer-outline", unit="s", device_class=SensorDeviceClass.DURATION, value=lambda c: _float(c.details.get("position"))),
    dict(key="duration", label="Media duration", entity_id="{slug}_nemesis_duration", icon="mdi:timer", unit="s", device_class=SensorDeviceClass.DURATION, value=lambda c: _float(c.details.get("duration"))),
    dict(key="remaining", label="Time remaining", entity_id="{slug}_nemesis_remaining", icon="mdi:timer-sand", unit="s", device_class=SensorDeviceClass.DURATION, value=lambda c: _float(c.details.get("remaining"))),
    dict(key="progress", label="Playback progress", entity_id="{slug}_nemesis_progress", icon="mdi:progress-clock", unit="%", value=lambda c: _float(c.details.get("progress"))),
    dict(key="resolution", label="Video resolution", entity_id="{slug}_nemesis_resolution", icon="mdi:high-definition", value=_detail("resolution")),
    dict(key="source", label="Playback source", entity_id="{slug}_nemesis_source", icon="mdi:source-branch", value=_detail("source")),
    dict(key="player", label="Playback engine", entity_id="{slug}_nemesis_player", icon="mdi:play-box", value=_detail("player")),
    dict(key="app_version", label="App version", entity_id="{slug}_nemesis_app_version", icon="mdi:information", diagnostic=True, value=_detail("app_version")),
    dict(key="updated_at", label="Last playback report", entity_id="{slug}_nemesis_updated_at", icon="mdi:clock-check", diagnostic=True, device_class=SensorDeviceClass.TIMESTAMP, value=lambda c: _timestamp(c.details.get("updated_at"))),
)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    connection: NemesisConnection = hass.data[DOMAIN][entry.entry_id]
    slug = connection.slug
    async_add_entities(
        NemesisSensor(entry, connection, **{**spec, "entity_id": spec["entity_id"].format(slug=slug)})
        for spec in SENSORS
    )
