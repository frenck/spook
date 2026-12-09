"""Tests for the spook__ignore_idea and spook__unignore_idea tools.

An idea the person does not want is remembered for the house, in Spook's
own settings: it survives a restart, and goes along in a backup. The list
of ideas and the next steps leave it out, and say how many they left out.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.setup import async_setup_component

from custom_components.spook.base.settings import (
    DATA_SETTINGS,
    IDEAS_NOT_WANTED,
    STORAGE_KEY,
    async_get_settings,
    async_setup_settings,
)
from custom_components.spook.ideas.finding import async_catalogue
from custom_components.spook.ideas.tools import async_idea_candidates
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_IGNORE = "spook__ignore_idea"
_UNIGNORE = "spook__unignore_idea"
_LIST = "spook__list_ideas"

# A house with a vacuum and nothing else: a handful of ideas fit it fully.
_VACUUM_IDEA = "vacuum_stuck_or_in_error"


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Set up Spook's settings, and a house with a robot vacuum."""
    assert await async_setup_component(hass, "persistent_notification", {})
    await async_setup_settings(hass)
    hass.states.async_set("vacuum.robot", "docked", {"friendly_name": "Robot"})


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def _ids(result: Any) -> list[str]:
    """Return the IDs of the ideas of a list, in order."""
    assert not result.error, result.data
    return [row["id"] for row in result.data["ideas"]]


async def test_an_ignored_idea_is_left_out_and_counted(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the list leaves an ignored idea out, says so, and shows it on request."""
    assert _VACUUM_IDEA in _ids(await call(_LIST, hass_admin_user, limit=50))

    result = await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    assert not result.error, result.data
    assert result.data["action"] == "ignored"
    assert result.data["idea"] == _VACUUM_IDEA
    assert "spook__unignore_idea" in result.data["next"]

    listed = await call(_LIST, hass_admin_user, limit=50)
    assert _VACUUM_IDEA not in _ids(listed)
    assert listed.data["not_wanted_left_out"] == 1
    assert "1 idea left out" in listed.data["next"]
    assert "not_wanted true" in listed.data["next"]

    shown = await call(_LIST, hass_admin_user, limit=50, not_wanted=True)
    rows = {row["id"]: row for row in shown.data["ideas"]}
    assert rows[_VACUUM_IDEA]["not_wanted"] is True
    assert "not_wanted_left_out" not in shown.data

    # Asked for by name, it is still there in full, with a word of warning.
    started = await call("spook__start_idea", hass_admin_user, idea=_VACUUM_IDEA)
    assert started.data["not_wanted"] is True
    assert started.data["next"].startswith("The person said they do not want")


async def test_ignoring_twice_is_ignoring(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test ignoring an idea that is ignored already changes nothing."""
    await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    result = await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)

    assert result.data["action"] == "already_ignored"
    assert async_get_settings(hass).ideas_not_wanted == {_VACUUM_IDEA}


async def test_unignore_brings_it_back(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea comes back once unignored, and unignoring twice is no change."""
    await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)

    result = await call(_UNIGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    assert result.data["action"] == "unignored"
    assert _VACUUM_IDEA in _ids(await call(_LIST, hass_admin_user, limit=50))
    assert async_get_settings(hass).ideas_not_wanted == frozenset()

    result = await call(_UNIGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    assert result.data["action"] == "not_ignored"


@pytest.mark.parametrize("tool", [_IGNORE, _UNIGNORE])
async def test_an_idea_that_is_not_there_changes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool, tool: str
) -> None:
    """Test an unknown ID is refused, and says where to find one."""
    result = await call(tool, hass_admin_user, idea="make_coffee_by_telepathy")

    assert result.error
    assert "spook__list_ideas" in result.data["error"]
    assert "Nothing was changed" in result.data["error"]
    assert async_get_settings(hass).ideas_not_wanted == frozenset()


async def test_an_idea_ignored_by_an_old_id_follows_its_merge(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an idea not wanted by an ID it had before a merge stays not wanted.

    Unignoring it by its ID of now takes every ID it is stored by.
    """
    catalogue = await async_catalogue(hass)
    catalogue.moved["vacuum_stuck"] = _VACUUM_IDEA
    async_get_settings(hass).async_set_ideas_wanted(["vacuum_stuck"], wanted=False)

    assert _VACUUM_IDEA not in _ids(await call(_LIST, hass_admin_user, limit=50))

    # Ignoring it again by either ID is no change: it is one idea.
    for said in ("vacuum_stuck", _VACUUM_IDEA):
        result = await call(_IGNORE, hass_admin_user, idea=said)
        assert result.data["idea"] == _VACUUM_IDEA
        assert result.data["action"] == "already_ignored"
        assert async_get_settings(hass).ideas_not_wanted == frozenset({"vacuum_stuck"})

    result = await call(_UNIGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    assert result.data["action"] == "unignored"
    assert async_get_settings(hass).ideas_not_wanted == frozenset()


async def test_ignored_is_written_down_and_read_back(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test the ideas nobody wants go in Spook's settings file, and survive a restart.

    That file is in Home Assistant's storage, so a backup holds it.
    """
    await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    await call(_IGNORE, hass_admin_user, idea="leak_alert")
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"][IDEAS_NOT_WANTED] == [
        "leak_alert",
        _VACUUM_IDEA,
    ]

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    assert async_get_settings(hass).ideas_not_wanted == {"leak_alert", _VACUUM_IDEA}

    # Wanted again, nothing is left on disk.
    await call(_UNIGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    await call(_UNIGNORE, hass_admin_user, idea="leak_alert")
    await _write_it_down(hass, freezer)
    assert IDEAS_NOT_WANTED not in hass_storage[STORAGE_KEY]["data"]


async def test_the_next_steps_leave_ignored_ideas_out(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test what the grow group of spook__next_steps counts leaves them out too."""
    found = await async_idea_candidates(hass, [], fits=("full",))
    assert _VACUUM_IDEA in [candidate.idea.id for candidate in found.ideas]

    await call(_IGNORE, hass_admin_user, idea=_VACUUM_IDEA)
    found = await async_idea_candidates(hass, [], fits=("full",))

    assert _VACUUM_IDEA not in [candidate.idea.id for candidate in found.ideas]
    assert found.not_wanted == 1


@pytest.mark.parametrize("tool", [_IGNORE, _UNIGNORE])
async def test_only_administrators_say_what_the_house_wants(
    hass: HomeAssistant, paulus: User, call: CallTool, tool: str
) -> None:
    """Test somebody who is no administrator changes nothing."""
    result = await call(tool, paulus, idea=_VACUUM_IDEA)

    assert result.error
    assert async_get_settings(hass).ideas_not_wanted == frozenset()
