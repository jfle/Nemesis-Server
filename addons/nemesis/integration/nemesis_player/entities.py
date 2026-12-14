"""Shared behavior of the AtlasMedia sensors, binary sensors and poster image."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import Entity

from .const import DOMAIN
from .player import NemesisConnection


class NemesisEntity(Entity):
    """An entity that follows one player's live state."""

    _attr_should_poll = False
    _attr_has_entity_name = True

    def __init__(self, entry: ConfigEntry, connection: NemesisConnection) -> None:
        self._entry = entry
        self._conn = connection
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, connection.player)},
            name=connection.device_name,
            manufacturer="AtlasMedia",
            model="AtlasMedia Player",
        )

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._conn.add_listener(self.async_write_ha_state))

    @property
    def available(self) -> bool:
        return self._conn.online
