"""Tests for the AtlasMedia Player integration (pytest-homeassistant-custom-component).

Run from addons/nemesis/integration:  pytest tests
"""

import json

import pytest
from homeassistant import config_entries
from homeassistant.components.media_player import ATTR_MEDIA_TITLE, MediaPlayerEntityFeature as F
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.service_info.mqtt import MqttServiceInfo
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

# The MQTT client keeps a periodic timer running after each test.
pytestmark = pytest.mark.parametrize("expected_lingering_timers", [True])

DOMAIN = "nemesis_player"
PLAYER = "nemesis_0123456789abcdef"
BASE = f"nemesis/player/{PLAYER}"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield


def _mqtt_device(hass: HomeAssistant, area: str | None = None, name: str = "Living Room TV") -> dr.DeviceEntry:
    mqtt_entry = hass.config_entries.async_entries("mqtt")[0]
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=mqtt_entry.entry_id, identifiers={("mqtt", PLAYER)}, name=name
    )
    if area:
        device = dr.async_get(hass).async_update_device(device.id, area_id=area)
    return device


async def test_discovered_player_is_offered_and_added(hass: HomeAssistant, mqtt_mock) -> None:
    _mqtt_device(hass)
    info = MqttServiceInfo(
        topic=f"{BASE}/availability", payload="online", qos=1, retain=True, subscribed_topic="nemesis/player/+/availability", timestamp=0
    )
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_MQTT}, data=info)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "confirm"
    assert result["description_placeholders"] == {"name": "Living Room TV"}
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {"player_id": PLAYER}
    await hass.async_block_till_done()

    # The same player is not offered twice; other topics are not players.
    again = await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_MQTT}, data=info)
    assert again["reason"] == "already_configured"
    other = MqttServiceInfo(
        topic="nemesis/player/x/availability", payload="online", qos=1, retain=True, subscribed_topic="", timestamp=0
    )
    assert (
        await hass.config_entries.flow.async_init(DOMAIN, context={"source": config_entries.SOURCE_MQTT}, data=other)
    )["reason"] == "not_nemesis"

    state = hass.states.get("media_player.living_room_tv")
    assert state is not None
    device = _mqtt_device(hass)
    assert er.async_get(hass).async_get("media_player.living_room_tv").device_id == device.id
    # The media player adds no device of its own.
    assert dr.async_entries_for_config_entry(dr.async_get(hass), result["result"].entry_id) == []


