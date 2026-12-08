"""Tests for the trend.set_sampling action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.trend.services import set_sampling
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    TEMPERATURE,
    TREND,
    WARMING_UP,
    WARMING_UP_OPTIONS,
    async_add_trend,
    async_set_sampling,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant, State


@pytest.fixture
def watched(hass: HomeAssistant, warming_up: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the trend."""
    _ = warming_up
    with watching(hass) as watched:
        yield watched


async def async_feed(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, *temperatures: float
) -> None:
    """Set the temperature to each of these, a minute apart."""
    for temperature in temperatures:
        freezer.tick(timedelta(minutes=1))
        hass.states.async_set(TEMPERATURE, str(temperature))
        await hass.async_block_till_done()


def trend(hass: HomeAssistant) -> State:
    """Return the state of the trend."""
    state = hass.states.get(WARMING_UP)
    assert state is not None
    return state


def attributes(hass: HomeAssistant, *names: str) -> dict[str, Any]:
    """Return these attributes of the trend."""
    return {name: trend(hass).attributes[name] for name in names}


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("min_gradient", 0.01),
        ("sample_duration", 600),
        ("max_samples", 20),
        ("min_samples", 3),
    ],
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    warming_up: MockConfigEntry,
    hass_admin_user: MockUser,
    field: str,
    value: float,
) -> None:
    """The other settings, the source among them, stay as they were."""
    await async_set_sampling(
        hass, hass_admin_user, entity_id=WARMING_UP, **{field: value}
    )

    assert dict(warming_up.options) == {**WARMING_UP_OPTIONS, field: value}


