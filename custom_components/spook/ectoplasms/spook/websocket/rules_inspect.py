"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ..rules import ERR_NOT_RUNNING, ERR_UNKNOWN_RULE, async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Have Spook's rules look again now, one, several or all of them."""

    command = "spook/rules/inspect"
    admin_only = True
    schema = {
        vol.Optional("rules"): vol.All([str], vol.Length(min=1)),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Ask the rules for a look, and answer with the rules asked, at once.

        Without rules, every rule that runs is asked. All or nothing: one rule
        Spook does not have, or that does not run, and none is asked.

        Asked the way anything else asks a rule for a look, through the
        debouncer of its repair. A look is then never started twice at once,
        and asking again while one runs gives at most one more after it,
        however often it was asked. How each look went comes through
        `spook/rules/subscribe`, not in the answer.

        A repair that still waits for its first look after a start, like one
        that waits for the recorder, lets an ask go, the same as any other
        that comes in before then. It looks once its time comes.
        """
        if (set_up := async_set_up_rules(hass, connection, msg)) is None:
            return

        _, manager = set_up
        running = {
            repair.repair: repair
            for repair in manager.repairs
            if repair.repair in manager.rules
        }
        asked: list[str] = sorted(set(msg.get("rules", running)))

        if unknown := [rule_id for rule_id in asked if rule_id not in manager.rules]:
            connection.send_error(
                msg["id"],
                ERR_UNKNOWN_RULE,
                f"Spook has no rule {', '.join(unknown)}.",
            )
            return

        if not_running := [rule_id for rule_id in asked if rule_id not in running]:
            connection.send_error(
                msg["id"],
                ERR_NOT_RUNNING,
                f"Spook does not run {', '.join(not_running)} right now.",
            )
            return

        for rule_id in asked:
            running[rule_id].inspect_debouncer.async_schedule_call()

        connection.send_result(msg["id"], {"rules": asked})
