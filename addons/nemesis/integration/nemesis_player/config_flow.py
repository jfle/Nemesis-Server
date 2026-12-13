"""Add Nemesis players: found over MQTT (shown under Discovered), or picked from the list."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.helpers import entity_registry as er, selector

try:
    from homeassistant.helpers.service_info.mqtt import MqttServiceInfo
except ImportError:  # Home Assistant before 2025.1
    from homeassistant.components.mqtt import MqttServiceInfo  # type: ignore[attr-defined,no-redef]

from . import known_players
from .control import active_players
from .const import AVAILABILITY, CONF_NAME, CONF_PLAYER, CONF_REMOTE, CONF_VOLUME, DOMAIN


def _entity(domain: str) -> selector.EntitySelector:
    return selector.EntitySelector(selector.EntitySelectorConfig(domain=domain))


def _players(options: dict[str, str]) -> selector.SelectSelector:
    return selector.SelectSelector(
        selector.SelectSelectorConfig(
            options=[selector.SelectOptionDict(value=key, label=f"{name} ({key})") for key, name in options.items()],
            mode=selector.SelectSelectorMode.DROPDOWN,
        )
    )


class NemesisFlow(ConfigFlow, domain=DOMAIN):
    """One entry per Nemesis player."""

    VERSION = 2

    _player: str
    _name: str

    async def async_step_mqtt(self, discovery_info: MqttServiceInfo) -> ConfigFlowResult:
        """A player published its availability: offer it under Discovered."""
        match = AVAILABILITY.fullmatch(discovery_info.topic)
        if not match:
            return self.async_abort(reason="not_nemesis")
        self._player = match.group(1)
        await self.async_set_unique_id(self._player)
        self._abort_if_unique_id_configured()
        self._name = known_players(self.hass).get(self._player, "Nemesis Player")
        self.context["title_placeholders"] = {"name": self._name}
        return await self.async_step_confirm()

    async def async_step_confirm(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask before adding the discovered player."""
        if user_input is not None:
            return self.async_create_entry(title=self._name, data={CONF_PLAYER: self._player})
        self._set_confirm_only()
        return self.async_show_form(step_id="confirm", description_placeholders={"name": self._name})

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Pick one of the players Home Assistant already knows from MQTT."""
        configured = {entry.unique_id for entry in self._async_current_entries()}
        players = {key: name for key, name in (await active_players(self.hass) | known_players(self.hass)).items() if key not in configured}
        if not players:
            return self.async_abort(reason="no_players")
        if user_input is not None:
            player = user_input[CONF_PLAYER]
            await self.async_set_unique_id(player)
            self._abort_if_unique_id_configured()
            return self.async_create_entry(title=players.get(player, player), data={CONF_PLAYER: player})
        return self.async_show_form(
            step_id="user", data_schema=vol.Schema({vol.Required(CONF_PLAYER): _players(players)})
        )

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Change the player, and the optional Android TV remote (power) and volume device."""
        entry = self._get_reconfigure_entry()
        others = {e.unique_id for e in self._async_current_entries() if e.entry_id != entry.entry_id}
        players = {key: name for key, name in (await active_players(self.hass) | known_players(self.hass)).items() if key not in others}
        if entry.data.get(CONF_PLAYER) and entry.data[CONF_PLAYER] not in players:
            players[entry.data[CONF_PLAYER]] = entry.data[CONF_PLAYER]
        errors: dict[str, str] = {}
        if user_input is not None:
            volume = user_input.get(CONF_VOLUME)
            if volume and (row := er.async_get(self.hass).async_get(volume)) and row.platform == DOMAIN:
                errors[CONF_VOLUME] = "recursive_volume"
            if not errors:
                data = {CONF_PLAYER: user_input[CONF_PLAYER]}
                if entry.data.get(CONF_NAME):
                    data[CONF_NAME] = entry.data[CONF_NAME]
                for key in (CONF_REMOTE, CONF_VOLUME):
                    if user_input.get(key):
                        data[key] = user_input[key]
                return self.async_update_reload_and_abort(entry, unique_id=user_input[CONF_PLAYER], data=data)
        schema = vol.Schema(
            {
                vol.Required(CONF_PLAYER): _players(players),
                vol.Optional(CONF_REMOTE): _entity("remote"),
                vol.Optional(CONF_VOLUME): _entity("media_player"),
            }
        )
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(schema, entry.data),
            errors=errors,
        )