async def test_state_and_commands(hass: HomeAssistant, mqtt_mock) -> None:
    _mqtt_device(hass)
    entry = MockConfigEntry(domain=DOMAIN, version=2, unique_id=PLAYER, data={"player_id": PLAYER})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity = "media_player.living_room_tv"
    assert hass.states.get(entity).state == "off"

    async_fire_mqtt_message(hass, f"{BASE}/availability", "online")
    async_fire_mqtt_message(
        hass, f"{BASE}/info", json.dumps({"commands": ["play", "pause", "seek", "volume_set", "volume_up", "volume_down", "mute"]})
    )
    async_fire_mqtt_message(hass, f"{BASE}/playback", "playing")
    async_fire_mqtt_message(
        hass,
        f"{BASE}/details",
        json.dumps(
            {
                "id": "tt0944947:1:2", "title": "Game of Thrones", "episode_title": "The Kingsroad", "media_type": "episode",
                "season": 1, "episode_number": 2, "position": 600, "duration": 3300, "poster": "https://image/p.jpg",
                "source": "online", "can_next": True, "updated_at": "2026-12-13T09:00:00Z",
            }
        ),
    )
    async_fire_mqtt_message(hass, f"{BASE}/volume", json.dumps({"level": 0.4, "muted": False}))
    await hass.async_block_till_done()
    state = hass.states.get(entity)
    assert state.state == "playing"
    assert state.attributes[ATTR_MEDIA_TITLE] == "The Kingsroad"
    assert state.attributes["media_series_title"] == "Game of Thrones"
    assert state.attributes["media_position"] == 600
    assert state.attributes["media_duration"] == 3300
    assert state.attributes["media_content_id"] == "tt0944947:1:2"
    assert state.attributes["volume_level"] == 0.4
    assert state.attributes["source"] == "Online"
    features = F(state.attributes["supported_features"])
    for feature in (F.PLAY, F.PAUSE, F.STOP, F.SEEK, F.NEXT_TRACK, F.VOLUME_SET, F.VOLUME_MUTE, F.PLAY_MEDIA):
        assert feature in features

    for service, data, expected in (
        ("media_pause", {}, {"command": "pause"}),
        ("media_seek", {"seek_position": 120}, {"command": "seek", "position": 120.0}),
        ("media_next_track", {}, {"command": "next"}),
        ("volume_set", {"volume_level": 0.25}, {"command": "volume_set", "level": 0.25}),
        ("play_media", {"media_content_type": "movie", "media_content_id": "tt1375666"}, {"command": "play_media", "id": "tt1375666", "type": "movie"}),
        ("play_media", {"media_content_type": "video", "media_content_id": "nemesis://play/series/tt0944947:2:1"}, {"command": "play_media", "id": "tt0944947:2:1", "type": "series"}),
    ):
        mqtt_mock.async_publish.reset_mock()
        await hass.services.async_call("media_player", service, {"entity_id": entity, **data}, blocking=True)
        topic_, payload, qos, retain = mqtt_mock.async_publish.call_args[0]
        assert topic_ == f"{BASE}/command"
        assert json.loads(payload) == expected
        assert retain is False

    # Stopped: no title, no transport controls.
    async_fire_mqtt_message(hass, f"{BASE}/playback", "stopped")
    async_fire_mqtt_message(hass, f"{BASE}/details", json.dumps({"updated_at": "2026-12-13T09:10:00Z"}))
    await hass.async_block_till_done()
    state = hass.states.get(entity)
    assert state.state == "idle"
    assert ATTR_MEDIA_TITLE not in state.attributes
    assert F.PAUSE not in F(state.attributes["supported_features"])


async def test_hand_made_v1_player_keeps_its_entity(hass: HomeAssistant, mqtt_mock) -> None:
    """A version 1 entry (sensor + Android TV remote) moves to the MQTT player in its remote's area."""
    from homeassistant.helpers import area_registry as ar

    ar.async_get(hass).async_create("Living Room")
    area = ar.async_get(hass).async_get_area_by_name("Living Room").id
    er.async_get(hass).async_get_or_create("remote", "androidtv_remote", "box", suggested_object_id="living_room_box")
    er.async_get(hass).async_update_entity("remote.living_room_box", area_id=area)
    hass.states.async_set("remote.living_room_box", "on")
    _mqtt_device(hass, area=area)
    entry = MockConfigEntry(
        domain=DOMAIN, version=1, unique_id="sensor.living_room_tv_playback", title="Nemesis Living Room",
        data={"name": "Nemesis Living Room", "playback": "sensor.living_room_tv_playback", "remote": "remote.living_room_box"},
    )
    entry.add_to_hass(hass)
    # The old media player, on a device of its own.
    old = dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, identifiers={(DOMAIN, entry.entry_id)}, name="x")
    er.async_get(hass).async_get_or_create(
        "media_player", DOMAIN, entry.entry_id, suggested_object_id="nemesis_living_room", config_entry=entry, device_id=old.id
    )
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.version == 2
    assert entry.unique_id == PLAYER
    assert entry.data == {"player_id": PLAYER, "name": "Nemesis Living Room", "remote": "remote.living_room_box"}
    row = er.async_get(hass).async_get("media_player.nemesis_living_room")
    assert row is not None
    device = _mqtt_device(hass)
    assert row.device_id == device.id
    assert dr.async_get(hass).async_get(old.id) is None
    state = hass.states.get("media_player.nemesis_living_room")
    # Named after the player's device, like a discovered one; the entity id stays.
    assert state.attributes["friendly_name"] == "Living Room TV"
    # The remote powers the box.
    assert F.TURN_ON in F(state.attributes["supported_features"])
