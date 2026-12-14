"""Constants of the AtlasMedia Player integration."""

import re

DOMAIN = "nemesis_player"
PLAYER_ID = re.compile(r"nemesis_[0-9a-f]{16}")

CONF_PLAYER = "player_id"
CONF_REMOTE = "remote"
CONF_VOLUME = "volume"
CONF_NAME = "name"
