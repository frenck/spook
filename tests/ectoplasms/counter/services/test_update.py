"""Tests for the counter.update action.

The shared base is tested in depth with the input number. These pin what is
the counter's own.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_capture_events
import pytest

from homeassistant.components.counter import DOMAIN
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.entity_component import DATA_INSTANCES

from custom_components.spook.ectoplasms.counter.services import update
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from homeassistant.core import Event, HomeAssistant
    from homeassistant.helpers import entity_registry as er

pytestmark = pytest.mark.usefixtures("spook_translations")

COUNTER = "counter.goals"


@pytest.fixture(autouse=True)
async def _counters(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up a counter made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [
            {
                "id": "goals",
                "name": "Goals",
                "initial": 0,
                "minimum": None,
                "maximum": None,
                "restore": True,
                "step": 1,
                "icon": "mdi:soccer",
            }
        ],
        {"from_yaml": {"name": "From YAML"}},
        update,
    )


async def test_a_new_season_renames_it_and_keeps_the_rest(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    entity_registry: er.EntityRegistry,
) -> None:
    """The name changes and is stored; the entity ID and the rest stay."""
    await async_change(hass, DOMAIN, "update", COUNTER, name="Goals 2026/27")

    assert hass.states.get(COUNTER).name == "Goals 2026/27"
    assert entity_registry.async_get_entity_id(DOMAIN, DOMAIN, "goals") == COUNTER
    assert (await async_stored(hass, hass_storage, DOMAIN))["goals"] == {
        "id": "goals",
        "name": "Goals 2026/27",
        "initial": 0,
        "minimum": None,
        "maximum": None,
        "restore": True,
        "step": 1,
        "icon": "mdi:soccer",
    }


async def test_a_limit_can_be_set_and_cleared_again(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A counter can be without a limit, so null takes it away again."""
    await hass.services.async_call(
        DOMAIN, "set_value", {"entity_id": COUNTER, "value": 12}, blocking=True
    )

    await async_change(hass, DOMAIN, "update", COUNTER, maximum=10)

    # Home Assistant moves the count inside the new limit itself.
    assert hass.states.get(COUNTER).state == "10"

    await async_change(hass, DOMAIN, "update", COUNTER, maximum=None)

    assert (await async_stored(hass, hass_storage, DOMAIN))["goals"]["maximum"] is None


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a counter made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"counter\.from_yaml is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", "counter.from_yaml", name="Something else"
        )


async def test_null_takes_the_icon_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Without one, Home Assistant shows the icon every counter has."""
    await async_change(hass, DOMAIN, "update", COUNTER, icon=None)

    assert "icon" not in hass.states.get(COUNTER).attributes
    assert "icon" not in (await async_stored(hass, hass_storage, DOMAIN))["goals"]


async def _goals_down_to_20_and_the_saves_refused(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    in_between: Callable[[], Awaitable[None]],
) -> tuple[list[Event], list[str]]:
    """Take the goals, at 25, down to a maximum of 20; refuse the saves.

    Home Assistant refuses the saves while storing them, after the goals were
    written; `in_between` runs just before. Returns the state changes of the
    goals, and what was stored, in order.
    """
    collection = async_get_storage_collection(hass, DOMAIN)
    await collection.async_create_item({"name": "Saves"})
    await hass.services.async_call(
        DOMAIN, "set_value", {"entity_id": COUNTER, "value": 25}, blocking=True
    )
    store = collection.async_update_item
    stores: list[str] = []

    async def _refuse_the_saves(item_id: str, updates: dict[str, Any]) -> Any:
        stores.append(item_id)
        if item_id == "saves":
            await in_between()
            raise HomeAssistantError(item_id)
        return await store(item_id, updates)

    monkeypatch.setattr(collection, "async_update_item", _refuse_the_saves)
    changes = async_capture_events(hass, EVENT_STATE_CHANGED)

    with pytest.raises(HomeAssistantError, match="saves"):
        await async_change(
            hass, DOMAIN, "update", [COUNTER, "counter.saves"], maximum=20
        )

    return [change for change in changes if change.data["entity_id"] == COUNTER], stores


def _counts(changes: list[Event]) -> list[tuple[str, int | None]]:
    """Return the count and the maximum of each state change."""
    return [
        (
            change.data["new_state"].state,
            change.data["new_state"].attributes.get("maximum"),
        )
        for change in changes
    ]


async def test_refused_while_storing_puts_the_count_back(
    hass: HomeAssistant, hass_storage: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Moved down to 20 by the new maximum: back to 25, with its limits.

    In one state change.
    """

    async def _nothing() -> None:
        """Do nothing in between."""

    changes, stores = await _goals_down_to_20_and_the_saves_refused(
        hass, monkeypatch, _nothing
    )

    assert _counts(changes) == [("20", 20), ("25", None)]
    stored = (await async_stored(hass, hass_storage, DOMAIN))["goals"]
    assert stored["maximum"] is None
    # The saves were never stored: nothing to put back there.
    assert stores == ["goals", "saves", "goals"]


async def test_a_count_changed_in_between_stays(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Counted down to 19 after the write: that count is nobody's to undo.

    The limits go back; the count stays where it was counted to.
    """
    goals = hass.data[DATA_INSTANCES][DOMAIN].get_entity(COUNTER)

    async def _count_down() -> None:
        """Count down, as `counter.decrement` does, without calling an action."""
        goals.async_decrement()

    changes, _stores = await _goals_down_to_20_and_the_saves_refused(
        hass, monkeypatch, _count_down
    )

    assert _counts(changes) == [("20", 20), ("19", 20), ("19", None)]
