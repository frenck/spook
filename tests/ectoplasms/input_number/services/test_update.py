"""Tests for the input_number.update action.

The shared base is tested in depth here: many helpers at once, who may, and
what is left alone. The tests of the other helper domains pin what is theirs.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_capture_events
import pytest
import voluptuous as vol

from homeassistant.components.input_number import DOMAIN
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)

from custom_components.spook.ectoplasms.input_number.services import update
from custom_components.spook.ui_helpers.managing import (
    async_get_storage_collection,
    with_changes,
)
from tests.stored_helper_helpers import (
    async_change,
    async_not_an_admin,
    async_set_up,
    async_stored,
)

if TYPE_CHECKING:
    from homeassistant.helpers import entity_registry as er
    from tests.common import MockUser

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

POOL = "input_number.pool_temperature"
SPA = "input_number.spa_temperature"
# Sorts after the two from the UI: refused last, so a call that went one
# by one would already have changed them.
FROM_YAML = "input_number.written_in_yaml"
SPA_ID = "spa_temperature"


@pytest.fixture(autouse=True)
async def _numbers(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up two input numbers made in the UI, one from YAML, and the action."""
    await async_set_up(
        hass,
        hass_storage,
        DOMAIN,
        [
            {
                "id": "pool_temperature",
                "name": "Pool temperature",
                "min": 10,
                "max": 35,
                "step": 0.5,
                "mode": "slider",
                "unit_of_measurement": "°C",
                "icon": "mdi:pool-thermometer",
            },
            {
                "id": "spa_temperature",
                "name": "Spa temperature",
                "min": 20,
                "max": 40,
                "step": 0.5,
                "mode": "slider",
                "unit_of_measurement": "°C",
            },
        ],
        {"written_in_yaml": {"min": 0, "max": 10}},
        update,
    )


async def _update(hass: HomeAssistant, entity_id: str | list[str], **data: Any) -> None:
    """Perform the action, the way an automation does."""
    await async_change(hass, DOMAIN, "update", entity_id, **data)