@pytest.mark.usefixtures("warming_up")
async def test_the_trend_shows_its_new_settings(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its attributes, once it is back."""
    await async_set_sampling(
        hass,
        hass_admin_user,
        entity_id=WARMING_UP,
        min_gradient=-0.005,
        sample_duration=600,
    )

    assert attributes(hass, "min_gradient", "sample_duration") == {
        "min_gradient": -0.005,
        "sample_duration": 600,
    }


@pytest.mark.usefixtures("warming_up")
@pytest.mark.parametrize(
    ("min_gradient", "expected"), [(0.01, "on"), (0.02, "off")], ids=["less", "more"]
)
async def test_the_trend_follows_the_new_gradient(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_admin_user: MockUser,
    min_gradient: float,
    expected: str,
) -> None:
    """A degree a minute is a gradient of 1/60, about 0.017 a second."""
    await async_set_sampling(
        hass, hass_admin_user, entity_id=WARMING_UP, min_gradient=min_gradient
    )

    await async_feed(hass, freezer, 21, 22, 23)

    assert trend(hass).state == expected


@pytest.mark.usefixtures("warming_up")
async def test_the_trend_keeps_no_more_than_the_new_maximum(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """The oldest goes when a new one comes in."""
    await async_set_sampling(hass, hass_admin_user, entity_id=WARMING_UP, max_samples=3)

    await async_feed(hass, freezer, 21, 22, 23, 24, 25)

    assert attributes(hass, "sample_count") == {"sample_count": 3}


@pytest.mark.usefixtures("warming_up")
async def test_the_trend_waits_for_the_new_minimum(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """Three samples are not enough for a trend that needs four."""
    await async_set_sampling(hass, hass_admin_user, entity_id=WARMING_UP, min_samples=4)

    await async_feed(hass, freezer, 21, 22, 23)
    assert trend(hass).state == "unknown"

    await async_feed(hass, freezer, 24)
    assert trend(hass).state == "on"


@pytest.mark.usefixtures("warming_up")
async def test_a_sample_counts_for_the_new_duration(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """Samples a minute apart, for two and a half minutes: three count."""
    await async_set_sampling(
        hass, hass_admin_user, entity_id=WARMING_UP, sample_duration=150
    )

    await async_feed(hass, freezer, 21, 22, 23, 24, 25)

    assert attributes(hass, "sample_count") == {"sample_count": 3}


@pytest.mark.usefixtures("warming_up")
async def test_the_reload_forgets_the_samples_not_the_state(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: MockUser
) -> None:
    """What the documentation says a change does to a trend.

    Back on, as it was, without a sample. It decides again once it has as
    many new samples as it needs.
    """
    await async_feed(hass, freezer, 21, 22, 23)
    assert (trend(hass).state, trend(hass).attributes["sample_count"]) == ("on", 3)

    await async_set_sampling(
        hass, hass_admin_user, entity_id=WARMING_UP, min_gradient=0.1
    )
    assert (trend(hass).state, trend(hass).attributes["sample_count"]) == ("on", 0)

    await async_feed(hass, freezer, 24)
    assert (trend(hass).state, trend(hass).attributes["sample_count"]) == ("on", 1)

    await async_feed(hass, freezer, 25)
    assert (trend(hass).state, trend(hass).attributes["sample_count"]) == ("off", 2)


@pytest.mark.parametrize(
    "data",
    [{"min_samples": 5, "max_samples": 3}, {"min_samples": 12}, {"max_samples": 1.9}],
    ids=["both given", "above the stored maximum", "below two"],
)
async def test_needing_more_samples_than_it_keeps_is_refused(
    hass: HomeAssistant,
    warming_up: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """The dialog takes it, and the trend would never decide again.

    Below two is refused as the dialog does, the rest with Spook's words.
    """
    with pytest.raises((ServiceValidationError, vol.Invalid)) as raised:
        await async_set_sampling(hass, hass_admin_user, entity_id=WARMING_UP, **data)

    if isinstance(raised.value, ServiceValidationError):
        assert raised.value.translation_key == "trend_min_samples_above_max"
        assert raised.value.translation_placeholders == {
            "entity_id": WARMING_UP,
            "min_samples": str(data["min_samples"]),
            "max_samples": str(data.get("max_samples", 10)),
        }
    assert dict(warming_up.options) == WARMING_UP_OPTIONS
    watched.flows.assert_not_called()


async def test_every_trend_is_checked_before_the_first_changes(
    hass: HomeAssistant,
    warming_up: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """Five samples suit the first trend, not the second that keeps three."""
    small = await async_add_trend(
        hass, {**WARMING_UP_OPTIONS, "name": "Small", "max_samples": 3.0}
    )
    watched.reset()

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass,
            hass_admin_user,
            entity_id=[WARMING_UP, "binary_sensor.small"],
            min_samples=5,
        )

    assert raised.value.translation_placeholders == {
        "entity_id": "binary_sensor.small",
        "min_samples": "5",
        "max_samples": "3",
    }
    assert dict(warming_up.options) == WARMING_UP_OPTIONS
    assert dict(small.options) == {
        **WARMING_UP_OPTIONS,
        "name": "Small",
        "max_samples": 3.0,
    }
    watched.assert_untouched()


async def test_each_trend_is_checked_again_right_before_it_changes(
    hass: HomeAssistant,
    warming_up: MockConfigEntry,
    hass_admin_user: MockUser,
) -> None:
    """Another call lowers the second trend's maximum while the first reloads.

    Five samples suited it when the call came in, not by its turn.
    """
    second = await async_add_trend(hass, {**WARMING_UP_OPTIONS, "name": "Second"})
    entries = hass.config_entries
    set_up = entries.async_setup

    async def _async_set_up_while_another_call_changes(
        entry_id: str, **kwargs: Any
    ) -> bool:
        if entry_id == warming_up.entry_id:
            entries.async_update_entry(
                second, options={**second.options, "max_samples": 4.0}
            )
        return await set_up(entry_id, **kwargs)

    with (
        patch.object(entries, "async_setup", _async_set_up_while_another_call_changes),
        pytest.raises(ServiceValidationError) as raised,
    ):
        await async_set_sampling(
            hass,
            hass_admin_user,
            entity_id=[WARMING_UP, "binary_sensor.second"],
            min_samples=5,
        )

    assert raised.value.translation_placeholders == {
        "entity_id": "binary_sensor.second",
        "min_samples": "5",
        "max_samples": "4",
    }
    assert dict(warming_up.options) == {**WARMING_UP_OPTIONS, "min_samples": 5}
    assert dict(second.options) == {
        **WARMING_UP_OPTIONS,
        "name": "Second",
        "max_samples": 4.0,
    }


async def test_needing_as_many_as_it_keeps_is_fine(
    hass: HomeAssistant, warming_up: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The trend decides once it is full."""
    await async_set_sampling(
        hass, hass_admin_user, entity_id=WARMING_UP, min_samples=10
    )

    assert dict(warming_up.options) == {**WARMING_UP_OPTIONS, "min_samples": 10}


@pytest.mark.parametrize(
    "data",
    [{"min_samples": 1}, {"sample_duration": -1}, {"min_gradient": "steep"}],
    ids=["one sample", "negative duration", "not a number"],
)
async def test_what_the_dialog_does_not_take_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """A line needs two points, and a duration cannot be negative."""
    with pytest.raises(vol.Invalid):
        await async_set_sampling(hass, hass_admin_user, entity_id=WARMING_UP, **data)

    watched.flows.assert_not_called()


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(hass, hass_admin_user, entity_id=WARMING_UP)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {
        "fields": "min_gradient, sample_duration, max_samples, min_samples"
    }
    watched.flows.assert_not_called()


async def test_the_same_settings_again_do_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A trend that has them already is left alone: no flow, no reload."""
    await async_set_sampling(
        hass,
        hass_admin_user,
        entity_id=WARMING_UP,
        min_gradient=0,
        sample_duration=0,
        max_samples=10,
        min_samples=2,
    )

    watched.assert_untouched()


async def test_a_trend_never_saved_in_the_dialog_gets_its_defaults(
    hass: HomeAssistant, warming_up: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """A trend just made has only its source: the dialog saves the rest.

    The defaults of the dialog, which are what the trend used already.
    """
    _ = warming_up
    fresh = await async_add_trend(
        hass, {"name": "Fresh", "entity_id": TEMPERATURE, "invert": False}
    )

    await async_set_sampling(
        hass, hass_admin_user, entity_id="binary_sensor.fresh", min_gradient=0.01
    )

    assert dict(fresh.options) == {
        "name": "Fresh",
        "entity_id": TEMPERATURE,
        "invert": False,
        "max_samples": 2,
        "min_samples": 2,
        "min_gradient": 0.01,
        "sample_duration": 0,
    }


async def test_a_trend_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(TEMPERATURE, "20")
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": TREND,
                "sensors": {"from_yaml": {"entity_id": TEMPERATURE}},
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("binary_sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("binary_sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_sampling(
            hass, hass_admin_user, entity_id="binary_sensor.from_yaml", max_samples=5
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no trend helper."""
    hass.states.async_set("binary_sensor.door", "on")
    er.async_get(hass).async_get_or_create(
        "binary_sensor", "template", "window", suggested_object_id="window"
    )

    for entity_id in ("binary_sensor.door", "binary_sensor.window"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_sampling(
                hass, hass_admin_user, entity_id=entity_id, max_samples=5
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": TREND,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    warming_up: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_sampling(
            hass, hass_read_only_user, entity_id=WARMING_UP, max_samples=5
        )

    assert dict(warming_up.options) == WARMING_UP_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_trend(hass: HomeAssistant) -> None:
    """Without the trend integration there is nothing to change."""
    service = set_sampling.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(TREND, "set_sampling")


async def test_the_next_step_sees_the_trend_back(
    hass: HomeAssistant, warming_up: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the trend is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, with the new settings.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            TREND,
            "set_sampling",
            {"entity_id": WARMING_UP, "min_gradient": 0.5},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert warming_up.state is ConfigEntryState.LOADED
    assert attributes(hass, "min_gradient") == {"min_gradient": 0.5}
