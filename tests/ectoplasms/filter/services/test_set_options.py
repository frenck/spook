"""Tests for the filter.set_options action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.filter.services import set_options
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    CELSIUS,
    FILTER,
    FILTERS,
    TEMPERATURE,
    async_add_filter,
    async_set_options,
    async_set_up,
    entity_of,
    entry_of,
    options_of,
    untouched,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

OUTLIER = entity_of("outlier")
RANGE = entity_of("range")
WINDOW_IN_SAMPLES = ["lowpass", "outlier", "throttle"]
WINDOW_IN_TIME = ["time_simple_moving_average", "time_throttle"]


@pytest.fixture
def watched(
    hass: HomeAssistant, filters: dict[str, MockConfigEntry]
) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the filters."""
    _ = filters
    with watching(hass) as watched:
        yield watched


async def async_set_temperature(hass: HomeAssistant, temperature: float) -> None:
    """Set the temperature to this."""
    hass.states.async_set(TEMPERATURE, str(temperature), CELSIUS)
    await hass.async_block_till_done()


async def async_feed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, *temperatures: float
) -> None:
    """Set the temperature to each of these, a minute apart, recorded."""
    for temperature in temperatures:
        freezer.tick(timedelta(minutes=1))
        hass.states.async_set(TEMPERATURE, str(temperature), CELSIUS)
        await hass.async_block_till_done()
    await async_wait_recording_done(hass)


def filtered(hass: HomeAssistant, entity_id: str) -> str:
    """Return the state of a filter."""
    state = hass.states.get(entity_id)
    assert state is not None
    return state.state


@pytest.mark.parametrize(
    ("kind", "data", "stored"),
    [
        ("lowpass", {"window_size": 4}, {"window_size": 4}),
        ("lowpass", {"time_constant": 5}, {"time_constant": 5}),
        ("outlier", {"window_size": 3}, {"window_size": 3}),
        ("outlier", {"radius": 4.5}, {"radius": 4.5}),
        ("range", {"lower_bound": 10}, {"lower_bound": 10.0}),
        ("range", {"upper_bound": 30}, {"upper_bound": 30.0}),
        ("throttle", {"window_size": 2}, {"window_size": 2}),
        (
            "time_simple_moving_average",
            {"window_size": "00:10:00"},
            {"window_size": {"hours": 0, "minutes": 10, "seconds": 0}},
        ),
        (
            "time_throttle",
            {"window_size": {"seconds": 90}},
            {"window_size": {"hours": 0, "minutes": 1, "seconds": 30}},
        ),
        *((kind, {"precision": 1}, {"precision": 1}) for kind in FILTERS),
    ],
    ids=[
        "lowpass window_size",
        "lowpass time_constant",
        "outlier window_size",
        "outlier radius",
        "range lower_bound",
        "range upper_bound",
        "throttle window_size",
        "time_simple_moving_average window_size",
        "time_throttle window_size",
        *(f"{kind} precision" for kind in FILTERS),
    ],
)
@pytest.mark.usefixtures("filters")
async def test_each_setting_changes_only_itself(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    kind: str,
    data: dict[str, Any],
    stored: dict[str, Any],
) -> None:
    """Stored as the dialog does. The rest stays, the kind of filter too."""
    await async_set_options(hass, hass_admin_user, entity_id=entity_of(kind), **data)

    assert dict(entry_of(hass, kind).options) == options_of(kind, **stored)
    assert all(
        dict(entry_of(hass, other).options) == options_of(other)
        for other in FILTERS
        if other != kind
    )