async def test_a_change_is_stored(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """What is given changes, and is what Home Assistant starts from next time."""
    await _update(hass, POOL, unit_of_measurement="°F", mode="box")

    attributes = hass.states.get(POOL).attributes
    assert (attributes["unit_of_measurement"], attributes["mode"]) == ("°F", "box")
    assert (await async_stored(hass, hass_storage, DOMAIN))["pool_temperature"] == {
        "id": "pool_temperature",
        "name": "Pool temperature",
        "min": 10,
        "max": 35,
        "step": 0.5,
        "mode": "box",
        "unit_of_measurement": "°F",
        "icon": "mdi:pool-thermometer",
    }


async def test_a_new_name_keeps_the_entity_id(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """The name changes, the entity ID it is known by everywhere does not."""
    await _update(hass, POOL, name="Pond temperature")

    assert hass.states.get(POOL).name == "Pond temperature"
    assert entity_registry.async_get_entity_id(DOMAIN, DOMAIN, "pool_temperature") == (
        POOL
    )
    assert hass.states.get("input_number.pond_temperature") is None


async def test_many_change_each_on_their_own(hass: HomeAssistant) -> None:
    """Every helper gets the change on top of what it has itself."""
    await _update(hass, [POOL, SPA], step=1)

    assert hass.states.get(POOL).attributes["min"] == 10  # noqa: PLR2004
    assert hass.states.get(SPA).attributes["min"] == 20  # noqa: PLR2004
    assert hass.states.get(POOL).attributes["step"] == 1
    assert hass.states.get(SPA).attributes["step"] == 1


async def test_a_change_home_assistant_refuses_changes_nothing(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Checked as a whole: the pool fits a maximum of 30, the spa does not.

    The pool comes first, by its entity ID, so a call that went one by one
    would have changed it before the spa was refused.
    """
    with pytest.raises(ServiceValidationError, match=SPA):
        await _update(hass, [POOL, SPA], max=15)

    assert hass.states.get(POOL).attributes["max"] == 35  # noqa: PLR2004
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["pool_temperature"]["max"] == 35  # noqa: PLR2004
    assert stored["spa_temperature"]["max"] == 40  # noqa: PLR2004


async def test_one_from_yaml_stops_all_of_them(hass: HomeAssistant) -> None:
    """Only a helper made in the UI is stored where this can change it."""
    with pytest.raises(
        ServiceValidationError, match=r"input_number\.written_in_yaml is set up in YAML"
    ):
        await _update(hass, [POOL, SPA, FROM_YAML], unit_of_measurement="°F")

    assert hass.states.get(POOL).attributes["unit_of_measurement"] == "°C"
    assert hass.states.get(SPA).attributes["unit_of_measurement"] == "°C"
    assert "unit_of_measurement" not in hass.states.get(FROM_YAML).attributes


async def test_asking_for_nothing_is_refused(hass: HomeAssistant) -> None:
    """No field given: there is nothing to change, and it says which there are."""
    with pytest.raises(ServiceValidationError, match="Nothing to change: give"):
        await _update(hass, POOL)


@pytest.mark.parametrize("data", [{"max": "inf"}, {"min": "nan"}, {"step": "inf"}])
async def test_a_range_that_is_not_a_number_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Home Assistant would store these as nothing, and fail to load them."""
    with pytest.raises(vol.Invalid, match="finite"):
        await _update(hass, POOL, **data)


async def test_the_same_again_is_not_written(hass: HomeAssistant) -> None:
    """A helper that already is what was asked is left alone."""
    changes: list[tuple[str, str, dict[str, Any]]] = []

    async def _listen(change_type: str, item_id: str, config: dict[str, Any]) -> None:
        changes.append((change_type, item_id, config))

    async_get_storage_collection(hass, DOMAIN).async_add_listener(_listen)

    await _update(hass, POOL, max=35, unit_of_measurement="°C")

    assert not changes


@pytest.mark.usefixtures("hass_owner_user")
async def test_somebody_who_is_not_an_admin_cannot(hass: HomeAssistant) -> None:
    """Changing how a helper is set up is configuration, kept to admins."""
    context = await async_not_an_admin(hass)

    with pytest.raises(Unauthorized):
        await async_change(hass, DOMAIN, "update", POOL, context, max=30)

    assert hass.states.get(POOL).attributes["max"] == 35  # noqa: PLR2004


async def test_an_admin_can(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Somebody who may change how things are set up, may change this too."""
    await async_change(
        hass, DOMAIN, "update", POOL, Context(user_id=hass_admin_user.id), max=30
    )

    assert hass.states.get(POOL).attributes["max"] == 30  # noqa: PLR2004


async def test_null_takes_a_field_away(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A field a number can be without goes, the rest stays."""
    await _update(hass, POOL, device_class="temperature")

    await _update(hass, POOL, device_class=None, icon=None, unit_of_measurement=None)

    assert (await async_stored(hass, hass_storage, DOMAIN))["pool_temperature"] == {
        "id": "pool_temperature",
        "name": "Pool temperature",
        "min": 10,
        "max": 35,
        "step": 0.5,
        "mode": "slider",
    }


async def test_an_initial_value_is_not_taken(hass: HomeAssistant) -> None:
    """Home Assistant drops it from every stored number when it loads them."""
    with pytest.raises(vol.Invalid, match="initial"):
        await _update(hass, POOL, initial=20)


async def test_a_stored_initial_value_is_left_as_it_is(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Stored by something else, it stays until Home Assistant drops it."""
    collection = async_get_storage_collection(hass, DOMAIN)
    await collection.async_update_item(
        "pool_temperature",
        with_changes(collection.data["pool_temperature"], {"initial": 20}),
    )

    await _update(hass, POOL, name="Pond temperature")

    stored = (await async_stored(hass, hass_storage, DOMAIN))["pool_temperature"]
    assert (stored["name"], stored["initial"]) == ("Pond temperature", 20)


@pytest.mark.parametrize("field", ["name", "min", "max", "step", "mode"])
async def test_null_does_not_take_what_it_needs_away(
    hass: HomeAssistant, field: str
) -> None:
    """A field Home Assistant requires, or fills in itself, cannot be emptied."""
    with pytest.raises(vol.Invalid):
        await _update(hass, POOL, **{field: None})

    assert hass.states.get(POOL).attributes["max"] == 35  # noqa: PLR2004


async def test_a_helper_deleted_while_the_one_before_is_written_is_skipped(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Gone is gone: nothing left to change, and the pool is already changed."""
    collection = async_get_storage_collection(hass, DOMAIN)

    async def _delete_the_spa(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == "pool_temperature":
            await collection.async_delete_item("spa_temperature")

    collection.async_add_listener(_delete_the_spa)

    await _update(hass, [POOL, SPA], step=1)

    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["pool_temperature"]["step"] == 1
    assert "spa_temperature" not in stored


async def test_one_changed_in_between_and_refused_puts_the_others_back(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Checked, then refused at its turn: the pool is stored as it was again.

    While the pool is written, something else gives the spa a minimum of 32,
    above the maximum of 30 the call asks for. What the other change did
    stays: it is not this call's to undo. The pool, at 34, was moved down to
    30 by the new maximum: it goes back to 34 with its range, in one state
    change.
    """
    await hass.services.async_call(
        DOMAIN, "set_value", {"entity_id": POOL, "value": 34}, blocking=True
    )
    collection = async_get_storage_collection(hass, DOMAIN)
    changes = async_capture_events(hass, EVENT_STATE_CHANGED)

    async def _raise_the_spa(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        # Once: putting the pool back is a change to it too.
        if item_id == "pool_temperature" and collection.data[SPA_ID]["min"] != 32:  # noqa: PLR2004
            await collection.async_update_item(
                SPA_ID, with_changes(collection.data[SPA_ID], {"min": 32})
            )

    collection.async_add_listener(_raise_the_spa)

    with pytest.raises(ServiceValidationError, match=SPA):
        await _update(hass, [POOL, SPA], max=30)

    assert [
        (change.data["new_state"].state, change.data["new_state"].attributes["max"])
        for change in changes
        if change.data["entity_id"] == POOL
    ] == [("30.0", 30), ("34.0", 35)]
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["pool_temperature"]["max"] == 35  # noqa: PLR2004
    assert (stored["spa_temperature"]["min"], stored["spa_temperature"]["max"]) == (
        32,
        40,
    )


async def test_a_helper_stored_before_it_fails_is_put_back_too(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Home Assistant stores the spa, then something listening fails.

    The spa is stored changed by then, and its 38 moved down to the new
    maximum: it goes back with the pool, value and all.
    """
    await hass.services.async_call(
        DOMAIN, "set_value", {"entity_id": SPA, "value": 38}, blocking=True
    )
    collection = async_get_storage_collection(hass, DOMAIN)
    failed: list[str] = []

    async def _fail_once_on_the_spa(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == SPA_ID and not failed:
            failed.append(item_id)
            raise HomeAssistantError(item_id)

    collection.async_add_listener(_fail_once_on_the_spa)

    with pytest.raises(HomeAssistantError, match=SPA_ID):
        await _update(hass, [POOL, SPA], step=1, max=36)

    assert hass.states.get(SPA).state == "38.0"
    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["pool_temperature"]["step"] == 0.5  # noqa: PLR2004
    assert stored["spa_temperature"]["max"] == 40  # noqa: PLR2004


async def test_one_changed_again_since_is_not_put_back(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Something else changed the pool after this call did: that change stays.

    The spa is refused at its turn, as before. The pool is no longer what
    this call stored, so putting it back would undo somebody else's change.
    """
    collection = async_get_storage_collection(hass, DOMAIN)

    async def _change_both(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == "pool_temperature" and collection.data[SPA_ID]["min"] != 32:  # noqa: PLR2004
            await collection.async_update_item(
                SPA_ID, with_changes(collection.data[SPA_ID], {"min": 32})
            )
            await collection.async_update_item(
                "pool_temperature",
                with_changes(collection.data["pool_temperature"], {"mode": "box"}),
            )

    collection.async_add_listener(_change_both)

    with pytest.raises(ServiceValidationError, match=SPA):
        await _update(hass, [POOL, SPA], max=30)

    stored = (await async_stored(hass, hass_storage, DOMAIN))["pool_temperature"]
    assert (stored["max"], stored["mode"]) == (30, "box")


async def test_one_that_fails_to_go_back_does_not_stop_the_others(
    hass: HomeAssistant, hass_storage: dict[str, Any], caplog: pytest.LogCaptureFixture
) -> None:
    """Something listening fails on every change of the spa, putting it back too.

    The pool still goes back, the failure is logged, and the call fails with
    what stopped it.
    """
    collection = async_get_storage_collection(hass, DOMAIN)

    async def _fail_on_the_spa(
        _change_type: str, item_id: str, _config: dict[str, Any]
    ) -> None:
        if item_id == SPA_ID:
            raise HomeAssistantError(item_id)

    collection.async_add_listener(_fail_on_the_spa)

    with pytest.raises(HomeAssistantError, match=SPA_ID):
        await _update(hass, [POOL, SPA], step=1)

    stored = await async_stored(hass, hass_storage, DOMAIN)
    assert stored["pool_temperature"]["step"] == 0.5  # noqa: PLR2004
    assert f"Could not put {SPA} back" in caplog.text
