"""Tests for the generic_hygrostat.set_tolerances action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_mock_service

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.generic_hygrostat.services import (
    set_tolerances,
)
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    BEDROOM_OPTIONS,
    GENERIC_HYGROSTAT,
    HUMIDIFIER,
    HUMIDITY,
    async_set_tolerances,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

BEDROOM = "humidifier.bedroom"


@pytest.fixture
def watched(hass: HomeAssistant, bedroom: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the bedroom."""
    _ = bedroom
    with watching(hass) as watched:
        yield watched


@pytest.mark.parametrize(
    ("field", "value"), [("dry_tolerance", 1.5), ("wet_tolerance", 5.0)]
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    bedroom: MockConfigEntry,
    hass_admin_user: MockUser,
    field: str,
    value: float,
) -> None:
    """The other tolerance, the sensor and the switch stay as they were."""
    await async_set_tolerances(
        hass, hass_admin_user, entity_id=BEDROOM, **{field: value}
    )

    assert dict(bedroom.options) == {**BEDROOM_OPTIONS, field: value}


@dataclass(frozen=True, slots=True)
class Side:
    """A tolerance, and two percent past it the way the humidifier switches."""

    #: The tolerance to change.
    field: str
    #: How the humidifier switch is, before the humidity moves.
    switch: str
    #: The humidity two percent off the target of 50.
    humidity: str
    #: What the hygrostat asks of the switch, past the tolerance.
    service: str


DRY = Side("dry_tolerance", "off", "48", "turn_on")
WET = Side("wet_tolerance", "on", "52", "turn_off")


@pytest.mark.usefixtures("bedroom")
@pytest.mark.parametrize("side", [DRY, WET], ids=["dry", "wet"])
@pytest.mark.parametrize(
    ("tolerance", "switches"), [(1, True), (2.5, False)], ids=["within", "outside"]
)
async def test_the_hygrostat_follows_the_new_tolerance(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    side: Side,
    tolerance: float,
    *,
    switches: bool,
) -> None:
    """Two percent off the target of 50 switches with 1, not with 2.5.

    With the old tolerance of 3 it would not either. The reload itself
    switches at the target, written down here: Home Assistant starts a
    hygrostat without its tolerances. What counts is the next humidity it
    reads.
    """
    switched = async_mock_service(hass, "homeassistant", side.service)
    hass.states.async_set(HUMIDIFIER, side.switch)
    for action, data in (("turn_on", {}), ("set_humidity", {"humidity": 50})):
        await hass.services.async_call(
            "humidifier", action, {"entity_id": BEDROOM, **data}, blocking=True
        )
    switched.clear()

    await async_set_tolerances(
        hass, hass_admin_user, entity_id=BEDROOM, **{side.field: tolerance}
    )
    assert [call.data["entity_id"] for call in switched] == [HUMIDIFIER]
    switched.clear()

    hass.states.async_set(HUMIDITY, side.humidity)
    await hass.async_block_till_done()

    assert [call.data["entity_id"] for call in switched] == (
        [HUMIDIFIER] if switches else []
    )


async def test_both_at_once(
    hass: HomeAssistant, bedroom: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """In one options flow."""
    await async_set_tolerances(
        hass, hass_admin_user, entity_id=BEDROOM, dry_tolerance=2, wet_tolerance=4
    )

    assert dict(bedroom.options) == {
        **BEDROOM_OPTIONS,
        "dry_tolerance": 2.0,
        "wet_tolerance": 4.0,
    }


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_tolerances(hass, hass_admin_user, entity_id=BEDROOM)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {
        "fields": "dry_tolerance, wet_tolerance"
    }
    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    "data",
    [{"dry_tolerance": None}, {"wet_tolerance": None}, {"wet_tolerance": 101}],
    ids=["dry cleared", "wet cleared", "over 100"],
)
async def test_a_tolerance_the_dialog_does_not_take_is_refused(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """A tolerance is a percentage, and the dialog needs both."""
    with pytest.raises(vol.Invalid):
        await async_set_tolerances(hass, hass_admin_user, entity_id=BEDROOM, **data)

    watched.flows.assert_not_called()


async def test_the_same_tolerances_again_do_not_reload(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """A hygrostat that has them already is left alone: no flow, no reload."""
    await async_set_tolerances(
        hass, hass_admin_user, entity_id=BEDROOM, dry_tolerance=3, wet_tolerance=3.0
    )

    watched.assert_untouched()


async def test_a_hygrostat_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its tolerances are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(HUMIDITY, "50")
    hass.states.async_set(HUMIDIFIER, "off")
    assert await async_setup_component(
        hass,
        GENERIC_HYGROSTAT,
        {
            GENERIC_HYGROSTAT: {
                "name": "From YAML",
                "humidifier": HUMIDIFIER,
                "target_sensor": HUMIDITY,
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("humidifier.from_yaml") is not None
    assert er.async_get(hass).async_get("humidifier.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_tolerances(
            hass, hass_admin_user, entity_id="humidifier.from_yaml", dry_tolerance=1
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no generic hygrostat."""
    hass.states.async_set("humidifier.attic", "on")
    er.async_get(hass).async_get_or_create(
        "humidifier", "template", "cellar", suggested_object_id="cellar"
    )

    for entity_id in ("humidifier.attic", "humidifier.cellar"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_tolerances(
                hass, hass_admin_user, entity_id=entity_id, dry_tolerance=1
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": GENERIC_HYGROSTAT,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    bedroom: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_tolerances(
            hass, hass_read_only_user, entity_id=BEDROOM, dry_tolerance=1
        )

    assert dict(bedroom.options) == BEDROOM_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_generic_hygrostat(hass: HomeAssistant) -> None:
    """Without the generic hygrostat integration there is nothing to change."""
    service = set_tolerances.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(GENERIC_HYGROSTAT, "set_tolerances")


async def test_the_next_step_sees_the_hygrostat_back(
    hass: HomeAssistant, bedroom: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the hygrostat is back, not while it reloads.

    Read right after the call, before anything else gets to run: set up
    again, and there.
    """
    with reloads_that_wait(hass):
        await hass.services.async_call(
            GENERIC_HYGROSTAT,
            "set_tolerances",
            {"entity_id": BEDROOM, "wet_tolerance": 1},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    state = hass.states.get(BEDROOM)
    assert bedroom.state is ConfigEntryState.LOADED
    assert state is not None
    assert state.state == "off"
