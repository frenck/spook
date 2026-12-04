"""Tests for the counter.update action.

The shared base is tested in depth with the input number. These pin what is
the counter's own.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.counter import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.counter.services import update
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.helpers import entity_registry as er
    from homeassistant.core import HomeAssistant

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
