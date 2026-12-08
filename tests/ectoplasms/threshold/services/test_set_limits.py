"""Tests for the threshold.set_limits action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.threshold.services import set_limits
from tests.ui_helpers.helper_options_helpers import reloads_that_wait

from .conftest import (
    HUMIDITY,
    THRESHOLD,
    async_add_threshold,
    async_set_limits,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

HUMID = "binary_sensor.humid"


def limits(entry: MockConfigEntry) -> dict[str, float | None]:
    """Return the limits and the hysteresis of a threshold helper."""
    return {key: entry.options[key] for key in ("lower", "upper", "hysteresis")}


@dataclass(frozen=True, slots=True)
class Watched:
    """The options flows started, and the reloads of integration entries."""

    flows: AsyncMock
    reloads: AsyncMock


@pytest.fixture
def watched(hass: HomeAssistant, humid: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads, letting them through."""
    _ = humid
    with (
        patch.object(
            hass.config_entries.options,
            "async_init",
            wraps=hass.config_entries.options.async_init,
        ) as flows,
        patch.object(
            hass.config_entries,
            "async_reload",
            wraps=hass.config_entries.async_reload,
        ) as reloads,
    ):
        yield Watched(flows, reloads)


@pytest.mark.parametrize(
    ("field", "value"),
    [("lower", 40.0), ("upper", 70.0), ("hysteresis", 2.5)],
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    humid: MockConfigEntry,
    hass_admin_user: MockUser,
    field: str,
    value: float,
) -> None:
    """The rest of the settings, the source among them, stay as they were."""
    before = dict(humid.options)

    await async_set_limits(hass, hass_admin_user, entity_id=HUMID, **{field: value})

    assert dict(humid.options) == {**before, field: value}