@pytest.mark.parametrize("kind", WINDOW_IN_SAMPLES)
@pytest.mark.parametrize(
    "window_size", ["00:05:00", {"minutes": 5}], ids=["text", "minutes"]
)
async def test_a_window_in_time_is_refused_where_it_counts_samples(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    kind: str,
    window_size: Any,
) -> None:
    """Told in Spook's words, naming the filter and its kind."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass, hass_admin_user, entity_id=entity_of(kind), window_size=window_size
        )

    assert raised.value.translation_key == "filter_window_is_samples"
    assert raised.value.translation_placeholders == {
        "entity_id": entity_of(kind),
        "filter": kind,
    }
    assert str(raised.value) == (
        f"{entity_of(kind)} is a {kind} filter: its window size is a number of "
        "samples, not a duration"
    )
    assert untouched(hass)
    watched.flows.assert_not_called()


@pytest.mark.parametrize("kind", WINDOW_IN_TIME)
@pytest.mark.parametrize("window_size", [5, 2.0], ids=["whole", "float"])
async def test_a_number_of_samples_is_refused_where_the_window_is_time(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    kind: str,
    window_size: float,
) -> None:
    """A number is a number of samples, even where seconds would fit."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass, hass_admin_user, entity_id=entity_of(kind), window_size=window_size
        )

    assert raised.value.translation_key == "filter_window_is_a_duration"
    assert raised.value.translation_placeholders == {
        "entity_id": entity_of(kind),
        "filter": kind,
    }
    assert str(raised.value) == (
        f"{entity_of(kind)} is a {kind} filter: its window size is a duration, "
        'like "00:05:00", not a number of samples'
    )
    assert untouched(hass)
    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    ("kind", "data", "settings"),
    [
        ("lowpass", {"radius": 3}, "radius"),
        ("outlier", {"time_constant": 3}, "time_constant"),
        ("range", {"window_size": 3}, "window_size"),
        ("throttle", {"lower_bound": None}, "lower_bound"),
        (
            "time_simple_moving_average",
            {"upper_bound": 10, "radius": 1},
            "radius, upper_bound",
        ),
        ("time_throttle", {"time_constant": 2, "precision": 1}, "time_constant"),
    ],
    ids=["lowpass", "outlier", "range", "throttle cleared", "two", "with one it has"],
)
@pytest.mark.usefixtures("filters")
async def test_a_setting_the_filter_does_not_have_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    kind: str,
    data: dict[str, Any],
    settings: str,
) -> None:
    """Named in the error, with the kind of filter. Nothing changes."""
    with watching(hass) as watched, pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass, hass_admin_user, entity_id=entity_of(kind), **data
        )

    assert raised.value.translation_key == "filter_setting_not_there"
    assert raised.value.translation_placeholders == {
        "entity_id": entity_of(kind),
        "filter": kind,
        "settings": settings,
    }
    assert str(raised.value) == (
        f"{entity_of(kind)} is a {kind} filter, which has no {settings}. "
        "Nothing changed"
    )
    assert untouched(hass)
    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    ("kinds", "data"),
    [
        (("range", "lowpass"), {"upper_bound": 30}),
        (("lowpass", "time_throttle"), {"window_size": 4}),
    ],
    ids=["a setting it does not have", "a window of the other shape"],
)
async def test_a_refused_filter_second_in_line_stops_the_first(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    kinds: tuple[str, str],
    data: dict[str, Any],
) -> None:
    """Every filter is checked before the first one changes."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass, hass_admin_user, entity_id=[entity_of(kind) for kind in kinds], **data
        )

    assert raised.value.translation_placeholders["entity_id"] == entity_of(kinds[1])
    assert untouched(hass)
    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    ("bound", "kept"), [("lower_bound", "upper_bound"), ("upper_bound", "lower_bound")]
)
async def test_clears_a_bound(
    hass: HomeAssistant,
    filters: dict[str, MockConfigEntry],
    hass_admin_user: MockUser,
    bound: str,
    kept: str,
) -> None:
    """Null clears it, the way emptying the field in the dialog does."""
    await async_set_options(hass, hass_admin_user, entity_id=RANGE, **{bound: None})

    assert bound not in filters["range"].options
    assert dict(filters["range"].options) == {
        key: value for key, value in options_of("range").items() if key != bound
    }
    assert filters["range"].options[kept] == FILTERS["range"][kept]


@pytest.mark.usefixtures("filters")
@pytest.mark.parametrize(
    ("data", "temperature", "expected"),
    [
        ({"upper_bound": 30}, 35, "30.0"),
        ({"lower_bound": 10}, 7, "10.0"),
        ({"lower_bound": None}, 2, "2.0"),
    ],
    ids=["upper bound", "lower bound", "no lower bound"],
)
async def test_the_filter_follows_its_new_settings(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    temperature: float,
    expected: str,
) -> None:
    """A range filter of 5 to 40 °C, with new bounds, or without one."""
    await async_set_options(hass, hass_admin_user, entity_id=RANGE, **data)

    await async_set_temperature(hass, temperature)

    assert filtered(hass, RANGE) == expected


@pytest.mark.parametrize(
    ("data", "bounds"),
    [
        ({"lower_bound": 30, "upper_bound": 10}, ("30", "10")),
        ({"lower_bound": 45}, ("45", "40")),
        ({"upper_bound": 2.5}, ("5", "2.5")),
    ],
    ids=[
        "both given",
        "lower against the stored upper",
        "upper below the stored lower",
    ],
)
async def test_a_lower_bound_above_the_upper_bound_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    bounds: tuple[str, str],
) -> None:
    """The dialog takes it, and the filter then only gives one bound or the other.

    A range filter of 5 to 40 °C. Told in Spook's words, before any flow.
    """
    lower, upper = bounds

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(hass, hass_admin_user, entity_id=RANGE, **data)

    assert raised.value.translation_key == "filter_lower_bound_above_upper"
    assert raised.value.translation_placeholders == {
        "entity_id": RANGE,
        "lower_bound": lower,
        "upper_bound": upper,
    }
    assert str(raised.value) == (
        f"{RANGE} would have a lower bound of {lower}, above its upper bound of "
        f"{upper}. It would only ever give one bound or the other. Keep the lower "
        "bound at or below the upper bound"
    )
    assert untouched(hass)
    watched.flows.assert_not_called()


async def test_a_second_range_filter_with_its_bounds_crossed_stops_the_first(
    hass: HomeAssistant,
    filters: dict[str, MockConfigEntry],
    hass_admin_user: MockUser,
) -> None:
    """A lower bound of 20 fits the first, from 5 to 40 °C, not the second.

    The second goes up to 15 °C only. Neither changes.
    """
    narrow = await async_add_filter(
        hass, options_of("range", name="Kitchen temperature narrow", upper_bound=15.0)
    )

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass,
            hass_admin_user,
            entity_id=[RANGE, "sensor.kitchen_temperature_narrow"],
            lower_bound=20,
        )

    assert raised.value.translation_placeholders == {
        "entity_id": "sensor.kitchen_temperature_narrow",
        "lower_bound": "20",
        "upper_bound": "15",
    }
    assert dict(filters["range"].options) == options_of("range")
    assert dict(narrow.options) == options_of(
        "range", name="Kitchen temperature narrow", upper_bound=15.0
    )


@pytest.mark.usefixtures("filters")
async def test_equal_bounds_are_taken(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Everything comes out as that one value, which is what was asked."""
    await async_set_options(
        hass, hass_admin_user, entity_id=RANGE, lower_bound=20, upper_bound=20
    )

    await async_set_temperature(hass, 25)

    assert dict(entry_of(hass, "range").options) == options_of(
        "range", lower_bound=20.0, upper_bound=20.0
    )
    assert filtered(hass, RANGE) == "20.0"


