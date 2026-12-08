"""Tests for the statistics.set_sampling action."""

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

from custom_components.spook.ectoplasms.statistics.services import set_sampling
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    AVERAGE,
    AVERAGE_OPTIONS,
    HUMIDITY,
    STATISTICS,
    async_add_statistics,
    async_set_sampling,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant, State

TEN_MINUTES = {"hours": 0, "minutes": 10, "seconds": 0}


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    The recorder fixtures insist on going first, and the shared fixture that
    enables custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


@pytest.fixture
def watched(hass: HomeAssistant, average: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the average."""
    _ = average
    with watching(hass) as watched:
        yield watched


async def async_feed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, *humidities: float
) -> None:
    """Set the humidity to each of these, a minute apart."""
    for humidity in humidities:
        freezer.tick(timedelta(minutes=1))
        hass.states.async_set(HUMIDITY, str(humidity), {"unit_of_measurement": "%"})
        await hass.async_block_till_done()


def mean(hass: HomeAssistant) -> State:
    """Return the state of the average."""
    state = hass.states.get(AVERAGE)
    assert state is not None
    return state


@pytest.mark.parametrize(
    ("data", "stored"),
    [
        ({"sampling_size": 50}, {"sampling_size": 50}),
        ({"max_age": "00:10:00"}, {"max_age": TEN_MINUTES}),
        ({"keep_last_sample": True}, {"keep_last_sample": True}),
        ({"percentile": 90}, {"percentile": 90}),
    ],
    ids=["sampling_size", "max_age", "keep_last_sample", "percentile"],
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    average: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    stored: dict[str, Any],
) -> None:
    """The other settings, the source among them, stay as they were."""
    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, **data)

    assert dict(average.options) == {**AVERAGE_OPTIONS, **stored}


@pytest.mark.parametrize(
    "max_age",
    [{"minutes": 90}, "01:30:00", 5400, {"hours": 1, "minutes": 30, "seconds": 0}],
    ids=["minutes", "text", "seconds", "as stored"],
)
async def test_the_maximum_age_is_stored_as_the_dialog_does(
    hass: HomeAssistant,
    average: MockConfigEntry,
    hass_admin_user: MockUser,
    max_age: Any,
) -> None:
    """Hours, minutes and seconds, however the duration is written."""
    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, max_age=max_age)

    assert average.options["max_age"] == {"hours": 1, "minutes": 30, "seconds": 0}


@pytest.mark.usefixtures("average")
async def test_the_average_follows_the_new_sampling_size(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """The average of the last three, and full with three of three."""
    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, sampling_size=3)

    await async_feed(hass, freezer, 10, 20, 30, 40, 50)

    assert (mean(hass).state, mean(hass).attributes["buffer_usage_ratio"]) == (
        "40.0",
        1,
    )


@pytest.mark.usefixtures("average")
async def test_the_average_follows_the_new_maximum_age(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """Samples a minute apart, kept for two and a half minutes: the last three."""
    await async_set_sampling(
        hass, hass_admin_user, entity_id=AVERAGE, max_age={"seconds": 150}
    )

    await async_feed(hass, freezer, 10, 20, 30, 40)

    assert mean(hass).state == "30.0"


@pytest.mark.usefixtures("average")
@pytest.mark.parametrize(
    ("keep_last_sample", "expected"), [(True, "40.0"), (False, "unknown")]
)
async def test_the_average_follows_keeping_the_last_sample(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    *,
    keep_last_sample: bool,
    expected: str,
) -> None:
    """Long after the last sample, kept or gone."""
    await async_set_sampling(
        hass,
        hass_admin_user,
        entity_id=AVERAGE,
        max_age="00:02:00",
        keep_last_sample=keep_last_sample,
    )
    await async_feed(hass, freezer, 30, 40)

    freezer.tick(timedelta(minutes=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert mean(hass).state == expected


async def test_clears_the_sampling_size(
    hass: HomeAssistant,
    average: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Null clears it, the way emptying the field in the dialog does.

    Only the age counts: no buffer to be full.
    """
    await async_set_sampling(
        hass, hass_admin_user, entity_id=AVERAGE, sampling_size=None
    )
    await async_feed(hass, freezer, 60)

    assert "sampling_size" not in average.options
    assert {
        key: value for key, value in average.options.items() if key != "max_age"
    } == {
        key: value
        for key, value in AVERAGE_OPTIONS.items()
        if key not in ("max_age", "sampling_size")
    }
    assert "buffer_usage_ratio" not in mean(hass).attributes
    assert "age_coverage_ratio" in mean(hass).attributes


async def test_clears_the_maximum_age(
    hass: HomeAssistant,
    average: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
) -> None:
    """Only the number of samples counts: no age to cover."""
    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, max_age=None)
    await async_feed(hass, freezer, 60)

    assert dict(average.options) == {
        key: value for key, value in AVERAGE_OPTIONS.items() if key != "max_age"
    }
    assert "age_coverage_ratio" not in mean(hass).attributes
    assert "buffer_usage_ratio" in mean(hass).attributes


