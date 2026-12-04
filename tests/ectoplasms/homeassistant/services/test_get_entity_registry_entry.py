"""Tests for the homeassistant.get_entity_registry_entry action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from homeassistant.const import EntityCategory
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import entity_registry as er, label_registry as lr
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.homeassistant.services import (
    get_entity_registry_entry,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

pytestmark = pytest.mark.usefixtures("spook_translations")

# Exactly the types JSON has, no subclasses: an enum that is also a string,
# or a read-only mapping that is also a dict, does not count.
_JSON_TYPES = (dict, list, str, int, float, bool, type(None))


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and this one next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert get_entity_registry_entry.SpookService(hass).async_register()


async def async_get(
    hass: HomeAssistant, entity_id: str, user: MockUser | None = None
) -> ServiceResponse:
    """Call the action, as this user when given."""
    response = await hass.services.async_call(
        "homeassistant",
        "get_entity_registry_entry",
        {"entity_id": entity_id},
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    return response


def assert_plain_json(value: Any, path: str = "response") -> None:
    """Assert this is made of JSON types only, all the way down."""
    kind = type(value)
    assert kind in _JSON_TYPES, f"{path} is a {kind.__name__}"

    if kind is dict:
        for key, item in value.items():
            assert isinstance(key, str), f"{path} has a key that is a {type(key)}"
            assert_plain_json(item, f"{path}.{key}")
    elif kind is list:
        for index, item in enumerate(value):
            assert_plain_json(item, f"{path}[{index}]")


@pytest.fixture(name="battery")
def fixture_battery(
    entity_registry: er.EntityRegistry, label_registry: lr.LabelRegistry
) -> er.RegistryEntry:
    """Return an entity with something in every field that is not plain JSON.

    Its labels are a set, its options read-only mappings, its category and
    who disabled it enums, and its capabilities hold a set and a tuple.
    Disabled, so it has no state.
    """
    entity_registry.async_get_or_create(
        "sensor",
        "zha",
        "0x1234-battery",
        suggested_object_id="attic_smoke_battery",
        original_name="Battery",
        original_device_class="battery",
        entity_category=EntityCategory.DIAGNOSTIC,
        capabilities={"state_class": "measurement", "modes": {"a"}, "range": (1, 2)},
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    label_registry.async_create("Night")
    label_registry.async_create("Attic")
    entity_registry.async_update_entity(
        "sensor.attic_smoke_battery",
        labels={"night", "attic"},
        aliases=["Smoke alarm battery"],
        icon="mdi:battery-alert",
    )
    return entity_registry.async_update_entity_options(
        "sensor.attic_smoke_battery", "sensor", {"display_precision": 0}
    )


async def test_a_disabled_entity_is_found(
    hass: HomeAssistant, battery: er.RegistryEntry
) -> None:
    """A disabled entity has no state, and its settings are still there."""
    assert hass.states.get(battery.entity_id) is None

    response = await async_get(hass, battery.entity_id)

    assert response["entity_id"] == "sensor.attic_smoke_battery"
    assert response["disabled_by"] == "user"
    assert response["unique_id"] == "0x1234-battery"
    assert response["platform"] == "zha"


async def test_what_home_assistant_gives_for_the_entry(
    hass: HomeAssistant, battery: er.RegistryEntry
) -> None:
    """The fields of Home Assistant's own lookup, times as ISO text."""
    response = await async_get(hass, battery.entity_id)

    assert set(response) == set(battery.extended_dict)
    assert response["created_at"] == battery.created_at.isoformat()
    assert response["modified_at"] == battery.modified_at.isoformat()
    assert response["entity_category"] == "diagnostic"
    assert response["original_device_class"] == "battery"
    assert response["icon"] == "mdi:battery-alert"
    assert sorted(response["labels"]) == ["attic", "night"]
    assert response["aliases"] == ["Smoke alarm battery"]
    assert response["options"]["sensor"] == {"display_precision": 0}
    assert response["capabilities"] == {
        "state_class": "measurement",
        "modes": ["a"],
        "range": [1, 2],
    }


async def test_the_response_is_plain_json(
    hass: HomeAssistant, battery: er.RegistryEntry
) -> None:
    """Plain lists and mappings, enums as their values, all the way down."""
    response = await async_get(hass, battery.entity_id)

    assert_plain_json(response)
    assert json.loads(json.dumps(response)) == response


async def test_an_entity_with_only_a_state_is_refused(hass: HomeAssistant) -> None:
    """One without a unique ID has no registry entry, and says why."""
    hass.states.async_set("sensor.yaml_temperature", "21")

    with pytest.raises(ServiceValidationError, match="has no registry entry"):
        await async_get(hass, "sensor.yaml_temperature")


async def test_an_unknown_entity_is_refused(hass: HomeAssistant) -> None:
    """A typo gets the error every other entity action gives."""
    with pytest.raises(HomeAssistantError, match=r"Entity sensor\.typo not found"):
        await async_get(hass, "sensor.typo")


async def test_allowed_for_a_non_admin(
    hass: HomeAssistant,
    battery: er.RegistryEntry,
    hass_admin_user: MockUser,
    hass_read_only_user: MockUser,
) -> None:
    """Home Assistant's own lookup is open to every user, and so is this."""
    for user in (hass_admin_user, hass_read_only_user):
        response = await async_get(hass, battery.entity_id, user)
        assert response["entity_id"] == battery.entity_id
