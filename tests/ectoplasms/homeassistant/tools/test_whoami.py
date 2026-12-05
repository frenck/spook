"""Tests for the spook__whoami tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.frontend.storage import async_user_store
from homeassistant.helpers import area_registry as ar, device_registry as dr

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__whoami"


@pytest.fixture
def satellite(hass: HomeAssistant) -> dr.DeviceEntry:
    """Return a voice satellite in the kitchen."""
    entry = MockConfigEntry(domain="esphome")
    entry.add_to_hass(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")

    device_registry = dr.async_get(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("esphome", "satellite")},
        name="Kitchen satellite",
    )
    return device_registry.async_update_device(device.id, area_id=kitchen.id)


@pytest.mark.usefixtures("people")
async def test_whoami(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the user, their person and where that person is."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["user"] == {
        "user_id": hass_admin_user.id,
        "name": hass_admin_user.name,
        "administrator": True,
        "owner": False,
    }
    assert result.data["person"] == {
        "entity_id": "person.frenck",
        "name": "Frenck",
        "state": "Work",
        "zone": {"entity_id": "zone.work", "name": "Work"},
    }
    assert result.data["language"] == "en"
    assert result.data["device"] is None
    assert "note" not in result.data


@pytest.mark.usefixtures("people")
async def test_whoami_on_a_satellite(
    hass_admin_user: MockUser, call: CallTool, satellite: dr.DeviceEntry
) -> None:
    """Test the device the conversation runs on comes along, with its area."""
    result = await call(_NAME, hass_admin_user, device_id=satellite.id)

    assert result.data["device"] == {
        "device_id": satellite.id,
        "name": "Kitchen satellite",
        "area": {"area_id": satellite.area_id, "name": "Kitchen"},
    }


async def test_whoami_without_a_user(call: CallTool, satellite: dr.DeviceEntry) -> None:
    """Test a conversation without a user is told, and the device still is."""
    result = await call(_NAME, None, device_id=satellite.id)

    assert not result.error
    assert result.data["user"] is None
    assert result.data["person"] is None
    assert "no signed-in user" in result.data["note"]
    assert result.data["device"]["name"] == "Kitchen satellite"


async def test_whoami_on_a_device_that_is_gone(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a device that is not in the registry is told without a name."""
    result = await call(_NAME, hass_admin_user, device_id="gone")

    assert result.data["device"] == {"device_id": "gone", "name": None, "area": None}


@pytest.mark.usefixtures("zones")
async def test_whoami_without_a_person(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a user not linked to a person is named, and the person is not."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["user"]["name"] == hass_admin_user.name
    assert result.data["person"] is None
    assert "not linked to a person" in result.data["note"]


async def test_whoami_is_for_administrators(paulus: User, call: CallTool) -> None:
    """Test a user who is not an administrator is refused, as for every tool."""
    result = await call(_NAME, paulus)

    assert result.error
    assert "administrators only" in result.data["error"]


async def test_whoami_speaks_the_language_of_the_house(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the conversation's language, or the house's when it takes any."""
    result = await call(_NAME, hass_admin_user, language="nl-BE")
    assert result.data["language"] == "nl-BE"

    hass.config.language = "nl"
    result = await call(_NAME, hass_admin_user, language="*")
    assert result.data["language"] == "nl"


@pytest.mark.usefixtures("people")
async def test_whoami_tells_the_user_and_the_house_language_apart(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a Dutch user in an English house, talking English, is still Dutch.

    The conversation language is what the assistant's pipeline says. The
    user's own is on their profile, the house's in Home Assistant's
    settings, and each says where it is from.
    """
    store = await async_user_store(hass, hass_admin_user.id)
    await store.async_set_item(
        "language", {"language": "nl", "number_format": "language"}
    )

    result = await call(_NAME, hass_admin_user, language="en")

    assert result.data["language"] == "en"
    languages = result.data["languages"]
    assert languages["conversation"]["language"] == "en"
    assert languages["user"]["language"] == "nl"
    assert "profile" in languages["user"]["source"]
    assert languages["house"]["language"] == "en"
    assert "Settings > System > General" in languages["house"]["source"]


@pytest.mark.usefixtures("people")
async def test_whoami_says_when_the_user_picked_no_language(
    hass_admin_user: MockUser, call: CallTool, satellite: dr.DeviceEntry
) -> None:
    """Test a profile without a language says the browser decides, not English."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["languages"]["user"]["language"] is None
    assert "browser" in result.data["languages"]["user"]["source"]

    result = await call(_NAME, None, device_id=satellite.id)

    assert result.data["languages"]["user"] == {
        "language": None,
        "source": "There is no signed-in user.",
    }
