"""AtlasMedia Player: each paired player as a Home Assistant media player with sensors.

Home Assistant reaches the player through AtlasMedia Server's local socket, so no
MQTT broker and no token on the TV are involved. One config entry per player
owns the media player, its sensors and their shared device.
"""

from __future__ import annotations

import logging
import re

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .const import CONF_NAME, CONF_PLAYER, DOMAIN, PLAYER_ID
from .player import NemesisConnection

_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.MEDIA_PLAYER, Platform.SENSOR, Platform.BINARY_SENSOR, Platform.IMAGE]


def slug_for(name: str, player: str) -> str:
    """Entity-id prefix for a player, matching the names used before the native transport."""
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")
    return slug or player


async def _player_names(hass: HomeAssistant) -> dict[str, str]:
    from .control import active_players

    return await active_players(hass)


def _known_name(hass: HomeAssistant, entry: ConfigEntry) -> str | None:
    """The player's device name, e.g. from the media player's device before this setup."""
    entities = er.async_get(hass)
    entity_id = entities.async_get_entity_id(Platform.MEDIA_PLAYER, DOMAIN, entry.entry_id)
    row = entities.async_get(entity_id) if entity_id else None
    if row is None or not row.device_id:
        return None
    device = dr.async_get(hass).async_get(row.device_id)
    return device.name if device else None


def _player_for_v1(hass: HomeAssistant, data: dict) -> str | None:
    """The player a version 1 entry (built from hand-picked entities) stood for."""
    entities = er.async_get(hass)
    for key in ("playback", "poster"):
        entry = entities.async_get(data.get(key) or "")
        if entry and entry.unique_id and PLAYER_ID.match(entry.unique_id):
            return PLAYER_ID.match(entry.unique_id).group(0)
    return None


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Version 1 (a player assembled from sensors and a remote) becomes version 2 (one player)."""
    if entry.version > 2:
        return False
    if entry.version == 1:
        data = dict(entry.data)
        player = _player_for_v1(hass, data)
        new = {CONF_PLAYER: player, CONF_NAME: data.get(CONF_NAME) or entry.title}
        taken = {
            other.unique_id for other in hass.config_entries.async_entries(DOMAIN) if other.entry_id != entry.entry_id
        }
        unique_id = player if player and player not in taken else entry.unique_id
        hass.config_entries.async_update_entry(entry, data=new, unique_id=unique_id, version=2)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up one player: the shared connection, then its entities."""
    player = entry.data.get(CONF_PLAYER)
    if not player:
        raise ConfigEntryError("Choose the AtlasMedia player: open this entry's menu and pick Reconfigure")
    names = await _player_names(hass)
    name = names.get(player) or _known_name(hass, entry) or entry.data.get(CONF_NAME) or entry.title
    connection = NemesisConnection(hass, player)
    connection.device_name = name
    connection.slug = slug_for(name, player)
    connection.start()
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = connection
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload the player and close its connection."""
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        connection = hass.data.get(DOMAIN, {}).pop(entry.entry_id, None)
        if isinstance(connection, NemesisConnection):
            connection.stop()
    return unloaded
