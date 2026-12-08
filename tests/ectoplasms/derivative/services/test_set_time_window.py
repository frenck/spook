"""Tests for the derivative.set_time_window action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.derivative.services import set_time_window
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    DERIVATIVE,
    POWER,
    POWER_CHANGE,
    POWER_CHANGE_OPTIONS,
    WATT,
    async_add_derivative,
    async_set_time_window,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

NO_WINDOW = {"hours": 0, "minutes": 0, "seconds": 0}


@pytest.fixture
def watched(hass: HomeAssistant, power_change: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the derivative."""
    _ = power_change
    with watching(hass) as watched:
        yield watched


async def async_feed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, *powers: float
) -> None:
    """Set the power to each of these, a minute apart."""
    for power in powers:
        freezer.tick(timedelta(minutes=1))
        hass.states.async_set(POWER, str(power), WATT)
        await hass.async_block_till_done()


def change(hass: HomeAssistant) -> str:
    """Return the state of the derivative."""
    state = hass.states.get(POWER_CHANGE)
    assert state is not None
    return state.state


@pytest.mark.parametrize(
    ("time_window", "stored"),
    [
        ("00:05:00", {"hours": 0, "minutes": 5, "seconds": 0}),
        ({"minutes": 90}, {"hours": 1, "minutes": 30, "seconds": 0}),
        (45, {"hours": 0, "minutes": 0, "seconds": 45}),
        (0, NO_WINDOW),
    ],
    ids=["text", "minutes", "seconds", "none"],
)
async def test_changes_only_the_time_window(
    hass: HomeAssistant,
    power_change: MockConfigEntry,
    hass_admin_user: MockUser,
    time_window: Any,
    stored: dict[str, float],
) -> None:
    """Stored as the dialog does. The source and the units stay as they were."""
    await async_set_time_window(
        hass, hass_admin_user, entity_id=POWER_CHANGE, time_window=time_window
    )

    assert dict(power_change.options) == {
        **POWER_CHANGE_OPTIONS,
        "time_window": stored,
    }


@pytest.mark.usefixtures("power_change")
@pytest.mark.parametrize(
    ("time_window", "expected"),
    [(NO_WINDOW, -60), ({"minutes": 10}, 0)],
    ids=["none", "ten minutes"],
)
async def test_the_derivative_follows_the_new_time_window(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    time_window: dict[str, float],
    expected: float,
) -> None:
    """Up 60 W in a minute, then down again.

    Without a window, the last minute is all there is: down 60 W a minute.
    Over ten minutes, the two cancel out.
    """
    await async_set_time_window(
        hass, hass_admin_user, entity_id=POWER_CHANGE, time_window=time_window
    )

    await async_feed(hass, freezer, 160, 100)

    assert float(change(hass)) == expected


