"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, override

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....happiness.gathering import SIGNAL_HAPPINESS_CHANGED, async_get_happiness

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....happiness.model import CheckResult, Happiness, LensResult

# What ends every subscription of a loaded Spook, by its config entry, the
# same way the rules subscription does it.
DATA_HAPPINESS_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_happiness_subscriptions"
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_HAPPINESS_SUBSCRIPTIONS, {})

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


def _lens(result: LensResult) -> dict[str, Any]:
    """Return one lens, the way the frontend reads it."""
    return {
        "score": result.score,
        "counts": asdict(result.counts),
        "failing": list(result.failing),
        "noticed": list(result.noticed),
        # Only the configuration lens has parts. The others send an empty
        # object rather than none, so a frontend reads every lens the same.
        "parts": {part.value: score for part, score in result.part_scores.items()},
    }


def _check(result: CheckResult) -> dict[str, Any]:
    """Return one check, the way the frontend reads it."""
    check = result.check
    return {
        "lens": check.lens.value,
        "part": None if check.part is None else check.part.value,
        "weight": check.weight,
        "noticed": check.noticed,
        "spook_rule": check.spook_rule,
        # The cap the check holds the number at when it fails. Home
        # Assistant's age has a ladder of them instead, so it has none here:
        # the cap of the happiness says which one bites.
        "cap": check.cap,
        "state": result.state.value,
        # A float, as JSON has no fractions. The model keeps the exact one
        # for its sums: this is only for showing.
        "credit": None if result.credit is None else float(result.credit),
        "findings_ignored": result.findings_ignored,
        # What the number gains when this check alone passes. Worked out by
        # the model, so the frontend never redoes its arithmetic.
        "gain": result.gain,
        # Findings that are there, and do not count yet: shown right away,
        # with when the first of them will. None when it never does on its
        # own.
        "waiting": len(result.waiting),
        "counts_at": counts_at.isoformat()
        if result.waiting and (counts_at := result.waiting[0])
        else None,
    }


def _happiness_message(happiness: Happiness | None) -> dict[str, Any] | None:
    """Return the happiness, the way the frontend reads it.

    Everything the model works out, and nothing it does not: which finding,
    entity or name is behind a check is not in the model yet.
    """
    if happiness is None:
        return None

    return {
        "model_version": happiness.model_version,
        "number": happiness.number,
        "total": happiness.total,
        "mood": None if happiness.mood is None else happiness.mood.value,
        "cap": None if happiness.cap is None else asdict(happiness.cap),
        "counts": asdict(happiness.counts),
        "noticed": list(happiness.noticed),
        "lenses": {
            lens.value: _lens(result) for lens, result in happiness.lenses.items()
        },
        "checks": {key: _check(result) for key, result in happiness.checks.items()},
    }


class _HappinessSubscription:
    """One frontend following Spook's happiness, over one connection."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
    ) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._stops: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Send the happiness, and keep sending it, until told to stop."""
        self._stops = [
            # Only sent for a happiness that moved, so there is nothing to
            # leave out here.
            async_dispatcher_connect(
                self._hass, SIGNAL_HAPPINESS_CHANGED, self._async_send
            ),
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)

        # Also while there is no word yet, right after a start: a frontend
        # that waits for the first one shows nothing until the home settled.
        self._async_send(async_get_happiness(self._hass))

    @callback
    def async_stop(self) -> None:
        """Stop following, for the frontend that asked, or for Spook going."""
        while self._stops:
            self._stops.pop()()

    @callback
    def _async_spook_went(self) -> None:
        """Tell the frontend Spook went, so it waits for it, and stop."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )
        self._connection.subscriptions.pop(self._msg_id, None)
        self.async_stop()

    @callback
    def _async_send(self, happiness: Happiness | None) -> None:
        """Send the whole happiness, so one event on its own is the full picture."""
        self._connection.send_message(
            websocket_api.event_message(
                self._msg_id, {"happiness": _happiness_message(happiness)}
            )
        )


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow Spook's happiness with the home.

    For administrators only, like the rest of Spook's panel. Its checks say
    whether a password leaked, Docker is open to the network, or the disk is
    wearing out: what is wrong with the system, not with a dashboard.
    """

    command = "spook/happiness/subscribe"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send the happiness, and again whenever it moves.

        An event holds `happiness`: None until the home settled after a
        start, then everything the model worked out. When Spook unloads, a
        last event holds `not_loaded` and the subscription ends: subscribe
        again once it is back.
        """
        if not (entries := hass.config_entries.async_loaded_entries(DOMAIN)):
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        _HappinessSubscription(hass, connection, msg["id"]).async_start(entries[0])