@pytest.mark.parametrize(
    ("data", "options"),
    [
        ({"sampling_size": None, "max_age": None}, {}),
        ({"sampling_size": None}, {"max_age": None}),
        ({"max_age": None}, {"sampling_size": None}),
    ],
    ids=["both at once", "the size of one without an age", "the age of one without"],
)
async def test_clearing_both_is_refused(
    hass: HomeAssistant,
    average: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    options: dict[str, Any],
) -> None:
    """Home Assistant's own check, told in Spook's words, and no flow left open."""
    _ = average
    helper = await async_add_statistics(
        hass,
        {
            key: value
            for key, value in {
                **AVERAGE_OPTIONS,
                "name": "Bathroom humidity other",
                **options,
            }.items()
            if value is not None
        },
    )
    before = dict(helper.options)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass,
            hass_admin_user,
            entity_id="sensor.bathroom_humidity_other",
            **data,
        )

    assert raised.value.translation_key == "statistics_needs_size_or_age"
    assert raised.value.translation_placeholders == {
        "entity_id": "sensor.bathroom_humidity_other"
    }
    assert str(raised.value).startswith(
        "sensor.bathroom_humidity_other needs a sampling size, a maximum age,"
    )
    assert dict(helper.options) == before
    assert not hass.config_entries.options.async_progress()


@pytest.mark.parametrize(
    ("data", "options"),
    [
        ({"keep_last_sample": True}, {"max_age": None}),
        ({"max_age": None}, {"keep_last_sample": True}),
    ],
    ids=["keeping it without an age", "clearing the age it is kept past"],
)
async def test_keeping_the_last_sample_without_an_age_is_refused(
    hass: HomeAssistant,
    average: MockConfigEntry,
    hass_admin_user: MockUser,
    data: dict[str, Any],
    options: dict[str, Any],
) -> None:
    """Kept past the maximum age, so there has to be one."""
    _ = average
    helper = await async_add_statistics(
        hass,
        {
            key: value
            for key, value in {
                **AVERAGE_OPTIONS,
                "name": "Bathroom humidity other",
                **options,
            }.items()
            if value is not None
        },
    )
    before = dict(helper.options)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass,
            hass_admin_user,
            entity_id="sensor.bathroom_humidity_other",
            **data,
        )

    assert raised.value.translation_key == "statistics_keep_last_sample_needs_age"
    assert raised.value.translation_placeholders == {
        "entity_id": "sensor.bathroom_humidity_other"
    }
    assert dict(helper.options) == before
    assert not hass.config_entries.options.async_progress()