@pytest.mark.parametrize(
    ("entity", "data"),
    [
        ("range", {"lower_bound": -5}),
        ("range", {"upper_bound": -0.5}),
        ("outlier", {"radius": -1}),
        ("lowpass", {"precision": -1}),
        ("lowpass", {"time_constant": 0}),
        ("lowpass", {"window_size": 0}),
        ("time_throttle", {"window_size": "00:00:00"}),
        ("time_simple_moving_average", {"window_size": "-00:05:00"}),
        ("time_simple_moving_average", {"window_size": "a while"}),
        ("range", {"precision": None}),
        ("outlier", {"radius": None}),
    ],
    ids=[
        "negative lower bound",
        "negative upper bound",
        "negative radius",
        "negative precision",
        "no time constant",
        "no samples",
        "no time",
        "negative time",
        "not a duration",
        "precision cleared",
        "radius cleared",
    ],
)
async def test_what_the_filter_cannot_take_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    entity: str,
    data: dict[str, Any],
) -> None:
    """What the dialog refuses, and what would leave nothing to filter with.

    A bound below 0 is refused by the dialog, though YAML takes one. A time
    constant or a window of nothing the dialog takes, and the filter then
    divides by zero, or has no window at all.
    """
    with pytest.raises(vol.Invalid):
        await async_set_options(
            hass, hass_admin_user, entity_id=entity_of(entity), **data
        )

    assert untouched(hass)
    watched.flows.assert_not_called()


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(hass, hass_admin_user, entity_id=OUTLIER)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {
        "fields": (
            "window_size, radius, time_constant, lower_bound, upper_bound, precision"
        )
    }
    watched.flows.assert_not_called()


