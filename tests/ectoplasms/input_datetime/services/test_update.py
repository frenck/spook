"""Tests for the input_datetime.update action.

The shared base is tested in depth with the input number. These pin what is
the input datetime's own: the check of the initial value, which its
collection skips.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.input_datetime import DOMAIN
from homeassistant.exceptions import ServiceValidationError

from custom_components.spook.ectoplasms.input_datetime.services import update
from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.stored_helper_helpers import async_change, async_set_up, async_stored

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

ALARM = "input_datetime.alarm"
BIN_DAY = "input_datetime.bin_day"
STORED = {
    "id": "alarm",
    "name": "Alarm",
    "has_date": False,
    "has_time": True,
    "initial": "07:00:00",
}


@pytest.fixture(autouse=True)
async def _alarms(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up an alarm time made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [dict(STORED)],
        {"from_yaml": {"name": "From YAML", "has_date": True}},
        update,
    )


async def test_a_change_is_stored_and_the_rest_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """An earlier alarm is stored; the name and that it is a time stay."""
    await async_change(hass, DOMAIN, "update", ALARM, initial="06:30:00")

    assert (await async_stored(hass, hass_storage, DOMAIN))["alarm"] == {
        **STORED,
        "initial": "06:30:00",
    }


@pytest.mark.parametrize(
    ("data", "message"),
    [
        ({"has_time": False}, "at least a date or a time"),
        ({"initial": "half past seven"}, "half past seven"),
        # The initial time it has is checked against the new settings too.
        ({"has_date": True}, "'07:00:00' can't be parsed as a datetime"),
    ],
)
async def test_a_change_home_assistant_refuses_changes_nothing(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    data: dict[str, Any],
    message: str,
) -> None:
    """Neither a date nor a time, or an initial value that does not parse.

    The collection stores an initial value that does not parse without a
    word, and then the helper fails to load: Spook checks it first.
    """
    with pytest.raises(ServiceValidationError, match=message):
        await async_change(hass, DOMAIN, "update", ALARM, **data)

    assert (await async_stored(hass, hass_storage, DOMAIN))["alarm"] == STORED


async def test_one_from_yaml_is_refused(hass: HomeAssistant) -> None:
    """Only a helper made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"input_datetime\.from_yaml is set up in YAML"
    ):
        await async_change(
            hass, DOMAIN, "update", "input_datetime.from_yaml", has_time=True
        )


async def test_null_takes_the_initial_value_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Without one, a restart picks up where it was, so a date can be added."""
    await async_change(hass, DOMAIN, "update", ALARM, initial=None, has_date=True)

    stored = (await async_stored(hass, hass_storage, DOMAIN))["alarm"]
    assert stored == {
        "id": "alarm",
        "name": "Alarm",
        "has_date": True,
        "has_time": True,
    }


async def test_the_bin_day_example_on_the_website(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A date that starts at a set day gets a time: the example works as written.

    The UI stores `2026-12-08`, which reads as a date and a time too. Home
    Assistant also takes `2026-12-8` as a date, but not as a date and a
    time: only `has_time` is refused for it. With `initial: null` in the
    same call, whatever it starts at goes, and it works for any of them.
    """
    await async_get_storage_collection(hass, DOMAIN).async_create_item(
        {
            "name": "Bin day",
            "has_date": True,
            "has_time": False,
            "initial": "2026-12-8",
        }
    )
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError, match=BIN_DAY):
        await async_change(hass, DOMAIN, "update", BIN_DAY, has_time=True)

    await async_change(hass, DOMAIN, "update", BIN_DAY, has_time=True, initial=None)

    assert (await async_stored(hass, hass_storage, DOMAIN))["bin_day"] == {
        "id": "bin_day",
        "name": "Bin day",
        "has_date": True,
        "has_time": True,
    }
    assert hass.states.get(BIN_DAY).state == "2026-12-08 00:00:00"
