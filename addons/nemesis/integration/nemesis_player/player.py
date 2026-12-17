"""One paired player's live state, shared by the media player and its sensors.

The player keeps a WebSocket open to AtlasMedia Server on the home network. Home
Assistant talks to the server over a local socket, so neither a broker nor a
token on the TV is needed. This object owns that socket: it reconnects, keeps
the last state, and notifies every entity that displays it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import Callable
from datetime import datetime
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from .control import connect

_LOGGER = logging.getLogger(__name__)
RECONNECT_SECONDS = 3


class NemesisConnection:
    """The live connection and last reported state of one player."""

    def __init__(self, hass: HomeAssistant, player: str) -> None:
        self.hass = hass
        self.player = player
        self.device_name = player
        self.slug = player
        self.online = False
        self.playback = "stopped"
        self.details: dict[str, Any] = {}
        self.details_at: datetime | None = None
        self.volume: dict[str, Any] = {}
        self.commands: set[str] = set()
        self.name: str | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._listeners: set[Callable[[], None]] = set()
        self._browse: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._task: asyncio.Task[None] | None = None

    # ------------------------------------------------------------------ lifecycle
    def start(self) -> None:
        self._task = self.hass.async_create_background_task(self._listen(), "AtlasMedia control " + self.player)

    def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            self._task = None
        if self._writer is not None:
            self._writer.close()
            self._writer = None
        self._set_online(False)

    def add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        self._listeners.add(listener)

        def remove() -> None:
            self._listeners.discard(listener)

        return remove

    def notify(self) -> None:
        for listener in list(self._listeners):
            try:
                listener()
            except Exception:  # noqa: BLE001 - one entity must not stop the others
                _LOGGER.exception("AtlasMedia listener failed for %s", self.player)

    def _set_online(self, online: bool) -> None:
        if self.online == online:
            return
        self.online = online
        if not online:
            for future in self._browse.values():
                if not future.done():
                    future.set_result({"error": True})

    async def _listen(self) -> None:
        while True:
            try:
                reader, writer = await connect(self.hass)
                self._writer = writer
                writer.write((json.dumps({"player": self.player}) + "\n").encode())
                await writer.drain()
                while line := await reader.readline():
                    payload = json.loads(line)
                    if payload.get("event") == "browse":
                        self.resolve(payload)
                        continue
                    if payload.get("event") == "state":
                        name = payload.get("name")
                        if isinstance(name, str) and name.strip():
                            self.name = name.strip()[:80]
                        self.playback = str(payload.get("playback", "stopped"))
                        self.details = payload.get("details") if isinstance(payload.get("details"), dict) else {}
                        stamp = self.details.get("updated_at")
                        self.details_at = (dt_util.parse_datetime(stamp) if isinstance(stamp, str) else None) or dt_util.utcnow()
                        self.volume = payload.get("volume") if isinstance(payload.get("volume"), dict) else {}
                        self.commands = {c for c in payload.get("commands", []) if isinstance(c, str)} if isinstance(payload.get("commands"), list) else set()
                        self._set_online(True)
                    else:
                        self._set_online(False)
                    self.notify()
            except (OSError, ValueError, TypeError) as err:
                _LOGGER.debug("AtlasMedia control reconnecting for %s: %s", self.player, err)
            finally:
                if self._writer is not None:
                    self._writer.close()
                    self._writer = None
                self._set_online(False)
                self.notify()
            await asyncio.sleep(RECONNECT_SECONDS)

    # ------------------------------------------------------------------ commands
    async def command(self, command: str, **data: Any) -> None:
        if not self.online:
            raise HomeAssistantError("The AtlasMedia player is offline")
        writer = self._writer
        if writer is None or writer.is_closing():
            raise HomeAssistantError("AtlasMedia Server is reconnecting")
        try:
            writer.write((json.dumps({"command": command, **data}) + "\n").encode())
            await writer.drain()
        except OSError as err:
            raise HomeAssistantError("AtlasMedia Server disconnected") from err

    def resolve(self, payload: dict[str, Any]) -> None:
        nonce = payload.get("request")
        if isinstance(nonce, str):
            future = self._browse.get(nonce)
            if future is not None and not future.done():
                future.set_result(payload)

    async def cast_request(self, command: str, timeout: float = 150, **data: Any) -> dict[str, Any]:
        """One-shot cast request to AtlasMedia Server over the local Core socket."""
        try:
            reader, writer = await connect(self.hass)
        except OSError as err:
            raise HomeAssistantError("AtlasMedia Server is not reachable") from err
        try:
            writer.write((json.dumps({"cast": {"command": command, **data}}) + "\n").encode())
            await writer.drain()
            async with asyncio.timeout(timeout):
                line = await reader.readline()
        except TimeoutError as err:
            raise HomeAssistantError("AtlasMedia Server did not answer the cast request in time") from err
        except (OSError, ValueError) as err:
            raise HomeAssistantError("AtlasMedia Server disconnected") from err
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass
        if not line:
            raise HomeAssistantError("AtlasMedia Server did not answer the cast request")
        try:
            result = json.loads(line)
        except ValueError as err:
            raise HomeAssistantError("AtlasMedia Server sent an invalid cast reply") from err
        if not isinstance(result, dict):
            raise HomeAssistantError("AtlasMedia Server sent an invalid cast reply")
        if result.get("error"):
            raise HomeAssistantError(str(result["error"]))
        return result

    async def browse(self, folder: str, timeout: float = 25) -> dict[str, Any]:
        request = secrets.token_hex(16)
        future: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._browse[request] = future
        try:
            await self.command("browse", request=request, folder=folder)
            async with asyncio.timeout(timeout):
                return await future
        except TimeoutError as err:
            raise HomeAssistantError("AtlasMedia did not respond. Open the player and try again.") from err
        finally:
            self._browse.pop(request, None)

    # ------------------------------------------------------------------ helpers
    @property
    def active(self) -> bool:
        return self.online and self.playback in ("playing", "paused", "buffering")

    def detail(self, key: str) -> Any:
        return self.details.get(key) if self.active else None