async def test_the_helper_follows_the_new_limit(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Reloaded once, and on at once: 50 is above the new upper limit."""
    state = hass.states.get(HUMID)
    assert state is not None
    assert state.state == "on"
    assert state.attributes["position"] == "in_range"

    await async_set_limits(hass, hass_admin_user, entity_id=HUMID, upper=45)

    state = hass.states.get(HUMID)
    assert state is not None
    assert (state.state, state.attributes["position"], state.attributes["upper"]) == (
        "off",
        "above",
        45.0,
    )
    assert watched.reloads.await_count == 1


async def test_clears_a_limit(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Null clears a limit, the way emptying the field in the dialog does."""
    await async_set_limits(hass, hass_admin_user, entity_id=HUMID, lower=None)

    assert limits(humid) == {"lower": None, "upper": 60.0, "hysteresis": 0.0}
    state = hass.states.get(HUMID)
    assert state is not None
    assert state.attributes["type"] == "upper"
    assert state.state == "off"


async def test_a_helper_with_one_limit_keeps_the_other_empty(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The empty limit is not sent as a limit of nothing, which the form refuses."""
    _ = humid
    only_upper = await async_add_threshold(hass, "Damp", upper=60.0)

    await async_set_limits(
        hass, hass_admin_user, entity_id="binary_sensor.damp", hysteresis=1
    )

    assert limits(only_upper) == {"lower": None, "upper": 60.0, "hysteresis": 1.0}


async def test_clearing_both_limits_is_refused(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Home Assistant's own check, told in Spook's words, and no flow left open."""
    before = dict(humid.options)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_limits(
            hass, hass_admin_user, entity_id=HUMID, lower=None, upper=None
        )

    assert raised.value.translation_key == "threshold_needs_a_limit"
    assert raised.value.translation_placeholders == {"entity_id": HUMID}
    assert str(raised.value).startswith(
        f"{HUMID} needs a lower limit, an upper limit, or both."
    )
    assert dict(humid.options) == before
    assert not hass.config_entries.options.async_progress()


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_limits(hass, hass_admin_user, entity_id=HUMID)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {
        "fields": "lower, upper, hysteresis"
    }
    watched.flows.assert_not_called()


async def test_the_hysteresis_cannot_be_cleared(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Only the limits can be empty."""
    _ = humid
    with pytest.raises(vol.Invalid):
        await async_set_limits(hass, hass_admin_user, entity_id=HUMID, hysteresis=None)


async def test_the_same_limits_again_do_not_reload(
    hass: HomeAssistant,
    humid: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """A helper that has them already is left alone: no flow, no reload."""
    before = dict(humid.options)

    await async_set_limits(
        hass, hass_admin_user, entity_id=HUMID, lower=30, upper=60.0, hysteresis=0
    )

    assert dict(humid.options) == before
    watched.flows.assert_not_called()
    watched.reloads.assert_not_called()


async def test_clearing_what_is_empty_does_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A limit it does not have is cleared already."""
    await async_add_threshold(hass, "Damp", upper=60.0)
    watched.reloads.reset_mock()

    await async_set_limits(
        hass, hass_admin_user, entity_id="binary_sensor.damp", lower=None
    )

    watched.flows.assert_not_called()
    watched.reloads.assert_not_called()


async def test_two_entities_of_one_helper_change_it_once(
    hass: HomeAssistant,
    humid: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """Two entities of one entry are one helper, with one options flow.

    A threshold has one entity, so the second is put in the registry by
    hand. Helpers like the utility meter have several.
    """
    er.async_get(hass).async_get_or_create(
        "binary_sensor",
        THRESHOLD,
        "second",
        config_entry=humid,
        suggested_object_id="humid_second",
    )

    await async_set_limits(
        hass,
        hass_admin_user,
        entity_id=[HUMID, "binary_sensor.humid_second", HUMID],
        upper=70,
    )

    assert limits(humid) == {"lower": 30.0, "upper": 70.0, "hysteresis": 0.0}
    assert watched.flows.await_count == 1
    assert watched.reloads.await_count == 1


async def test_changes_several(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Each one through its own options flow."""
    damp = await async_add_threshold(hass, "Damp", upper=60.0)

    await async_set_limits(
        hass, hass_admin_user, entity_id=[HUMID, "binary_sensor.damp"], upper=80
    )

    assert [limits(humid), limits(damp)] == [
        {"lower": 30.0, "upper": 80.0, "hysteresis": 0.0},
        {"lower": None, "upper": 80.0, "hysteresis": 0.0},
    ]


async def test_a_helper_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its settings are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(HUMIDITY, "50")
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": THRESHOLD,
                "name": "From YAML",
                "entity_id": HUMIDITY,
                "upper": 60,
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("binary_sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("binary_sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_limits(
            hass, hass_admin_user, entity_id="binary_sensor.from_yaml", upper=70
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert raised.value.translation_placeholders == {
        "entity_id": "binary_sensor.from_yaml"
    }
    assert not hass.config_entries.options.async_progress()


async def test_a_registered_helper_without_an_entry_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A helper from YAML with a unique ID: registered, but without an entry.

    Threshold takes no unique ID in YAML, others like trend do.
    """
    er.async_get(hass).async_get_or_create(
        "binary_sensor", THRESHOLD, "from_yaml", suggested_object_id="from_yaml"
    )

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_limits(
            hass, hass_admin_user, entity_id="binary_sensor.from_yaml", upper=70
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    watched.flows.assert_not_called()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no threshold helper."""
    hass.states.async_set("binary_sensor.door", "on")
    er.async_get(hass).async_get_or_create(
        "binary_sensor", "template", "window", suggested_object_id="window"
    )

    for entity_id in ("binary_sensor.door", "binary_sensor.window"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_limits(hass, hass_admin_user, entity_id=entity_id, upper=70)

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": THRESHOLD,
        }

    watched.flows.assert_not_called()


async def test_an_entity_that_does_not_exist_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Said as not found, not as the wrong kind."""
    with pytest.raises(HomeAssistantError) as raised:
        await async_set_limits(
            hass, hass_admin_user, entity_id="binary_sensor.gone", upper=70
        )

    assert raised.value.translation_key == "entity_not_found"
    watched.flows.assert_not_called()


async def test_everything_is_checked_before_anything_changes(
    hass: HomeAssistant,
    humid: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """A wrong entity last in the list stops the helpers before it too."""
    before = dict(humid.options)
    hass.states.async_set("binary_sensor.door", "on")

    with pytest.raises(ServiceValidationError):
        await async_set_limits(
            hass, hass_admin_user, entity_id=[HUMID, "binary_sensor.door"], upper=70
        )

    assert dict(humid.options) == before
    watched.flows.assert_not_called()


async def test_a_refused_helper_is_named_and_the_ones_before_it_changed(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Without its upper limit, the one with only that one has nothing left.

    The first one is changed by then, as the documentation says.
    """
    damp = await async_add_threshold(hass, "Damp", upper=60.0)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_limits(
            hass,
            hass_admin_user,
            entity_id=[HUMID, "binary_sensor.damp"],
            upper=None,
        )

    assert raised.value.translation_key == "threshold_needs_a_limit"
    assert raised.value.translation_placeholders == {"entity_id": "binary_sensor.damp"}
    assert limits(humid) == {"lower": 30.0, "upper": None, "hysteresis": 0.0}
    assert limits(damp) == {"lower": None, "upper": 60.0, "hysteresis": 0.0}
    assert not hass.config_entries.options.async_progress()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    humid: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    before = dict(humid.options)

    with pytest.raises(Unauthorized):
        await async_set_limits(hass, hass_read_only_user, entity_id=HUMID, upper=70)

    assert dict(humid.options) == before
    watched.flows.assert_not_called()


async def test_waits_for_threshold(hass: HomeAssistant) -> None:
    """Without the threshold integration there is nothing to change."""
    service = set_limits.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(THRESHOLD, "set_limits")


async def test_the_next_step_sees_the_new_limit(
    hass: HomeAssistant, humid: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the helper is back, not while it reloads.

    Read right after the call, before anything else gets to run.
    """
    _ = humid
    with reloads_that_wait(hass):
        await hass.services.async_call(
            THRESHOLD,
            "set_limits",
            {"entity_id": HUMID, "upper": 45},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    state = hass.states.get(HUMID)
    assert state is not None
    assert (state.state, state.attributes.get("upper")) == ("off", 45.0)
