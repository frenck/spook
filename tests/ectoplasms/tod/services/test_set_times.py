"""Tests for the tod.set_times action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.tod.services import set_times
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import TOD, async_set_times, async_set_up, local, time_of

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

QUIET = "binary_sensor.quiet_hours"


@pytest.fixture
def watched(hass: HomeAssistant, quiet_hours: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the quiet hours."""
    _ = quiet_hours
    with watching(hass) as watched:
        yield watched


def on_and_off(hass: HomeAssistant) -> tuple[str, str, str, str]:
    """Return the state of the quiet hours, and when they start, end and update."""
    state = hass.states.get(QUIET)
    assert state is not None
    return (
        state.state,
        state.attributes["after"],
        state.attributes["before"],
        state.attributes["next_update"],
    )


@pytest.mark.parametrize(
    ("field", "value"), [("after", "21:30:00"), ("before", "06:45:00")]
)
async def test_each_field_changes_only_itself(
    hass: HomeAssistant,
    quiet_hours: MockConfigEntry,
    hass_admin_user: MockUser,
    field: str,
    value: str,
) -> None:
    """The other time, and the name, stay as they were."""
    other = "before" if field == "after" else "after"
    kept = time_of(quiet_hours, other)

    await async_set_times(hass, hass_admin_user, entity_id=QUIET, **{field: value})

    assert time_of(quiet_hours, field) == value
    assert time_of(quiet_hours, other) == kept
    assert quiet_hours.options["name"] == "Quiet hours"


async def test_the_helper_follows_the_new_times(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Reloaded once, and off at once: 23:00 is before the new start."""
    assert on_and_off(hass) == (
        "on",
        local(22).isoformat(),
        local(7, day=4).isoformat(),
        local(7, day=4).isoformat(),
    )

    await async_set_times(hass, hass_admin_user, entity_id=QUIET, after="23:30")

    assert on_and_off(hass) == (
        "off",
        local(23, 30).isoformat(),
        local(7, day=4).isoformat(),
        local(23, 30).isoformat(),
    )
    assert watched.reloads.await_count == 1


async def test_an_off_time_earlier_than_the_on_time_spans_midnight(
    hass: HomeAssistant, quiet_hours: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Not refused: Home Assistant takes the off time on the next day."""
    await async_set_times(
        hass, hass_admin_user, entity_id=QUIET, after="20:00", before="06:00"
    )

    assert time_of(quiet_hours, "after") == "20:00:00"
    assert time_of(quiet_hours, "before") == "06:00:00"
    assert on_and_off(hass) == (
        "on",
        local(20).isoformat(),
        local(6, day=4).isoformat(),
        local(6, day=4).isoformat(),
    )


async def test_the_same_time_for_both_is_never_on(
    hass: HomeAssistant, quiet_hours: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Not a whole day: Home Assistant takes it as no time at all."""
    _ = quiet_hours
    await async_set_times(
        hass, hass_admin_user, entity_id=QUIET, after="22:00", before="22:00"
    )

    state, after, before, _ = on_and_off(hass)
    assert (state, after) == ("off", before)


async def test_a_time_is_stored_the_way_the_dialog_stores_it(
    hass: HomeAssistant, quiet_hours: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """With seconds, so the next call with the same time sees it unchanged."""
    await async_set_times(hass, hass_admin_user, entity_id=QUIET, before="7:30")

    assert time_of(quiet_hours, "before") == "07:30:00"


async def test_something_to_change_is_needed(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Only the entities is a call that changes nothing, more likely a mistake."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set_times(hass, hass_admin_user, entity_id=QUIET)

    assert raised.value.translation_key == "helper_options_nothing_to_change"
    assert raised.value.translation_placeholders == {"fields": "after, before"}
    watched.flows.assert_not_called()


@pytest.mark.parametrize("field", ["after", "before"])
async def test_a_time_cannot_be_cleared(
    hass: HomeAssistant,
    quiet_hours: MockConfigEntry,
    hass_admin_user: MockUser,
    field: str,
) -> None:
    """A Times of the Day helper always has both."""
    _ = quiet_hours
    with pytest.raises(vol.Invalid):
        await async_set_times(hass, hass_admin_user, entity_id=QUIET, **{field: None})


async def test_not_a_time_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Refused before any flow starts."""
    with pytest.raises(vol.Invalid):
        await async_set_times(hass, hass_admin_user, entity_id=QUIET, after="late")

    watched.flows.assert_not_called()


async def test_the_same_times_again_do_not_reload(
    hass: HomeAssistant,
    quiet_hours: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """Without seconds it is the same time, so no flow and no reload."""
    before = dict(quiet_hours.options)

    await async_set_times(
        hass, hass_admin_user, entity_id=QUIET, after="22:00", before="07:00:00"
    )

    assert dict(quiet_hours.options) == before
    watched.assert_untouched()


# A helper from YAML keeps its timer for the next change after Home
# Assistant stops; nothing unloads it.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_a_helper_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its times are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    assert await async_setup_component(
        hass,
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": TOD,
                "name": "From YAML",
                "after": "22:00",
                "before": "07:00",
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("binary_sensor.from_yaml") is not None
    assert er.async_get(hass).async_get("binary_sensor.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_times(
            hass, hass_admin_user, entity_id="binary_sensor.from_yaml", after="23:00"
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no Times of the Day helper."""
    hass.states.async_set("binary_sensor.door", "on")
    er.async_get(hass).async_get_or_create(
        "binary_sensor", "template", "night", suggested_object_id="night"
    )

    for entity_id in ("binary_sensor.door", "binary_sensor.night"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_times(
                hass, hass_admin_user, entity_id=entity_id, after="23:00"
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": TOD,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    quiet_hours: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    before = dict(quiet_hours.options)

    with pytest.raises(Unauthorized):
        await async_set_times(hass, hass_read_only_user, entity_id=QUIET, after="23:00")

    assert dict(quiet_hours.options) == before
    watched.flows.assert_not_called()


async def test_waits_for_times_of_the_day(hass: HomeAssistant) -> None:
    """Without the Times of the Day integration there is nothing to change."""
    service = set_times.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(TOD, "set_times")


async def test_the_next_step_sees_the_new_times(
    hass: HomeAssistant, quiet_hours: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The action returns once the helper is back, not while it reloads.

    Read right after the call, before anything else gets to run.
    """
    _ = quiet_hours
    with reloads_that_wait(hass):
        await hass.services.async_call(
            TOD,
            "set_times",
            {"entity_id": QUIET, "after": "23:30"},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )

    assert on_and_off(hass)[:2] == ("off", local(23, 30).isoformat())


@pytest.mark.skipif(
    set_times.CONF_TIME is None, reason="Home Assistant 2027.1 brought the sun"
)
async def test_a_helper_on_at_sunset_gets_the_time(
    hass: HomeAssistant, quiet_hours: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """A helper that turns on at sunset turns on at the time it is given.

    Its dialog picks a time instead of the sun first. Without that, the time
    would be left out as a field the dialog does not show.
    """
    _ = quiet_hours
    entry = MockConfigEntry(
        domain=TOD,
        title="Evening",
        version=2,
        options={
            "name": "Evening",
            "after": {"event": "sunset"},
            "before": {"time": "23:59:00"},
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    await async_set_times(
        hass, hass_admin_user, entity_id="binary_sensor.evening", after="19:00"
    )

    assert entry.options["after"] == {"time": "19:00:00"}
    assert entry.options["before"] == {"time": "23:59:00"}