@pytest.mark.usefixtures("power_change")
async def test_the_reload_keeps_the_value_and_forgets_the_window(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """What the documentation says a change does to a derivative.

    Up 60 W a minute, for two minutes, over ten: 12. Back with that value,
    and with nothing in its window. The next minute up 60 W counts alone,
    over twenty minutes: 3. With the two minutes before it, it would have
    been 9.
    """
    await async_feed(hass, freezer, 160, 220)
    assert change(hass) == "12.00"

    await async_set_time_window(
        hass, hass_admin_user, entity_id=POWER_CHANGE, time_window="00:20:00"
    )
    assert change(hass) == "12.00"

    await async_feed(hass, freezer, 280)
    assert change(hass) == "3.00"


@pytest.mark.parametrize(
    ("state", "attributes"),
    [("unavailable", WATT), ("42", {})],
    ids=["unavailable", "without a unit"],
)
async def test_a_source_without_a_reading_keeps_its_place(
    hass: HomeAssistant,
    power_change: MockConfigEntry,
    hass_admin_user: MockUser,
    state: str,
    attributes: dict[str, str],
) -> None:
    """The dialog offers the sources with the unit of the current one.

    Unavailable, the source still has its unit. Without a unit, it is
    among the sources without one. Either way, it stays the source.
    """
    hass.states.async_set("sensor.counter_like", "3")
    hass.states.async_set(POWER, state, attributes)
    await hass.async_block_till_done()

    await async_set_time_window(
        hass, hass_admin_user, entity_id=POWER_CHANGE, time_window="00:05:00"
    )

    assert dict(power_change.options) == {
        **POWER_CHANGE_OPTIONS,
        "time_window": {"hours": 0, "minutes": 5, "seconds": 0},
    }


async def test_a_source_that_is_not_there_is_refused(
    hass: HomeAssistant,
    power_change: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """Without a state, the dialog does not offer the source it has.

    It would refuse to keep it. Said in Spook's words, before any flow.
    """
    hass.states.async_set("sensor.counter_like", "3")
    hass.states.async_remove(POWER)
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_time_window(
            hass, hass_admin_user, entity_id=POWER_CHANGE, time_window="00:05:00"
        )

    assert raised.value.translation_key == "derivative_source_missing"
    assert raised.value.translation_placeholders == {
        "entity_id": POWER_CHANGE,
        "source": POWER,
    }
    assert dict(power_change.options) == POWER_CHANGE_OPTIONS
    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    "data",
    [{}, {"time_window": None}, {"time_window": "-00:05:00"}, {"time_window": "soon"}],
    ids=["left out", "cleared", "negative", "not a duration"],
)
async def test_a_time_window_is_needed(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """The only thing to change, and the dialog asks for one."""
    with pytest.raises(vol.Invalid):
        await async_set_time_window(
            hass, hass_admin_user, entity_id=POWER_CHANGE, **data
        )

    watched.flows.assert_not_called()


async def test_the_same_time_window_again_does_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A derivative that has it already is left alone: no flow, no reload."""
    await async_set_time_window(
        hass, hass_admin_user, entity_id=POWER_CHANGE, time_window={"minutes": 10}
    )

    watched.assert_untouched()


async def test_a_derivative_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(POWER, "100", WATT)
    assert await async_setup_component(
        hass,
        "sensor",
        {"sensor": {"platform": DERIVATIVE, "name": "From YAML", "source": POWER}},
    )
    await hass.async_block_till_done()
    assert hass.states.get("sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_time_window(
            hass, hass_admin_user, entity_id="sensor.from_yaml", time_window=60
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no derivative sensor."""
    er.async_get(hass).async_get_or_create(
        "sensor", "template", "cellar", suggested_object_id="cellar"
    )

    for entity_id in (POWER, "sensor.cellar"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_time_window(
                hass, hass_admin_user, entity_id=entity_id, time_window=60
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": DERIVATIVE,
        }

    watched.flows.assert_not_called()


async def test_changes_several(
    hass: HomeAssistant, power_change: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Each one through its own options flow, with its own source."""
    hass.states.async_set("sensor.solar_power", "800", WATT)
    solar = await async_add_derivative(
        hass,
        {
            **POWER_CHANGE_OPTIONS,
            "name": "Solar change",
            "source": "sensor.solar_power",
        },
    )

    await async_set_time_window(
        hass,
        hass_admin_user,
        entity_id=[POWER_CHANGE, "sensor.solar_change"],
        time_window=30,
    )

    thirty_seconds = {"hours": 0, "minutes": 0, "seconds": 30}
    assert power_change.options["time_window"] == thirty_seconds
    assert dict(solar.options) == {
        **POWER_CHANGE_OPTIONS,
        "name": "Solar change",
        "source": "sensor.solar_power",
        "time_window": thirty_seconds,
    }


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    power_change: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_time_window(
            hass, hass_read_only_user, entity_id=POWER_CHANGE, time_window=60
        )

    assert dict(power_change.options) == POWER_CHANGE_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_derivative(hass: HomeAssistant) -> None:
    """Without the derivative integration there is nothing to change."""
    service = set_time_window.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(DERIVATIVE, "set_time_window")


async def test_the_next_step_sees_the_derivative_back(
    hass: HomeAssistant, power_change: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the derivative is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, with the value it had.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            DERIVATIVE,
            "set_time_window",
            {"entity_id": POWER_CHANGE, "time_window": "00:01:00"},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert power_change.state is ConfigEntryState.LOADED
    assert change(hass) == "0.00"
