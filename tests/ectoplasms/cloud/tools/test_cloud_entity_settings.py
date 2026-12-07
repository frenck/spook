"""Tests for the spook__cloud_entity_settings tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock

from homeassistant.components.homeassistant.exposed_entities import (
    async_expose_entity,
    async_set_assistant_option,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entityfilter import FILTER_SCHEMA

import pytest
from tests.ectoplasms.cloud.tools.cloud_stand_in import (
    BACK_DOOR,
    FRONT_DOOR,
    KITCHEN,
    PIN,
    make_cloud,
    set_up_cloud,
)

if TYPE_CHECKING:
    from types import SimpleNamespace
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.cloud.tools.conftest import CallTool

_NAME = "spook__cloud_entity_settings"
GOOGLE = "cloud.google_assistant"
ALEXA = "cloud.alexa"


def _expose(hass: HomeAssistant, *entity_ids: str, assistant: str = GOOGLE) -> None:
    """Expose entities to an assistant, as the exposure settings do."""
    for entity_id in entity_ids:
        async_expose_entity(hass, assistant, entity_id, should_expose=True)


def _skip_pin(hass: HomeAssistant, entity_id: str) -> None:
    """Have Google skip the PIN for an entity, as the cloud's dialog does."""
    async_set_assistant_option(hass, GOOGLE, entity_id, "disable_2fa", True)  # noqa: FBT003


async def test_signed_out_reads_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a signed out cloud is refused, as the cloud's own commands are."""
    set_up_cloud(hass, make_cloud(logged_in=False))

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "not signed in" in result.data["error"]


@pytest.mark.usefixtures("cloud", "doors")
async def test_secure_devices(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the locks Google reaches come with what it asks, no PIN first."""
    _expose(hass, FRONT_DOOR, BACK_DOOR, KITCHEN)
    _skip_pin(hass, BACK_DOOR)
    # Hidden from Google, but it would open without the PIN once exposed.
    hass.states.async_set("lock.shed", "locked", {"friendly_name": "Shed"})
    _skip_pin(hass, "lock.shed")
    async_expose_entity(hass, GOOGLE, "lock.shed", should_expose=False)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["secure_devices_pin_set"] is True
    secure = data["google_secure_devices"]
    assert secure["total"] == len(secure["entities"])
    assert [(row["entity_id"], row["secure_action"]) for row in secure["entities"]] == [
        (BACK_DOOR, "opens_without_pin"),
        (FRONT_DOOR, "asks_for_pin"),
    ]
    assert [row["entity_id"] for row in data["disable_2fa_on"]] == [
        BACK_DOOR,
        "lock.shed",
    ]
    assert PIN not in json.dumps(data)


@pytest.mark.usefixtures("doors")
async def test_no_pin_set_refuses(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test without a PIN, Google refuses to open a secure device at all."""
    set_up_cloud(hass, make_cloud(google_secure_devices_pin=None))
    _expose(hass, FRONT_DOOR)

    result = await call(_NAME, hass_admin_user)

    [row] = result.data["google_secure_devices"]["entities"]
    assert row["secure_action"] == "refuses_no_pin_set"
    assert result.data["secure_devices_pin_set"] is False


@pytest.mark.usefixtures("cloud", "doors")
async def test_per_entity(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test per entity: Google's traits, name and nicknames, Alexa's categories."""
    entity_registry = er.async_get(hass)
    entry = entity_registry.async_get_or_create(
        "lock", "demo", "front", suggested_object_id="registered_door"
    )
    entity_registry.async_update_entity(
        entry.entity_id, aliases=[er.COMPUTED_NAME, "Voordeur"]
    )
    hass.states.async_set(
        entry.entity_id, "locked", {"friendly_name": "Registered door"}
    )
    _expose(hass, entry.entity_id)
    _expose(hass, entry.entity_id, assistant=ALEXA)

    result = await call(
        _NAME, hass_admin_user, entity_ids=[entry.entity_id, KITCHEN, "lock.gone"]
    )

    assert not result.error
    door, kitchen = result.data["entities"]

    google = door["google_assistant"]
    assert google["exposed"] is True
    assert google["supported"] is True
    assert google["secure_device"] is True
    assert google["secure_action"] == "asks_for_pin"
    assert google["disable_2fa"] is False
    assert "action.devices.traits.LockUnlock" in google["traits"]
    assert google["nicknames"] == ["Voordeur"]

    alexa = door["alexa"]
    assert alexa["exposed"] is True
    assert alexa["supported"] is True
    assert alexa["display_categories"] == ["SMARTLOCK"]
    assert "Alexa.LockController" in alexa["interfaces"]

    assert kitchen["google_assistant"]["secure_device"] is False
    assert kitchen["google_assistant"]["secure_action"] is None
    assert kitchen["google_assistant"]["exposed"] is False

    assert result.data["not_found"] == ["lock.gone"]


@pytest.mark.usefixtures("doors")
async def test_yaml_filter_decides(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a YAML filter of the cloud decides what Google reaches."""
    cloud = make_cloud()
    cloud.client.google_user_config = {
        "filter": FILTER_SCHEMA({"include_entities": [FRONT_DOOR]})
    }
    set_up_cloud(hass, cloud)

    result = await call(_NAME, hass_admin_user)

    secure = result.data["google_secure_devices"]["entities"]
    assert [row["entity_id"] for row in secure] == [FRONT_DOOR]


async def test_a_config_that_moved(
    hass_admin_user: MockUser, call: CallTool, cloud: SimpleNamespace
) -> None:
    """Test a configuration Home Assistant moved is an error, not a crash."""
    cloud.client.get_google_config = AsyncMock(side_effect=AttributeError)

    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "AttributeError" in result.data["error"]
