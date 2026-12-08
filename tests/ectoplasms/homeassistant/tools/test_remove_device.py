"""Tests for the spook__remove_device tool.

The garden hub's integration lets a device go once it no longer sees it,
and only then.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.usage.registry_removing import (
    CHANGED_WHILE_LOOKING,
    NOT_WHAT_WAS_SHOWN,
)
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming
from tests.ectoplasms.homeassistant.tools.garden_hub import (
    AUTOMATION,
    SPRINKLER,
    async_setup_garden_hub,
    join_while_looking,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__remove_device"
_GARDEN = "garden"


# Made up for the tests, it only has the one method an integration has.
# pylint: disable-next=too-few-public-methods
class _Hub:
    """What the garden hub's integration still sees."""

    def __init__(self) -> None:
        """Start out seeing the sprinkler."""
        self.sees_the_sprinkler = True
        #: What else happens in the house while the integration answers.
        self.meanwhile: Callable[[], object] | None = None

    async def async_remove_config_entry_device(self, *_: Any) -> bool:
        """Let a device go, unless it is still there."""
        if self.meanwhile is not None:
            self.meanwhile()
        return not self.sees_the_sprinkler


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the list it was shown."""
    return confirming(call)


@pytest.fixture
def hub() -> _Hub:
    """Return what the hub's integration sees."""
    return _Hub()


@pytest.fixture
async def sprinkler(hass: HomeAssistant, hub: _Hub) -> dr.DeviceEntry:
    """Return the sprinkler, on a hub that lets devices go."""
    return await async_setup_garden_hub(
        hass,
        _GARDEN,
        async_remove_config_entry_device=hub.async_remove_config_entry_device,
    )


@pytest.fixture
def let_go(hub: _Hub, sprinkler: dr.DeviceEntry) -> dr.DeviceEntry:
    """Return the sprinkler, once the hub no longer sees it."""
    hub.sees_the_sprinkler = False
    return sprinkler


async def test_the_preview_lists_its_entities_and_users(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test without confirm the device, its entities and its users are listed."""
    result = await call(_NAME, hass_admin_user, device=sprinkler.id)

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_removed"
    assert data["device"] == {"device_id": sprinkler.id, "name": "Sprinkler"}
    assert data["config_entry"]["integration"] == _GARDEN
    assert data["entities"] == [SPRINKLER]
    # One automation, using the sprinkler twice: by its entity, by the device.
    assert data["used_by_places"] == 1
    assert {(usage["id"], usage["uses"]) for usage in data["used_by"]} == {
        (AUTOMATION, SPRINKLER),
        (AUTOMATION, sprinkler.id),
    }
    assert data["confirm"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_a_device_its_integration_let_go_of_is_removed(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: _Hub,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test a device the integration no longer sees goes, with its entity.

    Found by its name, the way a person says it.
    """
    hub.sees_the_sprinkler = False

    result = await call(_NAME, hass_admin_user, device="Sprinkler", confirm=True)
    await hass.async_block_till_done()

    assert not result.error
    assert result.data["action"] == "removed"
    assert result.data["broken_references"] == 1
    assert dr.async_get(hass).async_get(sprinkler.id) is None
    assert er.async_get(hass).async_get(SPRINKLER) is None


async def test_a_device_its_integration_still_sees_stays(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test the integration has the last word, and a device it sees stays."""
    result = await call(_NAME, hass_admin_user, device=sprinkler.id, confirm=True)

    assert result.error
    assert "refused" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_an_integration_without_device_removal_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a device of an integration that does not let devices go stays.

    The UI shows no Delete for it either.
    """
    sprinkler = await async_setup_garden_hub(hass, "pond")

    result = await call(_NAME, hass_admin_user, device=sprinkler.id, confirm=True)

    assert result.error
    assert "spook__remove_config_entry" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_an_integration_that_is_not_loaded_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: _Hub,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test only a loaded integration can be asked, like the UI only asks one."""
    hub.sees_the_sprinkler = False
    assert await hass.config_entries.async_unload(sprinkler.config_entry_id)

    result = await call(_NAME, hass_admin_user, device=sprinkler.id, confirm=True)

    assert result.error
    assert "not loaded" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_a_stale_token_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: _Hub,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test a confirm for a list that no longer holds removes nothing."""
    hub.sees_the_sprinkler = False
    listed = await call(_NAME, hass_admin_user, device=sprinkler.id)
    er.async_get(hass).async_get_or_create(
        "sensor",
        _GARDEN,
        "moisture",
        config_entry=hass.config_entries.async_get_entry(sprinkler.config_entry_id),
        device_id=sprinkler.id,
    )

    result = await call(
        _NAME, hass_admin_user, device=sprinkler.id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == NOT_WHAT_WAS_SHOWN
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User, sprinkler: dr.DeviceEntry
) -> None:
    """Test a user who is not an administrator removes nothing."""
    result = await call(_NAME, paulus, device=sprinkler.id, confirm=True)

    assert result.error
    assert "administrators" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_refused_without_a_user(
    hass: HomeAssistant, call: CallTool, sprinkler: dr.DeviceEntry
) -> None:
    """Test a request without a user removes nothing."""
    result = await call(_NAME, None, device=sprinkler.id, confirm=True)

    assert result.error
    assert "no user" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_a_list_cut_at_the_limit_gets_no_token(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: _Hub,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test a preview that leaves rows out hands out no token, and a confirm fails."""
    hub.sees_the_sprinkler = False
    cut = await call(_NAME, hass_admin_user, device=sprinkler.id, limit=1)

    assert "confirm" not in cut.data

    whole = await call(_NAME, hass_admin_user, device=sprinkler.id)
    result = await call(
        _NAME,
        hass_admin_user,
        device=sprinkler.id,
        limit=1,
        confirm=whole.data["confirm"],
    )

    assert result.error
    assert "a limit of at least 2" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_what_joins_while_looking_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    let_go: dr.DeviceEntry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity joining the device during the confirming call stops it."""
    sprinkler = let_go
    listed = await call(_NAME, hass_admin_user, device=sprinkler.id)
    join_while_looking(monkeypatch, hass, sprinkler)

    result = await call(
        _NAME, hass_admin_user, device=sprinkler.id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert result.data["error"] == CHANGED_WHILE_LOOKING
    assert dr.async_get(hass).async_get(sprinkler.id) is not None


async def test_what_joins_while_the_integration_answers_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    hub: _Hub,
    sprinkler: dr.DeviceEntry,
) -> None:
    """Test an entity joining while the integration says yes stops the removal.

    Saying yes is awaited, so the house can move on in between. The
    integration agreed to what it was asked about, not to what joined.
    """
    hub.sees_the_sprinkler = False
    listed = await call(_NAME, hass_admin_user, device=sprinkler.id)
    hub.meanwhile = lambda: er.async_get(hass).async_get_or_create(
        "sensor",
        _GARDEN,
        "moisture",
        config_entry=hass.config_entries.async_get_entry(sprinkler.config_entry_id),
        device_id=sprinkler.id,
    )

    result = await call(
        _NAME, hass_admin_user, device=sprinkler.id, confirm=listed.data["confirm"]
    )

    assert result.error
    assert "joined it while it answered" in result.data["error"]
    assert dr.async_get(hass).async_get(sprinkler.id) is not None
