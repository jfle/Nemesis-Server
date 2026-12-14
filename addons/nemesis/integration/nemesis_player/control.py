"""Private Core-to-AtlasMedia connection, shared only via the local app mount."""
from __future__ import annotations

import asyncio
import json
from typing import Any

from homeassistant.core import HomeAssistant
from .const import PLAYER_ID


async def connect(hass: HomeAssistant) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    return await asyncio.open_unix_connection(hass.config.path(".nemesis-control.sock"), limit=1024 * 1024)


async def active_players(hass: HomeAssistant) -> dict[str, str]:
    """List paired devices even on a system without a broker."""
    try:
        async with asyncio.timeout(3):
            reader, writer = await connect(hass)
            try:
                writer.write(b'{"list":true}\n')
                await writer.drain()
                names: dict[str, Any] = json.loads(await reader.readline())
                return {k: v for k, v in names.items() if PLAYER_ID.fullmatch(k) and isinstance(v, str)}
            finally:
                writer.close()
    except (OSError, ValueError):
        return {}
