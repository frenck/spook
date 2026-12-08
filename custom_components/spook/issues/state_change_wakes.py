"""Spook - Your homie. One state change listener, shared by many repairs.

Most repairs want to look again when an entity of theirs comes or goes, and
the automation repairs when an automation is turned on or off. Each used to
put a listener of its own on the bus for that. Home Assistant runs the event
filter of every listener on every state change in the house, which is the
busiest path there is: dozens of repairs asking the same question, each on
their own.

Now there is one listener per question, for all of them. It answers once,
and only wakes the repairs it is about, picked by domain. A repair is woken
the same way it was before: its action runs as the bus would have run it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import (
    ATTR_RESTORED,
    EVENT_STATE_CHANGED,
    STATE_OFF,
    STATE_ON,
)
from homeassistant.core import HassJob, callback
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine, Mapping

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, State

    type WakeAction = Callable[[Event[Any]], Coroutine[Any, Any, None] | None]

# Subscribers for an entity of any domain are kept under this. It is no
# domain anything can have, so it never meets one that is.
_ANY_DOMAIN: Final = "*"


@dataclass(slots=True)
class _SharedListener:
    """The one bus listener for a question, and who wants to hear about it.

    Subscribers are kept in tuples, swapped for a new one on every change.
    A subscriber that leaves while the others are being woken does not
    disturb the round: like the bus, it wakes who was there when it began.
    """

    subscribers: dict[str, tuple[HassJob[..., Any], ...]] = field(default_factory=dict)
    remove_listener: CALLBACK_TYPE | None = None

    @callback
    def async_wake(
        self, hass: HomeAssistant, keys: tuple[str, ...], event: Event[Any]
    ) -> None:
        """Wake everyone subscribed under these keys.

        Who that is gets settled before anyone is woken, so somebody coming
        or leaving under one key while another is woken waits for the next
        event, like everyone else.
        """
        jobs = [job for key in keys for job in self.subscribers.get(key, ())]
        for job in jobs:
            # One failing subscriber should not keep the next from waking,
            # just as the bus keeps one listener from stopping the next.
            try:
                hass.async_run_hass_job(job, event)
            except Exception:  # noqa: BLE001 # pylint: disable=broad-exception-caught
                LOGGER.exception("Error waking %s", job)


_ADDED_OR_REMOVED: HassKey[_SharedListener] = HassKey(
    "spook_entity_added_or_removed_listener"
)
_TURNED_ON_OR_OFF: HassKey[_SharedListener] = HassKey(
    "spook_automation_turned_on_or_off_listener"
)


@callback
def _async_subscribe(
    hass: HomeAssistant,
    data_key: HassKey[_SharedListener],
    key: str,
    action: WakeAction,
    async_listen: Callable[[_SharedListener], CALLBACK_TYPE],
) -> CALLBACK_TYPE:
    """Subscribe to a shared listener, putting it on the bus for the first.

    The returned callback unsubscribes again, and takes the listener off the
    bus once nobody is left.
    """
    shared = hass.data.get(data_key)
    if shared is None:
        shared = hass.data[data_key] = _SharedListener()
        shared.remove_listener = async_listen(shared)

    job: HassJob[..., Any] = HassJob(action, f"spook wake on {key}")
    shared.subscribers[key] = (*shared.subscribers.get(key, ()), job)

    @callback
    def _async_unsubscribe() -> None:
        """Leave, and take the listener off the bus if it was the last."""
        subscribed = shared.subscribers.get(key, ())
        if job not in subscribed:
            return

        if remaining := tuple(other for other in subscribed if other is not job):
            shared.subscribers[key] = remaining
        else:
            del shared.subscribers[key]

        if shared.subscribers:
            return

        if hass.data.get(data_key) is shared:
            del hass.data[data_key]
        if (remove_listener := shared.remove_listener) is not None:
            shared.remove_listener = None
            remove_listener()

    return _async_unsubscribe


def _is_restored(state: State) -> bool:
    """Return whether a state is the one kept while its entity is away."""
    return state.attributes.get(ATTR_RESTORED) is True


@callback
def _came_or_went(event_data: Mapping[str, Any]) -> bool:
    """Return whether an entity may have appeared or gone, not just changed.

    The loosest of the two rules below, so anybody could be interested. Which
    rule holds for whom is sorted out once it got through.
    """
    old_state = event_data.get("old_state")
    new_state = event_data.get("new_state")
    if old_state is None or new_state is None:
        return True

    return _is_restored(old_state) or _is_restored(new_state)


@callback
def async_listen_entity_added_or_removed(
    hass: HomeAssistant, *, domain: bool | str, action: WakeAction
) -> CALLBACK_TYPE:
    """Run an action when an entity appears or goes.

    Of any domain for `True`, of the one domain named otherwise.

    For one domain, an entity also goes and comes back when it passes through
    the state Home Assistant keeps for it while it is away. A reload takes an
    entity in the entity registry away without taking its state: that turns
    unavailable and restored until the entity is back, so neither side of it
    is ever no state at all. For any domain that is left out, as an entity
    that is only away for a moment changes nothing about whether it exists.
    """

    @callback
    def _async_listen(shared: _SharedListener) -> CALLBACK_TYPE:
        """Put the one listener for everyone on the bus."""

        @callback
        def _async_came_or_went(event: Event[Any]) -> None:
            """Wake who this is about."""
            data = event.data
            keys: tuple[str, ...] = ()
            if data.get("old_state") is None or data.get("new_state") is None:
                keys = (_ANY_DOMAIN,)

            # Through the filter, a state that is restored counts as away
            # too. That is the rule for one domain, so all of them are woken.
            entity_domain, dot, _ = data["entity_id"].partition(".")
            if dot:
                keys = (*keys, entity_domain)

            shared.async_wake(hass, keys, event)

        return hass.bus.async_listen(
            EVENT_STATE_CHANGED, _async_came_or_went, event_filter=_came_or_went
        )

    return _async_subscribe(
        hass,
        _ADDED_OR_REMOVED,
        _ANY_DOMAIN if domain is True else str(domain),
        action,
        _async_listen,
    )


@callback
def _automation_turned_on_or_off(event_data: Mapping[str, Any]) -> bool:
    """Return whether an automation went from off to on, or back."""
    if not event_data["entity_id"].startswith(f"{AUTOMATION_DOMAIN}."):
        return False
    if (old := event_data["old_state"]) is None or (
        new := event_data["new_state"]
    ) is None:
        return False
    # Every run updates an automation's attributes, and those are not
    # a reason to look; only the switch between on and off is.
    return {old.state, new.state} == {STATE_ON, STATE_OFF}


@callback
def async_listen_automation_turned_on_or_off(
    hass: HomeAssistant, action: WakeAction
) -> CALLBACK_TYPE:
    """Run an action when an automation is turned on or off."""

    @callback
    def _async_listen(shared: _SharedListener) -> CALLBACK_TYPE:
        """Put the one listener for everyone on the bus."""

        @callback
        def _async_turned_on_or_off(event: Event[Any]) -> None:
            """Wake everyone, it is about automations for all of them."""
            shared.async_wake(hass, (AUTOMATION_DOMAIN,), event)

        return hass.bus.async_listen(
            EVENT_STATE_CHANGED,
            _async_turned_on_or_off,
            event_filter=_automation_turned_on_or_off,
        )

    return _async_subscribe(
        hass, _TURNED_ON_OR_OFF, AUTOMATION_DOMAIN, action, _async_listen
    )
