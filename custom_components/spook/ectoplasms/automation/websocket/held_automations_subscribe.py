"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.core import callback, split_entity_id

from ....base.websocket import AbstractSpookWebSocketCommand
from ....controls.timed_states import async_get_timed_states

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....controls.timed_states import TimedStates


class _HeldAutomationsSubscription:
    """One frontend following the held automations, over one connection."""

    def __init__(
        self,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
        timed_states: TimedStates,
    ) -> None:
        """Follow nothing yet."""
        self._connection = connection
        self._msg_id = msg_id
        self._timed_states = timed_states
        self._last_sent: dict[str, dict[str, str]] | None = None
        self._stop_listening: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> None:
        """Send what is held, and keep sending it, until told to stop."""
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)
        self._async_send()

        # Listened to last: a register that has already stopped calls back
        # straight away, and that has to come after the first event.
        self._stop_listening = self._timed_states.async_listen(
            self._async_send, self._async_spook_went
        )

    @callback
    def async_stop(self) -> None:
        """Stop following, the frontend having gone or asked."""
        if self._stop_listening is not None:
            self._stop_listening()
            self._stop_listening = None

    @callback
    def _async_spook_went(self) -> None:
        """Tell the frontend Spook went, so it waits for it, and stop."""
        self._stop_listening = None
        self._connection.subscriptions.pop(self._msg_id, None)
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )

    @callback
    def _async_send(self) -> None:
        """Send every automation being held, if that changed since last time.

        The whole list every time: it is a handful at most, and a frontend
        that reads one event on its own can never fall out of step.
        """
        # The same check Home Assistant makes before it hands this user the
        # states, see `_async_get_allowed_states` in its websocket commands.
        # Asked again for every event: a user moved to another group keeps
        # the connection, and from then on gets what the new group may read.
        user = self._connection.user
        permissions = user.permissions
        sees_everything = user.is_admin or permissions.access_all_entities(POLICY_READ)

        # The register holds lights and switches too, for
        # `homeassistant.turn_on_for` and `turn_off_for`. This is about the
        # automations.
        held = {
            entity_id: {"state": holding.state, "until": holding.until.isoformat()}
            for entity_id, holding in self._timed_states.async_held().items()
            if split_entity_id(entity_id)[0] == AUTOMATION_DOMAIN
            and (sees_everything or permissions.check_entity(entity_id, POLICY_READ))
        }

        # Somebody else's automation changing, or a light, is no news to a
        # user who may not see it.
        if held == self._last_sent:
            return

        self._last_sent = held
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"held": held})
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow the automations Spook holds: snoozed, or turned on for a while.

    Not for administrators only. The automation actions feature shows when a
    snoozed automation comes back, and dashboards are for everybody in the
    house. A user without admin rights gets the automations they may read,
    the same ones Home Assistant hands them the states of: when one of those
    comes back is no more than its state already tells them.
    """

    command = "spook/held_automations/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send every held automation, and again whenever that changes.

        An event holds `held`: by entity ID, the state the automation is held
        in (`off` for a snooze, `on` for turned on for a while) and `until`,
        when it goes back, in UTC. When Spook unloads, a last event holds
        `not_loaded` and the subscription ends: subscribe again once it is
        back.
        """
        _HeldAutomationsSubscription(
            connection, msg["id"], async_get_timed_states(hass)
        ).async_start()
