"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from ....const import DOMAIN
from ....settings import SIGNAL_RULES_CHANGED
from ....websocket import AbstractSpookWebSocketCommand
from ..rules import async_describe_rules, async_set_up_rules, rule_of_issue

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

    from ....repairs import SpookRepairManager

# What ends every subscription of a loaded Spook, by its config entry. One
# set per entry, handed to the entry once, so a subscription that ends on its
# own takes itself out again. Handed to the entry one by one, every panel
# that was ever opened would hold on to its connection until Spook unloads.
DATA_RULE_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_rule_subscriptions"
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_RULE_SUBSCRIPTIONS, {})

    if entry.entry_id not in subscriptions:
        subscriptions[entry.entry_id] = set()

        @callback
        def _async_spook_went() -> None:
            """End every subscription of the Spook that went."""
            for end_one in list(subscriptions.pop(entry.entry_id, ())):
                end_one()

        entry.async_on_unload(_async_spook_went)

    ending = subscriptions[entry.entry_id]
    ending.add(end)
    return lambda: ending.discard(end)


@callback
def _async_is_spook_issue(event_data: ir.EventIssueRegistryUpdatedData) -> bool:
    """Return whether the issue is one of Spook's."""
    return event_data["domain"] == DOMAIN


class _RulesSubscription:
    """One panel following Spook's rules, over one connection."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
        manager: SpookRepairManager,
    ) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._manager = manager
        self._rule_ids = frozenset(manager.rules)
        self._last_sent: dict[str, dict[str, Any]] = {}
        self._stops: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Follow the rules, until the panel or Spook stops it."""
        self._stops = [
            async_dispatcher_connect(
                self._hass, SIGNAL_RULES_CHANGED, self._async_rules_switched
            ),
            self._hass.bus.async_listen(
                ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED,
                self._async_issue_changed,
                event_filter=_async_is_spook_issue,
            ),
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)
        self._async_send_changed(self._rule_ids)

    @callback
    def async_stop(self) -> None:
        """Stop following, for the panel that asked, or for Spook going."""
        while self._stops:
            self._stops.pop()()

    @callback
    def _async_spook_went(self) -> None:
        """Tell the panel Spook went, so it waits for it, and stop."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )
        self._connection.subscriptions.pop(self._msg_id, None)
        self.async_stop()

    @callback
    def _async_rules_switched(self, switched: frozenset[str]) -> None:
        """Send the rules that were switched."""
        self._async_send_changed(switched & self._rule_ids)

    @callback
    def _async_issue_changed(
        self, event: Event[ir.EventIssueRegistryUpdatedData]
    ) -> None:
        """Send the rule of an issue that changed, if its counts did."""
        if (rule_id := rule_of_issue(self._rule_ids, event.data["issue_id"])) is None:
            return

        self._async_send_changed((rule_id,))

    @callback
    def _async_send_changed(self, rule_ids: Iterable[str]) -> None:
        """Send the rules whose description changed since they were sent.

        Not on every update of an issue: a round that files the same issues
        again updates every one of them, and changes nothing a panel shows.
        """
        changed = [
            rule
            for rule in async_describe_rules(self._hass, self._manager, rule_ids)
            if self._last_sent.get(rule["rule_id"]) != rule
        ]
        if not changed:
            return

        self._last_sent.update((rule["rule_id"], rule) for rule in changed)
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"rules": changed})
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow Spook's rules: switched, or what they found changed."""

    command = "spook/rules/subscribe"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send every rule, and after that every rule that changed.

        Ends on its own when Spook unloads, with a last event saying so: the
        refusal of an unloaded Spook only covers calls, not a subscription an
        earlier call left running.
        """
        if (set_up := async_set_up_rules(hass, connection, msg)) is None:
            return

        entry, manager = set_up
        _RulesSubscription(hass, connection, msg["id"], manager).async_start(entry)
