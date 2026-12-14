"""Binary sensors of a paired AtlasMedia player."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .entities import NemesisEntity
from .player import NemesisConnection

ACTIVE = ("playing", "paused", "buffering")

BINARY: tuple[dict[str, Any], ...] = (
    dict(key="connected", entity_id="{slug}_nemesis_connected", label="Player connected", icon="mdi:lan-connect",
         device_class=BinarySensorDeviceClass.CONNECTIVITY, always=True, value=lambda c: c.online),
    dict(key="active", entity_id="{slug}_nemesis_active", label="Playback active", icon="mdi:movie-open",
         value=lambda c: c.playback in ACTIVE),
    dict(key="playing", entity_id="{slug}_nemesis_playing", label="Playing", icon="mdi:play", value=lambda c: c.playback == "playing"),
    dict(key="paused", entity_id="{slug}_nemesis_paused", label="Paused", icon="mdi:pause", value=lambda c: c.playback == "paused"),
    dict(key="buffering", entity_id="{slug}_nemesis_buffering", label="Buffering", icon="mdi:loading", value=lambda c: c.playback == "buffering"),
)


class NemesisBinarySensor(NemesisEntity, BinarySensorEntity):
    def __init__(
        self,
        entry: ConfigEntry,
        connection: NemesisConnection,
        *,
        key: str,
        label: str,
        entity_id: str,
        value: Callable[[NemesisConnection], bool],
        icon: str | None = None,
        device_class: BinarySensorDeviceClass | None = None,
        always: bool = False,
    ) -> None:
        super().__init__(entry, connection)
        self._value = value
        self._always = always
        self.entity_id = f"binary_sensor.{entity_id}"
        self._attr_unique_id = f"{connection.player}_server_{key}"
        self._attr_name = label
        self._attr_icon = icon
        self._attr_device_class = device_class

    @property
    def is_on(self) -> bool:
        return bool(self._value(self._conn))

    @property
    def available(self) -> bool:
        return self._always or self._conn.online


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    connection: NemesisConnection = hass.data[DOMAIN][entry.entry_id]
    slug = connection.slug
    async_add_entities(
        NemesisBinarySensor(entry, connection, **{**spec, "entity_id": spec["entity_id"].format(slug=slug)})
        for spec in BINARY
    )
