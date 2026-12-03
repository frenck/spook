"""Tests for the script.get_traces action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import contextlib
import json
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.auth.const import GROUP_ID_USER
from homeassistant.components.trace.const import DEFAULT_STORED_TRACES
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_capture_events
import pytest

from custom_components.spook.ectoplasms.script.services.get_traces import (
    SpookService,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

SECRET = "hunter2-not-for-the-response"  # noqa: S105

GOOD_NIGHT = "script.good_night"


async def _setup(hass: HomeAssistant, **scripts: dict[str, Any]) -> None:
    """Set up the scripts and the action."""
    assert await async_setup_component(hass, "script", {"script": scripts})
    await hass.async_block_till_done()
    assert SpookService(hass).async_register()


async def _run(hass: HomeAssistant, entity_id: str = GOOD_NIGHT, **data: Any) -> None:
    """Run a script, and swallow the error it may end in."""
    with contextlib.suppress(HomeAssistantError):
        await hass.services.async_call(
            "script", entity_id.removeprefix("script."), data, blocking=True
        )


async def _traces(
    hass: HomeAssistant,
    entity_id: str | list[str] = GOOD_NIGHT,
    user: MockUser | None = None,
    **data: Any,
) -> dict[str, Any]:
    """Call the action, as this user when given, and return the response."""
    response = await hass.services.async_call(
        "script",
        "get_traces",
        {"entity_id": entity_id, **data},
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    return response


# Fails on the value it reads, when asked to: the error quotes that value.
SOMETIMES_FAILS = {
    "sequence": [
        {"variables": {"nothing": True}},
        {
            "if": "{{ fail | default(false) }}",
            "then": [{"variables": {"broken": "{{ secret | float }}"}}],
        },
    ]
}


async def test_a_finished_run(hass: HomeAssistant) -> None:
    """Test a run that finished is summarized, without a trigger."""
    await _setup(hass, good_night=SOMETIMES_FAILS)
    await _run(hass)

    response = await _traces(hass)

    assert list(response) == [GOOD_NIGHT]
    assert response[GOOD_NIGHT]["stored_traces"] == DEFAULT_STORED_TRACES
    [run] = response[GOOD_NIGHT]["runs"]

    assert list(run) == [
        "run_id",
        "started",
        "finished",
        "seconds",
        "ended",
        "failed",
        "error",
        "error_step",
        "stop_reason",
        "last_step",
    ]
    assert run["ended"] == "finished"
    assert run["failed"] is False
    assert run["error"] is None
    assert run["last_step"] == "sequence/1/if/condition/0"


async def test_a_run_that_failed(hass: HomeAssistant) -> None:
    """Test a run that ended in an error says so, where, and nothing it read."""
    await _setup(hass, good_night=SOMETIMES_FAILS)
    await _run(hass, fail=True, secret=SECRET)

    response = await _traces(hass)
    [run] = response[GOOD_NIGHT]["runs"]

    assert run["ended"] == "error"
    assert run["failed"] is True
    assert "float" in run["error"]
    assert run["error_step"] == "sequence/1/then/0"
    assert run["last_step"] == "sequence/1/then/0"
    assert SECRET not in json.dumps(response)


async def test_only_failed_and_limit(hass: HomeAssistant) -> None:
    """Test only failed runs, the newest first, cut at the limit."""
    await _setup(hass, good_night=SOMETIMES_FAILS)
    for fail in (True, False, True, False):
        await _run(hass, fail=fail, secret=SECRET)

    every = (await _traces(hass))[GOOD_NIGHT]["runs"]
    last_failed = (await _traces(hass, only_failed=True, limit=1))[GOOD_NIGHT]["runs"]

    assert [run["failed"] for run in every] == [False, True, False, True]
    assert last_failed == [every[1]]


async def test_every_script_its_own(hass: HomeAssistant) -> None:
    """Test each script gets its own runs."""
    await _setup(hass, good_night=SOMETIMES_FAILS, wake_up=SOMETIMES_FAILS)
    await _run(hass)
    await _run(hass)
    await _run(hass, entity_id="script.wake_up")

    response = await _traces(hass, entity_id=[GOOD_NIGHT, "script.wake_up"])

    assert [run["ended"] for run in response[GOOD_NIGHT]["runs"]] == ["finished"] * 2
    assert [run["ended"] for run in response["script.wake_up"]["runs"]] == ["finished"]


async def test_the_runs_it_is_set_to_keep(hass: HomeAssistant) -> None:
    """Test a script set to keep no traces has none to give."""
    await _setup(hass, good_night={**SOMETIMES_FAILS, "trace": {"stored_traces": 0}})
    await _run(hass)

    assert (await _traces(hass))[GOOD_NIGHT] == {"stored_traces": 0, "runs": []}


async def test_admins_only(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test only an admin reads the runs, like Home Assistant's trace listing."""
    await _setup(hass, good_night=SOMETIMES_FAILS)
    await _run(hass)

    assert len((await _traces(hass, user=hass_admin_user))[GOOD_NIGHT]["runs"]) == 1

    # A user who may use the house, but is no administrator. A read-only
    # user would be refused by Home Assistant itself, before Spook looks.
    user = await hass.auth.async_create_user("Anna", group_ids=[GROUP_ID_USER])
    with pytest.raises(Unauthorized):
        await _traces(hass, user=user)


async def test_an_error_stop_in_parallel_wins(hass: HomeAssistant) -> None:
    """Test a branch that stops with an error fails the run.

    Even when another branch stopped as planned before it.
    """
    await _setup(
        hass,
        good_night={
            "sequence": [
                {
                    "parallel": [
                        {"stop": "All done"},
                        {"stop": "The heater is broken", "error": True},
                    ]
                }
            ]
        },
    )
    await _run(hass)

    [run] = (await _traces(hass))[GOOD_NIGHT]["runs"]

    assert run["failed"] is True
    assert run["stop_reason"] == "The heater is broken"
    assert run["error_step"] == "sequence/0/parallel/1/sequence/0"


async def test_a_script_of_your_own_named_get_traces(hass: HomeAssistant) -> None:
    """Test Spook steps aside for a script of yours with the action's name."""
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"get_traces": {"sequence": [{"event": "spook_mine"}]}}},
    )
    await hass.async_block_till_done()

    assert not SpookService(hass).async_register()

    fired = async_capture_events(hass, "spook_mine")
    await hass.services.async_call("script", "get_traces", blocking=True)

    assert len(fired) == 1


async def test_a_script_made_later_with_its_id(hass: HomeAssistant) -> None:
    """Test unloading Spook leaves a script made later with the ID in place.

    Home Assistant hands the name to the script. Spook unregistering it
    after that would take away the script's action.
    """
    await _setup(hass, good_night=SOMETIMES_FAILS)
    service = SpookService(hass)
    service.async_remember_registration()

    mine = {"sequence": [{"event": "spook_mine"}]}
    with patch(
        "homeassistant.config.load_yaml_config_file",
        return_value={"script": {"good_night": SOMETIMES_FAILS, "get_traces": mine}},
    ):
        await hass.services.async_call("script", "reload", blocking=True)

    assert not service.async_unregister()

    fired = async_capture_events(hass, "spook_mine")
    await hass.services.async_call("script", "get_traces", blocking=True)
    assert len(fired) == 1


async def test_unregistering_its_own_action(hass: HomeAssistant) -> None:
    """Test Spook removes its action when the name is still its own."""
    await _setup(hass, good_night=SOMETIMES_FAILS)
    service = SpookService(hass)
    service.async_remember_registration()

    assert service.async_unregister()
    assert not hass.services.has_service("script", "get_traces")
