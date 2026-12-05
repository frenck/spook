"""Tests for the spook__setup_info tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant import setup
from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
)
from homeassistant.core import CoreState
from homeassistant.setup import SetupPhases, async_pause_setup, async_start_setup

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_TOOL = "spook__setup_info"


@pytest.fixture
def template_hub(hass: HomeAssistant) -> MockConfigEntry:
    """Return a loaded template hub."""
    entry = MockConfigEntry(domain="template", title="Living room sensors")
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.LOADED)
    return entry


@pytest.fixture
def timed_start(hass: HomeAssistant, template_hub: MockConfigEntry) -> None:
    """Time a start, the way Home Assistant does while it is starting.

    Template sets itself up in a second, then its entry in three, one of which
    is spent waiting on its platforms to import. Sun takes half a second.
    """
    hass.set_state(CoreState.starting)
    clock = [0.0, 1.0, 10.0, 11.0, 12.0, 13.0, 20.0, 20.5]
    with patch.object(setup.time, "monotonic", side_effect=clock):
        with async_start_setup(hass, "template", SetupPhases.SETUP):
            pass
        with (
            async_start_setup(
                hass,
                "template",
                SetupPhases.CONFIG_ENTRY_SETUP,
                group=template_hub.entry_id,
            ),
            async_pause_setup(hass, SetupPhases.WAIT_IMPORT_PLATFORMS),
        ):
            pass
        with async_start_setup(hass, "sun", SetupPhases.SETUP):
            pass
    hass.set_state(CoreState.running)


@pytest.mark.usefixtures("timed_start")
async def test_timings_are_slowest_first_with_their_phases(
    call: CallTool, hass_admin_user: MockUser, template_hub: MockConfigEntry
) -> None:
    """Test the timings, phase by phase, the wait taken off the total."""
    result = await call(_TOOL, hass_admin_user)

    assert not result.error, result.data
    assert "note" not in result.data
    assert result.data["timings"] == {
        "total": 2,
        "items": [
            {
                "domain": "template",
                "name": "Template",
                "seconds": 3.0,
                "phases": {"setup": 1.0, "config_entry_setup": 3.0},
                "waited": {"wait_import_platforms": 1.0},
                "slowest_entry": {
                    "entry_id": template_hub.entry_id,
                    "title": "Living room sensors",
                },
            },
            {
                "domain": "sun",
                "name": "Sun",
                "seconds": 0.5,
                "phases": {"setup": 0.5},
            },
        ],
    }
    assert result.data["not_loaded"]["items"] == []
    assert result.data["not_loaded"]["hint"]


@pytest.mark.usefixtures("timed_start")
async def test_the_limit_caps_and_says_how_many_more(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test only the slowest are listed, with the rest counted."""
    result = await call(_TOOL, hass_admin_user, limit=1)

    timings = result.data["timings"]
    assert [row["domain"] for row in timings["items"]] == ["template"]
    assert (timings["total"], timings["more"]) == (2, 1)


async def test_entries_that_are_not_loaded(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test every enabled entry that is not loaded is listed, and only those."""
    retrying = MockConfigEntry(domain="template", title="Attic sensors")
    retrying.add_to_hass(hass)
    retrying.mock_state(hass, ConfigEntryState.SETUP_RETRY, reason="Source is offline")
    broken = MockConfigEntry(domain="sun", title="Sun")
    broken.add_to_hass(hass)
    broken.mock_state(hass, ConfigEntryState.SETUP_ERROR, reason="It exploded")
    never = MockConfigEntry(domain="derivative", title="Home")
    never.add_to_hass(hass)

    for left_out in (
        MockConfigEntry(domain="template", disabled_by=ConfigEntryDisabler.USER),
        MockConfigEntry(domain="template", source=SOURCE_IGNORE),
    ):
        left_out.add_to_hass(hass)
    loaded = MockConfigEntry(domain="sun", title="Loaded sun")
    loaded.add_to_hass(hass)
    loaded.mock_state(hass, ConfigEntryState.LOADED)

    result = await call(_TOOL, hass_admin_user)

    assert not result.error, result.data
    assert result.data["not_loaded"] == {
        "total": 3,
        "items": [
            {
                "entry_id": never.entry_id,
                "domain": "derivative",
                "name": "Derivative",
                "title": "Home",
                "state": "not_loaded",
                "reason": None,
            },
            {
                "entry_id": broken.entry_id,
                "domain": "sun",
                "name": "Sun",
                "title": "Sun",
                "state": "setup_error",
                "reason": "It exploded",
            },
            {
                "entry_id": retrying.entry_id,
                "domain": "template",
                "name": "Template",
                "title": "Attic sensors",
                "state": "setup_retry",
                "reason": "Source is offline",
                "retry": (
                    "On its own, after a wait that doubles with every try, "
                    "from 5 seconds up to 10 minutes, or longer when the "
                    "integration asked for it."
                ),
            },
        ],
    }


async def test_a_retry_while_starting_waits_for_the_start(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a retry during the start is said to come once it has finished."""
    retrying = MockConfigEntry(domain="template", title="Attic sensors")
    retrying.add_to_hass(hass)
    retrying.mock_state(hass, ConfigEntryState.SETUP_RETRY)
    hass.set_state(CoreState.starting)

    result = await call(_TOOL, hass_admin_user)

    hass.set_state(CoreState.running)
    assert result.data["note"]
    [row] = result.data["not_loaded"]["items"]
    assert row["retry"] == "Once Home Assistant has finished starting."


@pytest.mark.usefixtures("timed_start")
async def test_one_integration(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the domain filter narrows both the timings and the entries."""
    for domain in ("template", "sun"):
        MockConfigEntry(domain=domain).add_to_hass(hass)

    result = await call(_TOOL, hass_admin_user, domain="sun")

    assert [row["domain"] for row in result.data["timings"]["items"]] == ["sun"]
    assert [row["domain"] for row in result.data["not_loaded"]["items"]] == ["sun"]


@pytest.mark.usefixtures("timed_start")
async def test_only_problems_leaves_out_the_timings(
    call: CallTool, hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test asking only for problems leaves out the timings."""
    MockConfigEntry(domain="sun").add_to_hass(hass)

    result = await call(_TOOL, hass_admin_user, only_problems=True)

    assert "timings" not in result.data
    assert result.data["not_loaded"]["total"] == 1


async def test_no_timings_says_why(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a house without timings says so, rather than an empty list."""
    result = await call(_TOOL, hass_admin_user, domain="template")

    assert result.data["timings"]["items"] == []
    assert "not set up during the last start" in result.data["timings"]["hint"]


async def test_only_for_a_signed_in_administrator(
    call: CallTool, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Test entry titles, often an address, are not told without a user."""
    del hass_admin_user
    assert (await call(_TOOL, None)).error
    assert (await call(_TOOL, hass_read_only_user)).error
