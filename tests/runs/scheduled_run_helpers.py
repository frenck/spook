"""Scripts to start later, set up the way Home Assistant sets them up."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context, CoreState, callback
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_capture_events, async_fire_time_changed

from custom_components.spook.ectoplasms.script.services import (
    cancel_scheduled_run,
    list_scheduled_runs,
    run_at,
    run_in,
)
from custom_components.spook.runs.scheduled_runs import (
    DATA_SCHEDULED_RUNS,
    STORAGE_KEY,
    STORAGE_VERSION,
    async_catch_up_scheduled_runs,
    async_setup_scheduled_runs,
)

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import timedelta

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import Event, HomeAssistant

    from custom_components.spook.runs.scheduled_runs import ScheduledRuns

DRYER = "script.dryer_reminder"
WARM_UP = "script.warm_up"

# What every script here does: say it ran, what it was handed, and by whom.
RAN = "spook_test_script_ran"


def _says_it_ran(name: str) -> dict[str, Any]:
    """Return a script that fires an event naming itself and its message."""
    return {
        "sequence": [
            {
                "event": RAN,
                "event_data": {
                    "script": name,
                    "message": "{{ message | default('nothing') }}",
                },
            }
        ]
    }


SCRIPTS = {
    "script": {
        "dryer_reminder": _says_it_ran("dryer_reminder"),
        "warm_up": _says_it_ran("warm_up"),
    }
}


async def async_set_up_scripts(hass: HomeAssistant) -> list[Event]:
    """Set up the scripts, and return the list their runs land in."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "script", SCRIPTS)
    await hass.async_block_till_done()
    return async_capture_events(hass, RAN)


class Spook:
    """The register, set up the way Spook does, and the way to restart it."""

    def __init__(self) -> None:
        """Nothing set up yet."""
        self.stop: Callable[[], None] | None = None

    async def async_start(
        self, hass: HomeAssistant, *, running: bool = True
    ) -> ScheduledRuns:
        """Read what is written down and catch up, the way Spook does."""
        if running:
            hass.set_state(CoreState.running)

        self.stop = await async_setup_scheduled_runs(hass)
        await async_catch_up_scheduled_runs(hass)
        return hass.data[DATA_SCHEDULED_RUNS]

    async def async_restart(self, hass: HomeAssistant) -> ScheduledRuns:
        """Start over from what is on disk, the way a restart does."""
        await hass.async_block_till_done()

        if self.stop is not None:
            self.stop()

        return await self.async_start(hass)


async def async_set_up_actions(hass: HomeAssistant) -> Spook:
    """Set up the register and the four actions on it."""
    spook = Spook()
    await spook.async_start(hass)

    for module in (run_in, run_at, cancel_scheduled_run, list_scheduled_runs):
        assert module.SpookService(hass).async_register()

    return spook


def on_disk(hass_storage: dict[str, Any], records: Any) -> None:
    """Put records in the store, the way a run before the restart left them."""
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": STORAGE_KEY,
        "data": records,
    }


def record(at: Any, **more: Any) -> dict[str, Any]:
    """Return one stored record, in the shape the store keeps them."""
    return {
        "at": at.isoformat() if hasattr(at, "isoformat") else at,
        "variables": {},
        "user_id": None,
        "skip_if_missed": False,
        **more,
    }


async def async_schedule(
    hass: HomeAssistant,
    action: str,
    context: Context | None = None,
    **data: Any,
) -> dict[str, Any]:
    """Call one of the actions the way an automation would, with a response."""
    response = await hass.services.async_call(
        "script",
        action,
        data,
        blocking=True,
        context=context or Context(),
        return_response=True,
    )
    await hass.async_block_till_done()
    assert response is not None
    return dict(response)


async def async_pass(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, amount: timedelta
) -> None:
    """Let a stretch of time go by."""
    freezer.tick(amount)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


@callback
def async_stop_waiting(hass: HomeAssistant) -> None:
    """Stop a register a test left with runs to wait for.

    A wait still armed when the test ends is a lingering timer, which fails
    the test.
    """
    if (scheduled_runs := hass.data.get(DATA_SCHEDULED_RUNS)) is not None:
        scheduled_runs.async_stop()


def ran(events: list[Event]) -> list[tuple[str, str, str | None]]:
    """Return which script ran, with what message, for whom, in order."""
    return [
        (event.data["script"], event.data["message"], event.context.user_id)
        for event in events
    ]
