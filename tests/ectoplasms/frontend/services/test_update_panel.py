"""Tests for the frontend.update_panel action.

A panel changes the way Home Assistant's own `frontend/update_panel` command
changes it, so these read the result back through Home Assistant's own
`get_panels`, the way every open sidebar does.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import frontend
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE, EVENT_PANELS_UPDATED
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers.storage import Store
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import async_capture_events
import pytest

from custom_components.spook.ectoplasms.frontend.services.update_panel import (
    SpookService,
)
from custom_components.spook.frontend.sidebar_shortcuts import COMPONENT_NAME
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

HALLOWEEN = "dashboard-halloween"


@pytest.fixture(autouse=True)
async def _frontend(
    hass: HomeAssistant, tmp_path: Path, skip_dependency_setup: None
) -> None:
    """Set up the frontend with a few panels, and register the action.

    Settings the way Home Assistant registers it, Energy and Logbook as
    built-in panels, and a dashboard the way the dashboards register theirs.
    """
    _ = skip_dependency_setup
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "frontend" / "hass_frontend").mkdir(parents=True)
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path / "frontend")}}
    )
    frontend.async_register_built_in_panel(
        hass, "config", "config", "mdi:cog", require_admin=True
    )
    frontend.async_register_built_in_panel(
        hass, "energy", "energy", "mdi:lightning-bolt"
    )
    frontend.async_register_built_in_panel(hass, "logbook", "logbook", "mdi:list-box")
    frontend.async_register_built_in_panel(
        hass,
        "lovelace",
        "Halloween",
        "mdi:pumpkin",
        frontend_url_path=HALLOWEEN,
        show_in_sidebar=False,
    )
    SpookService(hass).async_register()


async def _panels(
    hass_ws_client: WebSocketGenerator, hass: HomeAssistant
) -> dict[str, dict[str, Any]]:
    """Return the panels as Home Assistant hands them to the sidebar."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "get_panels"})
    response = await client.receive_json()
    assert response["success"]
    return response["result"]


async def _update(hass: HomeAssistant, **data: Any) -> None:
    """Call the action, as an administrator would from the interface."""
    await hass.services.async_call("frontend", "update_panel", data, blocking=True)


