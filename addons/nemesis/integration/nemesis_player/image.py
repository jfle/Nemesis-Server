"""The current poster of a paired AtlasMedia player."""

from __future__ import annotations

from typing import Any

from homeassistant.components.image import ImageEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .entities import NemesisEntity
from .player import NemesisConnection


class NemesisPoster(NemesisEntity, ImageEntity):
    """Shows the poster the player reports for the current title."""

    _attr_name = "Current media poster"

    def __init__(self, entry: ConfigEntry, connection: NemesisConnection) -> None:
        NemesisEntity.__init__(self, entry, connection)
        ImageEntity.__init__(self, connection.hass)
        self.entity_id = f"image.{connection.slug}_current_media_poster"
        self._attr_unique_id = f"{connection.player}_poster"

    @property
    def image_url(self) -> str | None:
        poster = self._conn.details.get("poster")
        return poster if isinstance(poster, str) and poster.startswith("https://") else None

    @property
    def image_last_updated(self) -> Any:
        return self._conn.details_at

    @property
    def available(self) -> bool:
        return self._conn.online and self.image_url is not None


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    connection: NemesisConnection = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([NemesisPoster(entry, connection)])