async def test_the_same_settings_again_do_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A filter that has them already is left alone: no flow, no reload."""
    await async_set_options(
        hass, hass_admin_user, entity_id=OUTLIER, window_size=5, radius=2, precision=2
    )

    watched.assert_untouched()


async def test_settings_another_filter_has_are_refused(
    hass: HomeAssistant, filters: dict[str, MockConfigEntry], hass_admin_user: MockUser
) -> None:
    """Home Assistant ends the flow: the same filter twice.

    Two outlier filters by the same name on the same temperature, one with
    a radius of 3. Giving the other a radius of 3 too makes them the same.
    Told in Spook's words, naming the filter, which stays as it was.
    """
    await async_add_filter(hass, options_of("outlier", radius=3.0))
    assert hass.states.get(f"{OUTLIER}_2") is not None

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(hass, hass_admin_user, entity_id=OUTLIER, radius=3)

    assert raised.value.translation_key == "helper_options_same_as_another"
    assert raised.value.translation_placeholders == {"entity_id": OUTLIER}
    assert dict(filters["outlier"].options) == options_of("outlier")
    assert filters["outlier"].state is ConfigEntryState.LOADED
    assert not hass.config_entries.options.async_progress()


@pytest.mark.usefixtures("filters")
async def test_the_reload_reads_the_window_back_from_the_recorder(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """What the documentation says a change does to a filter.

    An outlier filter checks a value only once its window is full. Right
    after the reload, its window of five is full again, with the last five
    temperatures from the recorder: 30 °C is three from their median of
    21 °C, over the new radius of 2.5, and replaced by that median.
    """
    await async_feed(hass, freezer, 20, 21, 22, 21, 20)

    await async_set_options(hass, hass_admin_user, entity_id=OUTLIER, radius=2.5)
    assert filtered(hass, OUTLIER) == "20.0"

    await async_feed(hass, freezer, 30)
    assert filtered(hass, OUTLIER) == "21.0"


async def test_the_documented_oven(
    hass: HomeAssistant,
    filters: dict[str, MockConfigEntry],
    freezer: FrozenDateTimeFactory,
) -> None:
    """The example of the documentation, as an automation.

    A wider radius while the oven is on, back to 2 half an hour after.
    """
    hass.states.async_set("switch.oven", "off")
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "alias": "Kitchen temperature filter wider while the oven is on",
                "triggers": [
                    {
                        "trigger": "state",
                        "entity_id": "switch.oven",
                        "from": "off",
                        "to": "on",
                    },
                    {
                        "trigger": "state",
                        "entity_id": "switch.oven",
                        "from": "on",
                        "to": "off",
                        "for": "00:30:00",
                    },
                ],
                "actions": [
                    {
                        "action": "filter.set_options",
                        "data": {
                            "entity_id": OUTLIER,
                            "radius": (
                                "{{ 6 if trigger.to_state.state == 'on' else 2 }}"
                            ),
                        },
                    }
                ],
            }
        },
    )

    hass.states.async_set("switch.oven", "on")
    await hass.async_block_till_done()
    assert dict(filters["outlier"].options) == options_of("outlier", radius=6.0)

    hass.states.async_set("switch.oven", "off")
    await hass.async_block_till_done()
    freezer.tick(timedelta(minutes=31))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert dict(filters["outlier"].options) == options_of("outlier")


async def test_a_filter_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(TEMPERATURE, "20", CELSIUS)
    assert await async_setup_component(
        hass,
        "sensor",
        {
            "sensor": {
                "platform": FILTER,
                "name": "From YAML",
                "entity_id": TEMPERATURE,
                "filters": [{"filter": "outlier", "window_size": 5, "radius": 2}],
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_options(
            hass, hass_admin_user, entity_id="sensor.from_yaml", radius=3
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no filter sensor."""
    er.async_get(hass).async_get_or_create(
        "sensor", "template", "cellar", suggested_object_id="cellar"
    )

    for entity_id in (TEMPERATURE, "sensor.cellar"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_options(
                hass, hass_admin_user, entity_id=entity_id, radius=3
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": FILTER,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, watched: Watched, hass_read_only_user: MockUser
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_options(hass, hass_read_only_user, entity_id=OUTLIER, radius=3)

    assert untouched(hass)
    watched.flows.assert_not_called()


async def test_waits_for_filter(hass: HomeAssistant) -> None:
    """Without the filter integration there is nothing to change."""
    service = set_options.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(FILTER, "set_options")


async def test_the_next_step_sees_the_filter_back(
    hass: HomeAssistant, filters: dict[str, MockConfigEntry], hass_admin_user: MockUser
) -> None:
    """The action returns once the filter is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, with the temperature clamped to the new upper bound.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            FILTER,
            "set_options",
            {"entity_id": RANGE, "upper_bound": 15},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert filters["range"].state is ConfigEntryState.LOADED
    assert filtered(hass, RANGE) == "15.0"
