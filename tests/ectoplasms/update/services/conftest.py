"""The update actions, on Home Assistant's own update integration.

The entities are the made-up ones of the update tools, which install
without going anywhere. Home Assistant's own `update.install` runs for
real, with its own checks.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import setup_test_component_platform

from homeassistant.components.update import (
    DOMAIN as UPDATE_DOMAIN,
    UpdateEntityFeature,
)
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.update.services import (
    get_release_notes,
    install_all,
)
import pytest
from tests.ectoplasms.update.conftest import (
    EVERYTHING,
    MockUpdateEntity,
    make_unavailable,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

# The updates of Home Assistant itself, as the Supervisor integration makes
# them: by its unique IDs, under entity IDs anybody could have renamed.
HOME_ASSISTANT_ITSELF = {
    "update.renamed_core": "home_assistant_core_version_latest",
    "update.renamed_os": "home_assistant_os_version_latest",
    "update.renamed_supervisor": "home_assistant_supervisor_version_latest",
}


@pytest.fixture
async def house(hass: HomeAssistant) -> dict[str, MockUpdateEntity]:
    """Set the update integration up with updates in every state, by object ID.

    One with an update and a backup first, one with an update but no
    backup, one up to date, one skipped, one being installed, one
    unavailable, one that can only tell, and one that is called like the
    update of Home Assistant but is not.
    """
    entities = {
        entity.entity_id.removeprefix(f"{UPDATE_DOMAIN}."): entity
        for entity in (
            MockUpdateEntity(
                "firmware",
                "Firmware",
                installed_version="1.0.0",
                latest_version="1.1.0",
                release_summary="Faster, and fewer bugs.",
                release_url="https://example.com/firmware/1.1.0",
            ),
            MockUpdateEntity(
                "app",
                "App",
                installed_version="2.0.0",
                latest_version="2.1.0",
                supported_features=UpdateEntityFeature.INSTALL,
            ),
            MockUpdateEntity(
                "current",
                "Current",
                installed_version="3.0.0",
                latest_version="3.0.0",
            ),
            MockUpdateEntity(
                "skipped",
                "Skipped",
                installed_version="1.0.0",
                latest_version="2.0.0",
            ),
            MockUpdateEntity(
                "busy",
                "Busy",
                installed_version="1.0.0",
                latest_version="2.0.0",
                supported_features=EVERYTHING | UpdateEntityFeature.PROGRESS,
                in_progress=True,
            ),
            MockUpdateEntity(
                "gone",
                "Gone",
                installed_version="1.0.0",
                latest_version="2.0.0",
            ),
            MockUpdateEntity(
                "notify_only",
                "Notify only",
                installed_version="1.0.0",
                latest_version="2.0.0",
                supported_features=UpdateEntityFeature(0),
            ),
            # Called like the update of Home Assistant, and with its unique
            # ID too, but not made by the Supervisor integration.
            MockUpdateEntity(
                "home_assistant_core_update",
                "Looks like Home Assistant",
                installed_version="1.0.0",
                latest_version="1.0.1",
                unique_id="home_assistant_core_version_latest",
            ),
        )
    }

    setup_test_component_platform(hass, UPDATE_DOMAIN, entities.values())
    assert await async_setup_component(
        hass, UPDATE_DOMAIN, {UPDATE_DOMAIN: {"platform": "test"}}
    )
    await hass.async_block_till_done()
    await async_get_translations(hass, "en", "exceptions", {UPDATE_DOMAIN, DOMAIN})

    await hass.services.async_call(
        UPDATE_DOMAIN, "skip", {"entity_id": "update.skipped"}, blocking=True
    )
    make_unavailable(entities["gone"])

    for module in (get_release_notes, install_all):
        assert module.SpookService(hass).async_register()

    return entities


def add_home_assistant_itself(hass: HomeAssistant) -> None:
    """Add the updates of Home Assistant itself, its system and Supervisor.

    Each with an update waiting. Only their state and their registry entry:
    the Supervisor integration that would make them needs a Supervisor.
    """
    registry = er.async_get(hass)
    for entity_id, unique_id in HOME_ASSISTANT_ITSELF.items():
        registry.async_get_or_create(
            UPDATE_DOMAIN,
            "hassio",
            unique_id,
            suggested_object_id=entity_id.removeprefix(f"{UPDATE_DOMAIN}."),
        )
        hass.states.async_set(
            entity_id,
            "on",
            {
                "installed_version": "1.0.0",
                "latest_version": "2.0.0",
                "in_progress": False,
                "skipped_version": None,
                ATTR_SUPPORTED_FEATURES: EVERYTHING,
            },
        )


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = True,
    **data: Any,
) -> ServiceResponse:
    """Call one of the update actions as this user."""
    return await hass.services.async_call(
        UPDATE_DOMAIN,
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
