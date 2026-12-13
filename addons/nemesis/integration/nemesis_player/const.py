"""Constants of the Nemesis Player integration."""

import re

DOMAIN = "nemesis_player"
PLAYER_ID = re.compile(r"nemesis_[0-9a-f]{16}")
AVAILABILITY = re.compile(r"nemesis/player/(nemesis_[0-9a-f]{16})/availability")

CONF_PLAYER = "player_id"
CONF_REMOTE = "remote"
CONF_VOLUME = "volume"
CONF_NAME = "name"


def topic(player_id: str, leaf: str) -> str:
    """MQTT topic of one player."""
    return f"nemesis/player/{player_id}/{leaf}"