async def test_every_field_lands_in_the_sidebar(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test each part changes, and the sidebar is told."""
    told = async_capture_events(hass, EVENT_PANELS_UPDATED)

    await _update(
        hass,
        url_path=HALLOWEEN,
        title="Boo",
        icon="mdi:ghost",
        show_in_sidebar=True,
        require_admin=True,
    )

    panel = (await _panels(hass_ws_client, hass))[HALLOWEEN]
    assert panel["title"] == "Boo"
    assert panel["icon"] == "mdi:ghost"
    assert panel["show_in_sidebar"] is True
    assert panel["require_admin"] is True
    assert len(told) == 1


async def test_several_panels_at_once(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a list changes every panel on it, and only those."""
    await _update(hass, url_path=["energy", "logbook"], show_in_sidebar=False)

    panels = await _panels(hass_ws_client, hass)
    assert panels["energy"]["show_in_sidebar"] is False
    assert panels["logbook"]["show_in_sidebar"] is False
    assert panels[HALLOWEEN]["show_in_sidebar"] is False
    assert panels["config"]["show_in_sidebar"] is True


async def test_null_takes_a_change_back(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test null puts back what the panel came with, and leaves the rest."""
    await _update(hass, url_path="energy", title="Power", icon="mdi:flash")

    await _update(hass, url_path="energy", title=None)

    panel = (await _panels(hass_ws_client, hass))["energy"]
    assert panel["title"] == "energy"
    assert panel["icon"] == "mdi:flash"
    assert hass.data[frontend.DATA_PANELS_CONFIG]["energy"] == {"icon": "mdi:flash"}

    await _update(hass, url_path="energy", icon=None)

    assert "energy" not in hass.data[frontend.DATA_PANELS_CONFIG]


async def test_a_dashboard_set_back_to_its_own_keeps_no_change(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the Halloween dashboard shown, then hidden again, is left as it was.

    Hidden is what the dashboard says itself, so nothing of the action stays
    behind: its own setting counts again, also when it changes later.
    """
    await _update(hass, url_path=HALLOWEEN, show_in_sidebar=True)
    assert hass.data[frontend.DATA_PANELS_CONFIG] == {
        HALLOWEEN: {"show_in_sidebar": True}
    }

    await _update(hass, url_path=HALLOWEEN, show_in_sidebar=False)

    assert hass.data[frontend.DATA_PANELS_CONFIG] == {}
    assert (await _panels(hass_ws_client, hass))[HALLOWEEN]["show_in_sidebar"] is False


async def test_a_dashboards_own_name_follows_a_rename(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the dashboard's own name and icon sent keep no change of them.

    Kept, they would hide the dashboard's own from then on: renamed, the
    sidebar would still show the old name.
    """
    told = async_capture_events(hass, EVENT_PANELS_UPDATED)

    await _update(hass, url_path=HALLOWEEN, title="Halloween", icon="mdi:pumpkin")

    assert hass.data[frontend.DATA_PANELS_CONFIG] == {}
    assert not told

    frontend.async_register_built_in_panel(
        hass,
        "lovelace",
        "Spooky season",
        "mdi:ghost",
        frontend_url_path=HALLOWEEN,
        show_in_sidebar=False,
        update=True,
    )

    panel = (await _panels(hass_ws_client, hass))[HALLOWEEN]
    assert panel["title"] == "Spooky season"
    assert panel["icon"] == "mdi:ghost"


async def test_a_sidebar_shortcut_is_refused(hass: HomeAssistant) -> None:
    """Test one of Spook's own shortcuts is changed in Spook's panel only."""
    frontend.async_register_built_in_panel(
        hass, COMPONENT_NAME, "Tools", "mdi:hammer", frontend_url_path="config/tools"
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _update(hass, url_path="config/tools", title="Toolbox")

    assert raised.value.translation_key == "frontend_update_panel_shortcut"
    assert hass.data[frontend.DATA_PANELS_CONFIG] == {}


@pytest.mark.parametrize(
    ("url_path", "translation_key"),
    [
        ("nope", "frontend_update_panel_not_found"),
        ("config", "frontend_update_panel_fixed"),
    ],
)
async def test_a_panel_that_cannot_change_changes_nothing(
    hass: HomeAssistant, url_path: str, translation_key: str
) -> None:
    """Test every panel is checked before the first one changes.

    The good one goes first in the list, and still stays as it was.
    """
    told = async_capture_events(hass, EVENT_PANELS_UPDATED)

    with pytest.raises(ServiceValidationError) as raised:
        await _update(hass, url_path=["energy", url_path], show_in_sidebar=False)

    assert raised.value.translation_key == translation_key
    assert raised.value.translation_placeholders == {"url_path": url_path}
    assert hass.data[frontend.DATA_PANELS_CONFIG] == {}
    assert not told


async def test_nothing_to_change_is_refused(hass: HomeAssistant) -> None:
    """Test a call that names a panel and nothing else says so."""
    with pytest.raises(ServiceValidationError) as raised:
        await _update(hass, url_path="energy")

    assert raised.value.translation_key == "frontend_update_panel_nothing_to_change"


async def test_the_same_change_again_does_nothing(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test an automation setting what is already set tells nobody.

    Not even a switch set to what the panel came with: that is no change
    from the start.
    """
    await _update(hass, url_path="energy", show_in_sidebar=False)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    written = hass_storage.pop("frontend_panels")
    told = async_capture_events(hass, EVENT_PANELS_UPDATED)

    await _update(hass, url_path="energy", show_in_sidebar=False)
    await _update(hass, url_path="logbook", show_in_sidebar=True)
    await _update(hass, url_path="logbook", title=None)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    assert not told
    assert "frontend_panels" not in hass_storage
    assert written["data"] == {"energy": {"show_in_sidebar": False}}


async def test_the_tool_changes_nothing_twice_either(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the assistants' tool, which shares the change, is as quiet."""
    await async_set_up_spook_tools(hass)
    await _update(hass, url_path="energy", show_in_sidebar=False)
    told = async_capture_events(hass, EVENT_PANELS_UPDATED)

    result = await async_call_tool(
        hass,
        "spook__update_sidebar_item",
        hass_admin_user,
        url_path="energy",
        show_in_sidebar=False,
    )

    assert not result.error
    assert not told


async def test_a_change_is_what_home_assistant_reads_back(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the change is written where the frontend reads it on start."""
    await _update(hass, url_path=HALLOWEEN, show_in_sidebar=True, title="Boo")
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()

    read_back = await Store[dict[str, Any]](
        hass, frontend.PANELS_STORAGE_VERSION, frontend.PANELS_STORAGE_KEY
    ).async_load()

    assert read_back == {HALLOWEEN: {"show_in_sidebar": True, "title": "Boo"}}
    assert hass_storage["frontend_panels"]["data"] == read_back


async def test_only_an_admin_changes_the_sidebar(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a change for everybody takes an administrator."""
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "frontend",
            "update_panel",
            {"url_path": "energy", "show_in_sidebar": False},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )

    assert hass.data[frontend.DATA_PANELS_CONFIG] == {}