async def test_settings_another_helper_has_are_refused(
    hass: HomeAssistant, average: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Home Assistant ends the flow: the same helper twice.

    Two helpers by the same name on the same humidity, one with an age of
    ten minutes. Giving the other ten minutes too makes them the same.
    Told in Spook's words, naming the helper, which stays as it was.
    """
    await async_add_statistics(hass, {**AVERAGE_OPTIONS, "max_age": TEN_MINUTES})
    twin = "sensor.bathroom_humidity_average_2"
    assert hass.states.get(twin) is not None

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass, hass_admin_user, entity_id=AVERAGE, max_age="00:10:00"
        )

    assert raised.value.translation_key == "helper_options_same_as_another"
    assert raised.value.translation_placeholders == {"entity_id": AVERAGE}
    assert str(raised.value) == (
        f"Home Assistant did not take the new settings of {AVERAGE}: another "
        "helper has these settings already"
    )
    assert dict(average.options) == AVERAGE_OPTIONS
    assert average.state is ConfigEntryState.LOADED
    assert not hass.config_entries.options.async_progress()


@pytest.mark.parametrize(
    "data",
    [
        {"max_age": 0},
        {"max_age": "-00:05:00"},
        {"sampling_size": 0},
        {"percentile": 100},
        {"percentile": 0},
        {"keep_last_sample": None},
        {"percentile": None},
    ],
    ids=[
        "no age",
        "negative age",
        "no samples",
        "percentile 100",
        "percentile 0",
        "keep last sample cleared",
        "percentile cleared",
    ],
)
async def test_what_the_helper_cannot_take_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """A maximum age of nothing keeps every sample: clearing it says so."""
    with pytest.raises(vol.Invalid):
        await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, **data)

    watched.flows.assert_not_called()


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {
        "fields": "sampling_size, max_age, keep_last_sample, percentile"
    }
    watched.flows.assert_not_called()


async def test_the_same_settings_again_do_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A helper that has them already is left alone: no flow, no reload."""
    await async_set_sampling(
        hass,
        hass_admin_user,
        entity_id=AVERAGE,
        sampling_size=20,
        max_age="00:30:00",
        keep_last_sample=False,
        percentile=50,
    )

    watched.assert_untouched()


@pytest.mark.usefixtures("average")
async def test_the_reload_starts_with_an_empty_buffer_without_a_recorder(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """What the documentation says a change does, without history to read.

    Unavailable until the humidity changes, then the average of what came
    after the reload only.
    """
    await async_feed(hass, freezer, 40, 60)
    assert mean(hass).state == "50.0"

    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, sampling_size=5)
    assert mean(hass).state == "unavailable"

    await async_feed(hass, freezer, 70)
    assert mean(hass).state == "70.0"


@pytest.mark.usefixtures("recorder_mock")
async def test_the_reload_reads_the_samples_back_from_the_recorder(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """What the documentation says a change does, with the recorder.

    The buffer fills again from the history, by the new settings: the last
    two humidities. Without the recorder, it would be unavailable.
    """
    await async_set_up(hass)
    for humidity in (10, 20, 30, 40):
        hass.states.async_set(HUMIDITY, str(humidity), {"unit_of_measurement": "%"})
        await hass.async_block_till_done()
    await async_wait_recording_done(hass)

    await async_set_sampling(hass, hass_admin_user, entity_id=AVERAGE, sampling_size=2)

    assert mean(hass).state == "35.0"


async def test_a_helper_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(HUMIDITY, "50")
    assert await async_setup_component(
        hass,
        "sensor",
        {
            "sensor": {
                "platform": STATISTICS,
                "name": "From YAML",
                "entity_id": HUMIDITY,
                "state_characteristic": "mean",
                "sampling_size": 20,
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass, hass_admin_user, entity_id="sensor.from_yaml", sampling_size=5
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no statistics helper."""
    hass.states.async_set("sensor.outside", "12")
    er.async_get(hass).async_get_or_create(
        "sensor", "template", "cellar", suggested_object_id="cellar"
    )

    for entity_id in ("sensor.outside", "sensor.cellar"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_sampling(
                hass, hass_admin_user, entity_id=entity_id, sampling_size=5
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": STATISTICS,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    average: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_sampling(
            hass, hass_read_only_user, entity_id=AVERAGE, sampling_size=5
        )

    assert dict(average.options) == AVERAGE_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_statistics(hass: HomeAssistant) -> None:
    """Without the statistics integration there is nothing to change."""
    service = set_sampling.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(STATISTICS, "set_sampling")


async def test_the_next_step_sees_the_helper_back(
    hass: HomeAssistant, average: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the helper is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, without a buffer to be full.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            STATISTICS,
            "set_sampling",
            {"entity_id": AVERAGE, "sampling_size": None},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert average.state is ConfigEntryState.LOADED
    assert "buffer_usage_ratio" not in mean(hass).attributes
