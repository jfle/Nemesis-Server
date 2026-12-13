"""Nemesis Player: each Nemesis player on the home network as a Home Assistant media player.

Players report over MQTT (nemesis/player/<id>/...) and appear under Discovered by themselves. The media player is
added to the player's MQTT device, next to the sensors the player and the Nemesis Server add-on publish.
"""

from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .const import CONF_NAME, CONF_PLAYER, CONF_REMOTE, CONF_VOLUME, DOMAIN, PLAYER_ID

_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.MEDIA_PLAYER]


def mqtt_devices(hass: HomeAssistant) -> dict[str, dr.DeviceEntry]:
    """The MQTT devices of Nemesis players: player id -> device.

    Since Home Assistant 2026.8 a device belongs to one config entry, so the media player links to the MQTT
    integration's device (Entity.device_entry) instead of adding its own entry to it.
    """
    registry = dr.async_get(hass)
    found: dict[str, dr.DeviceEntry] = {}
    for mqtt_entry in hass.config_entries.async_entries("mqtt"):
        for device in dr.async_entries_for_config_entry(registry, mqtt_entry.entry_id):
            for pair in device.identifiers:
                if len(pair) != 2:
                    continue
                domain, identifier = pair
                if domain == "mqtt" and PLAYER_ID.fullmatch(identifier):
                    found[identifier] = device
    return found


def known_players(hass: HomeAssistant) -> dict[str, str]:
    """Nemesis players Home Assistant knows from MQTT: player id -> device name."""
    return {key: device.name_by_user or device.name or key for key, device in mqtt_devices(hass).items()}


def _player_for_v1(hass: HomeAssistant, data: dict) -> str | None:
    """The player a version 1 entry (built from hand-picked entities) stood for."""
    entities = er.async_get(hass)
    devices = dr.async_get(hass)
    # Its telemetry sensor, when that is one of the player's own MQTT sensors.
    for key in ("playback", "poster"):
        entry = entities.async_get(data.get(key) or "")
        if entry and entry.unique_id and PLAYER_ID.match(entry.unique_id):
            return PLAYER_ID.match(entry.unique_id).group(0)
    # Otherwise the one Nemesis player in the room of its Android TV remote.
    remote = entities.async_get(data.get(CONF_REMOTE) or "")
    area = None
    if remote:
        area = remote.area_id
        if area is None and remote.device_id and (device := devices.async_get(remote.device_id)):
            area = device.area_id
    if area is None:
        return None
    matches = {key for key, device in mqtt_devices(hass).items() if device.area_id == area}
    return matches.pop() if len(matches) == 1 else None


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Version 1 (a player assembled from sensors and a remote) becomes version 2 (one MQTT player)."""
    if entry.version > 2:
        return False
    if entry.version == 1:
        data = dict(entry.data)
        player = _player_for_v1(hass, data)
        new = {CONF_PLAYER: player, CONF_NAME: data.get(CONF_NAME) or entry.title}
        for key in (CONF_REMOTE, CONF_VOLUME):
            if data.get(key):
                new[key] = data[key]
        taken = {
            other.unique_id for other in hass.config_entries.async_entries(DOMAIN) if other.entry_id != entry.entry_id
        }
        unique_id = player if player and player not in taken else entry.unique_id
        hass.config_entries.async_update_entry(entry, data=new, unique_id=unique_id, version=2)
        if player:
            _LOGGER.info("%s now follows Nemesis player %s", entry.title, player)
        else:
            _LOGGER.warning("%s: could not tell which Nemesis player it was. Reconfigure it to pick one", entry.title)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up the media player of one Nemesis player."""
    if not entry.data.get(CONF_PLAYER):
        raise ConfigEntryError("Choose the Nemesis player: open this entry's menu and pick Reconfigure")
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    # Devices of this entry left without entities (version 1 kept the media player on a device of its own) go,
    # once the media player sits on the player's MQTT device.
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    for device in dr.async_entries_for_config_entry(devices, entry.entry_id):
        if not er.async_entries_for_device(entities, device.id, include_disabled_entities=True):
            devices.async_remove_device(device.id)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload the player."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
