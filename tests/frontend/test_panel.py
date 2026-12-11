"""Tests for Spook's panel and X-ray's item in the sidebar.

The panel is there whenever Spook is and a build of it exists. Its item in
the sidebar, and X-ray's, follow their settings on top of that.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components import frontend
from homeassistant.components.frontend import DATA_PANELS
from homeassistant.core import CoreState
from homeassistant.loader import async_get_integration
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.frontend import panel
from custom_components.spook.frontend import static_files
from custom_components.spook.const import DOMAIN
from custom_components.spook.base.settings import (
    PANEL_IN_SIDEBAR,
    XRAY_IN_SIDEBAR,
    async_get_settings,
    async_setup_settings,
)

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

PANEL_ENTRY = f"{static_files.STATIC_URL}/panel/spook-panel.js"


class _NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


class _NoRepairs:
    """Repair manager that sets up no repairs."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


def _build(static_path: Path, content: str = "// Boo!\n") -> None:
    """Put the panel where a build puts it."""
    (static_path / "panel").mkdir(parents=True, exist_ok=True)
    (static_path / "panel" / "spook-panel.js").write_text(content)
    (static_path / "panel" / "spook-panel.css").write_text("/* Boo! */\n")


@pytest.fixture(name="static_path")
def fixture_static_path() -> Path:
    """Return where Spook looks for its built files in this test, not built yet.

    Not the checkout's: `no_built_frontends` in the conftest points it at a
    directory of the test's own.
    """
    return static_files.STATIC_PATH


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Have Spook ready to set up, with the frontend, and little else.

    The repairs, actions and platforms stay out: setting them up takes long,
    and the panel does not care whether they are there.
    """
    _ = skip_dependency_setup

    # With dependencies skipped, these would not be there. The frontend's
    # files are not installed for the tests, so it gets an empty development
    # checkout. Panels do not care either way.
    assert await async_setup_component(hass, "http", {})
    (tmp_path / "frontend" / "hass_frontend").mkdir(parents=True)
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path / "frontend")}}
    )

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)
    hass.set_state(CoreState.running)

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    return entry


async def _set_up(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Set Spook up, and wait for it to be done."""
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


def _spook_panel(hass: HomeAssistant) -> Any:
    """Return the panel at /spook, or None."""
    return hass.data.get(DATA_PANELS, {}).get(panel.PANEL_URL_PATH)


async def test_the_panel_is_there_with_a_build(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the panel is there when there is a build, without a switch.

    In an iframe, behind the gear on Spook's card and as an item in the
    sidebar, both for administrators.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)

    registered = _spook_panel(hass)
    assert registered is not None
    assert registered.require_admin is True
    assert registered.config_panel_domain == DOMAIN
    assert registered.sidebar_title == "Spook"
    assert registered.sidebar_icon == "spook:ghost"

    config = registered.config["_panel_custom"]
    assert config["name"] == "spook-panel"
    assert config["embed_iframe"] is True
    assert config["module_url"].startswith(f"{PANEL_ENTRY}?v=")


async def test_no_panel_without_a_build(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a checkout nobody built shows no panel, and says why at debug."""
    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await _set_up(hass, set_up_spook)

    assert _spook_panel(hass) is None
    assert any(
        record.levelno == logging.DEBUG and "not built" in record.getMessage()
        for record in caplog.records
    )


async def test_an_unload_removes_the_panel(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test unloading Spook takes the panel away."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    assert _spook_panel(hass) is not None

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    assert _spook_panel(hass) is None


async def test_taking_the_panel_away_twice_is_fine(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test what takes the panel away can be called again without a complaint."""
    _ = set_up_spook

    # Set up on its own, to hold what takes it away.
    _build(static_path)
    remove = await panel.async_setup_panel(hass)
    assert _spook_panel(hass) is not None

    remove()
    remove()

    assert _spook_panel(hass) is None


async def test_an_unload_without_a_build_has_nothing_to_remove(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test unloading a Spook that showed no panel does not trip over it."""
    await _set_up(hass, set_up_spook)

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    assert _spook_panel(hass) is None


async def test_a_reload_keeps_one_panel(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a reload of Spook puts the panel back, without a conflict."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    assert _spook_panel(hass) is not None


async def test_only_administrators_get_the_panel(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the frontend hands the panel to administrators only."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "get_panels"})
    assert panel.PANEL_URL_PATH in (await admin.receive_json())["result"]

    user = await hass_ws_client(hass, hass_read_only_access_token)
    await user.send_json_auto_id({"type": "get_panels"})
    assert panel.PANEL_URL_PATH not in (await user.receive_json())["result"]


async def test_a_new_build_busts_the_cache(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a new build makes a new URL, whatever the version says.

    The files are cached for a month. A checkout is always 0.0.0, and a copy
    of main stamped with a version keeps that one through every build. So
    the URL carries a hash of the build, or the browser keeps the old one.
    """
    integration = await async_get_integration(hass, DOMAIN)
    monkeypatch.setattr(
        integration, "manifest", {**integration.manifest, "version": "4.0.0"}
    )
    _build(static_path, "// Boo!\n")
    await _set_up(hass, set_up_spook)
    first = _spook_panel(hass).config["_panel_custom"]["module_url"]

    _build(static_path, "// Boo! Again.\n")
    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    second = _spook_panel(hass).config["_panel_custom"]["module_url"]

    assert first != second
    assert "4.0.0" not in first


async def _set_panel_in_sidebar(hass: HomeAssistant, *, shown: bool) -> None:
    """Flip the setting, the way the websocket command does, and wait."""
    async_get_settings(hass).async_set_switches({PANEL_IN_SIDEBAR: shown})
    await hass.async_block_till_done()


async def test_the_setting_takes_the_panel_out_of_the_sidebar_and_back(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the setting is followed both ways while Home Assistant runs.

    Out of the sidebar, the panel stays, behind the gear on Spook's card.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    module_url = _spook_panel(hass).config["_panel_custom"]["module_url"]

    await _set_panel_in_sidebar(hass, shown=False)
    registered = _spook_panel(hass)
    assert registered is not None
    assert registered.sidebar_title == "Spook"
    assert registered.sidebar_icon == "spook:ghost"
    assert registered.show_in_sidebar is False
    assert registered.config_panel_domain == DOMAIN
    assert registered.require_admin is True
    assert registered.config["_panel_custom"]["module_url"] == module_url

    await _set_panel_in_sidebar(hass, shown=True)
    registered = _spook_panel(hass)
    assert registered.sidebar_title == "Spook"
    assert registered.config_panel_domain == DOMAIN


async def test_a_name_given_in_the_sidebar_does_not_bring_the_item_back(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a renamed item goes when switched off, and keeps its name for after.

    Home Assistant lays a name stored for it, asked for with Spook's Sidebar
    page, over what the panel was registered with, so a panel without a
    title gets one back.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": "frontend/update_panel",
            "url_path": panel.PANEL_URL_PATH,
            "title": "Boo",
        }
    )
    assert (await client.receive_json())["success"]

    async def _get_spook() -> dict[str, Any]:
        await client.send_json_auto_id({"type": "get_panels"})
        return (await client.receive_json())["result"][panel.PANEL_URL_PATH]

    await _set_panel_in_sidebar(hass, shown=False)
    hidden = await _get_spook()
    assert hidden["show_in_sidebar"] is False
    assert hidden["config_panel_domain"] == DOMAIN

    await _set_panel_in_sidebar(hass, shown=True)
    shown = await _get_spook()
    assert shown["show_in_sidebar"] is True
    assert shown["title"] == "Boo"


async def test_the_panel_stays_out_of_the_sidebar_when_switched_off_before(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a setting switched off in an earlier run keeps the item away."""
    _build(static_path)
    await async_setup_settings(hass)
    async_get_settings(hass).async_set_switches({PANEL_IN_SIDEBAR: False})

    await _set_up(hass, set_up_spook)

    registered = _spook_panel(hass)
    assert registered is not None
    assert registered.show_in_sidebar is False
    assert registered.sidebar_title == "Spook"
    assert registered.config_panel_domain == DOMAIN


async def test_flipping_the_panel_setting_twice_in_a_row_leaves_one_panel(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test two changes before either was handled leave one panel, no error."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    settings = async_get_settings(hass)
    settings.async_set_switches({PANEL_IN_SIDEBAR: False})
    settings.async_set_switches({PANEL_IN_SIDEBAR: True})
    settings.async_set_switches({PANEL_IN_SIDEBAR: False})
    await hass.async_block_till_done()

    registered = _spook_panel(hass)
    assert registered is not None
    assert registered.show_in_sidebar is False


async def test_another_setting_leaves_the_panel_alone(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a change of another setting does not register the panel again.

    Every registration tells every open frontend to fetch the panels again.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    registered = _spook_panel(hass)

    await _set_xray_in_sidebar(hass, shown=True)

    assert _spook_panel(hass) is registered


async def test_an_unload_takes_the_panel_out_of_the_sidebar_for_good(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a change after an unload brings neither the panel nor its item back."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    await _set_panel_in_sidebar(hass, shown=False)
    await _set_panel_in_sidebar(hass, shown=True)
    assert _spook_panel(hass) is None


async def test_only_administrators_get_spook_in_the_sidebar(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the frontend hands the item to administrators, with the gear too."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "get_panels"})
    panels = (await admin.receive_json())["result"]
    assert panels[panel.PANEL_URL_PATH]["title"] == "Spook"
    assert panels[panel.PANEL_URL_PATH]["icon"] == "spook:ghost"
    assert panels[panel.PANEL_URL_PATH]["config_panel_domain"] == DOMAIN

    user = await hass_ws_client(hass, hass_read_only_access_token)
    await user.send_json_auto_id({"type": "get_panels"})
    assert panel.PANEL_URL_PATH not in (await user.receive_json())["result"]


def _xray_door(hass: HomeAssistant) -> Any:
    """Return the panel at /xray, shown in the sidebar or not, or None."""
    return hass.data.get(DATA_PANELS, {}).get(panel.XRAY_URL_PATH)


def _xray_item(hass: HomeAssistant) -> Any:
    """Return X-ray's item in the sidebar, at /xray, or None."""
    door = _xray_door(hass)
    return door if door is not None and door.show_in_sidebar else None


def _assert_forwards(hass: HomeAssistant) -> None:
    """Assert /xray is there only to send an old link on to Spook's panel.

    Out of the sidebar, with the item's own name and icon, for the places
    of Home Assistant that list every page, like its quick bar. The same
    build as Spook's panel, for administrators.
    """
    door = _xray_door(hass)
    assert door is not None
    assert door.show_in_sidebar is False
    assert door.sidebar_title == panel.XRAY_TITLE
    assert door.sidebar_icon == panel.XRAY_ICON
    assert door.require_admin is True
    assert door.config_panel_domain is None
    assert door.config["forward"] == "/spook"
    assert (
        door.config["_panel_custom"]["module_url"]
        == _spook_panel(hass).config["_panel_custom"]["module_url"]
    )


async def _set_xray_in_sidebar(hass: HomeAssistant, *, shown: bool) -> None:
    """Flip the setting, the way the websocket command does, and wait."""
    async_get_settings(hass).async_set_switches({XRAY_IN_SIDEBAR: shown})
    await hass.async_block_till_done()


async def test_xray_is_not_in_the_sidebar_by_default(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test X-ray has no item of its own without a switch flipped.

    Spook's panel is there, with X-ray as one of its tabs. Its address is
    still there too: an old link to it opens X-ray in Spook's panel.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)

    assert _xray_item(hass) is None
    assert _spook_panel(hass) is not None
    _assert_forwards(hass)


async def test_xray_switched_on_gets_an_item_of_its_own(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test X-ray gets an item of its own in the sidebar, once switched on.

    The same build as Spook's panel, told to show X-ray alone, for
    administrators. An item in the sidebar, not a config panel.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)

    item = _xray_item(hass)
    assert item is not None
    assert item.sidebar_title == "X-ray"
    assert item.sidebar_icon == "spook:xray"
    assert item.require_admin is True
    assert item.config_panel_domain is None
    assert item.config["page"] == "xray"
    # Its own door, showing X-ray: nothing is sent on.
    assert "forward" not in item.config

    config = item.config["_panel_custom"]
    assert config["name"] == "spook-panel"
    assert config["embed_iframe"] is True
    assert (
        config["module_url"] == _spook_panel(hass).config["_panel_custom"]["module_url"]
    )


async def test_the_setting_takes_xray_out_of_the_sidebar_and_back(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the setting is followed both ways while Home Assistant runs.

    Spook's panel stays all along: X-ray is still a tab in it.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)

    await _set_xray_in_sidebar(hass, shown=True)
    assert _xray_item(hass) is not None

    await _set_xray_in_sidebar(hass, shown=False)
    assert _xray_item(hass) is None
    assert _spook_panel(hass) is not None
    _assert_forwards(hass)

    await _set_xray_in_sidebar(hass, shown=True)
    assert _xray_item(hass) is not None
    assert _xray_item(hass).sidebar_title == "X-ray"
    assert "forward" not in _xray_item(hass).config

    await _set_xray_in_sidebar(hass, shown=False)
    _assert_forwards(hass)


async def test_xray_is_in_the_sidebar_when_switched_on_before(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a setting switched on in an earlier run brings the item back."""
    _build(static_path)
    await async_setup_settings(hass)
    async_get_settings(hass).async_set_switches({XRAY_IN_SIDEBAR: True})

    await _set_up(hass, set_up_spook)

    assert _spook_panel(hass) is not None
    assert _xray_item(hass) is not None


async def test_flipping_the_setting_twice_in_a_row_registers_once(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test two changes before either was handled leave one item, no error.

    The premise: Home Assistant refuses a second panel at the same address.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    with pytest.raises(ValueError, match="Overwriting panel"):
        frontend.async_register_built_in_panel(
            hass, "custom", frontend_url_path=panel.XRAY_URL_PATH
        )

    settings = async_get_settings(hass)
    settings.async_set_switches({XRAY_IN_SIDEBAR: False})
    settings.async_set_switches({XRAY_IN_SIDEBAR: True})
    settings.async_set_switches({XRAY_IN_SIDEBAR: False})
    settings.async_set_switches({XRAY_IN_SIDEBAR: True})
    await hass.async_block_till_done()

    assert _xray_item(hass) is not None


async def test_an_unload_takes_xray_out_of_the_sidebar(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test unloading Spook takes the item away, and a change after it is no door."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    assert _xray_item(hass) is not None

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    assert _xray_door(hass) is None

    # The settings outlive the unload. Flipping them now brings nothing back.
    await _set_xray_in_sidebar(hass, shown=False)
    await _set_xray_in_sidebar(hass, shown=True)
    assert _xray_door(hass) is None


async def test_a_reload_keeps_one_xray_item(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a reload of Spook puts the item back, without a conflict."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)

    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    assert _xray_item(hass) is not None


async def test_no_xray_item_without_a_build(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a checkout nobody built has no X-ray at its address either."""
    await _set_up(hass, set_up_spook)
    assert _xray_door(hass) is None

    await _set_xray_in_sidebar(hass, shown=True)
    assert _xray_door(hass) is None


async def test_an_unload_takes_the_forward_away_too(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test unloading Spook with the item off leaves nothing at /xray."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    _assert_forwards(hass)

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    assert _xray_door(hass) is None


async def test_the_forward_is_nothing_the_sidebar_lists(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the frontend gets /xray named like the item, out of the sidebar.

    Home Assistant's sidebar leaves out a panel not shown in it. Its quick
    bar lists every page, so there it is X-ray, not `xray`. Only
    administrators get it, like the item.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)

    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "get_panels"})
    forward = (await admin.receive_json())["result"][panel.XRAY_URL_PATH]
    assert forward["title"] == "X-ray"
    assert forward["icon"] == "spook:xray"
    assert forward["show_in_sidebar"] is False
    assert forward["config"]["forward"] == "/spook"

    user = await hass_ws_client(hass, hass_read_only_access_token)
    await user.send_json_auto_id({"type": "get_panels"})
    assert panel.XRAY_URL_PATH not in (await user.receive_json())["result"]


async def test_the_forward_is_named_the_way_the_item_is(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test /xray has the same name and icon with its item on and off."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    item = _xray_item(hass)
    assert item is not None
    named = (item.sidebar_title, item.sidebar_icon)

    await _set_xray_in_sidebar(hass, shown=False)

    _assert_forwards(hass)
    door = _xray_door(hass)
    assert (door.sidebar_title, door.sidebar_icon) == named


async def test_only_administrators_get_xray_in_the_sidebar(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the frontend hands the item to administrators only, with its title."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)

    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "get_panels"})
    panels = (await admin.receive_json())["result"]
    assert panels[panel.XRAY_URL_PATH]["title"] == "X-ray"
    assert panels[panel.XRAY_URL_PATH]["icon"] == "spook:xray"

    user = await hass_ws_client(hass, hass_read_only_access_token)
    await user.send_json_auto_id({"type": "get_panels"})
    assert panel.XRAY_URL_PATH not in (await user.receive_json())["result"]


# What Home Assistant stores for /xray, and lays over the registration: like
# `show_in_sidebar: true`, asked for with Spook's Sidebar page, action or
# tools, once X-ray was hidden there and shown again, while its item was on.


async def _store_xray_changes(
    hass_ws_client: WebSocketGenerator, hass: HomeAssistant, **changes: Any
) -> None:
    """Change /xray with the command Spook's Sidebar page sends."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "frontend/update_panel", "url_path": panel.XRAY_URL_PATH, **changes}
    )
    assert (await client.receive_json())["success"]


async def _xray_for_the_frontend(
    hass_ws_client: WebSocketGenerator, hass: HomeAssistant
) -> dict[str, Any]:
    """Return /xray the way the frontend gets it, with the stored changes."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "get_panels"})
    return (await client.receive_json())["result"][panel.XRAY_URL_PATH]


def _stored_xray_changes(hass: HomeAssistant) -> dict[str, Any]:
    """Return what is stored for /xray, as Home Assistant keeps it."""
    return dict(hass.data[frontend.DATA_PANELS_CONFIG].get(panel.XRAY_URL_PATH, {}))


async def test_a_stored_show_does_not_bring_xray_back_when_switched_off(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a stored `show_in_sidebar: true` goes when the item goes.

    Home Assistant lays it over the registration, so it would put the old
    address back in the sidebar while Spook's switch for it says off. True
    is what the item has anyway, so dropping it loses nothing.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    await _store_xray_changes(hass_ws_client, hass, show_in_sidebar=True)

    await _set_xray_in_sidebar(hass, shown=False)

    assert (await _xray_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is False
    assert "show_in_sidebar" not in _stored_xray_changes(hass)


async def test_a_stored_show_from_before_is_dropped_at_startup(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a home that comes in with it stored, and the item off, is fixed too."""
    _build(static_path)
    hass.data[frontend.DATA_PANELS_CONFIG][panel.XRAY_URL_PATH] = {
        "show_in_sidebar": True
    }

    await _set_up(hass, set_up_spook)

    assert (await _xray_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is False
    assert panel.XRAY_URL_PATH not in hass.data[frontend.DATA_PANELS_CONFIG]


async def test_xray_switched_on_after_a_dropped_show_is_shown(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the item comes back shown, the way it is without anything stored."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    await _store_xray_changes(hass_ws_client, hass, show_in_sidebar=True)
    await _set_xray_in_sidebar(hass, shown=False)

    await _set_xray_in_sidebar(hass, shown=True)

    item = await _xray_for_the_frontend(hass_ws_client, hass)
    assert item["show_in_sidebar"] is True
    assert item["title"] == "X-ray"
    assert "forward" not in item["config"]


async def test_a_stored_name_and_icon_stay_with_the_item_off_and_on(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a name and icon somebody gave X-ray are theirs, item off or on.

    Only the stored show goes: the old address carries the name, out of the
    sidebar, and the item has it again once switched back on.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    await _store_xray_changes(
        hass_ws_client, hass, title="Bones", icon="mdi:skull", show_in_sidebar=True
    )

    await _set_xray_in_sidebar(hass, shown=False)
    door = await _xray_for_the_frontend(hass_ws_client, hass)
    assert (door["title"], door["icon"], door["show_in_sidebar"]) == (
        "Bones",
        "mdi:skull",
        False,
    )
    assert _stored_xray_changes(hass) == {"title": "Bones", "icon": "mdi:skull"}

    await _set_xray_in_sidebar(hass, shown=True)
    item = await _xray_for_the_frontend(hass_ws_client, hass)
    assert (item["title"], item["icon"], item["show_in_sidebar"]) == (
        "Bones",
        "mdi:skull",
        True,
    )


async def test_a_stored_hide_stays_with_the_item_off_and_on(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a stored `show_in_sidebar: false` is left alone.

    It keeps the address out of the sidebar anyway, and keeps X-ray hidden
    once its item is switched back on, as it always did.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    await _store_xray_changes(hass_ws_client, hass, show_in_sidebar=False)

    await _set_xray_in_sidebar(hass, shown=False)
    assert _stored_xray_changes(hass) == {"show_in_sidebar": False}

    await _set_xray_in_sidebar(hass, shown=True)
    assert (await _xray_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is False
    assert _stored_xray_changes(hass) == {"show_in_sidebar": False}


async def test_nothing_is_stored_when_there_is_no_show_to_drop(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a start and a switch with nothing to drop write nothing.

    Not every start of Home Assistant should save the sidebar's changes,
    and tell every open frontend to draw its sidebar again.
    """
    _build(static_path)
    saves: list[Any] = []
    monkeypatch.setattr(
        hass.data[frontend.DATA_PANELS_STORE],
        "async_delay_save",
        lambda *args: saves.append(args),
    )

    await _set_up(hass, set_up_spook)
    await _set_xray_in_sidebar(hass, shown=True)
    await _set_xray_in_sidebar(hass, shown=False)
    await _set_panel_in_sidebar(hass, shown=False)
    await _set_panel_in_sidebar(hass, shown=True)

    assert not saves


# The same for Spook's own panel: a stored show would put it back in the
# sidebar while "Show Spook in the sidebar" is off.


async def _store_spook_changes(
    hass_ws_client: WebSocketGenerator, hass: HomeAssistant, **changes: Any
) -> None:
    """Change /spook with the command Spook's Sidebar page sends."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "frontend/update_panel", "url_path": panel.PANEL_URL_PATH, **changes}
    )
    assert (await client.receive_json())["success"]


async def _spook_for_the_frontend(
    hass_ws_client: WebSocketGenerator, hass: HomeAssistant
) -> dict[str, Any]:
    """Return /spook the way the frontend gets it, with the stored changes."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "get_panels"})
    return (await client.receive_json())["result"][panel.PANEL_URL_PATH]


def _stored_spook_changes(hass: HomeAssistant) -> dict[str, Any]:
    """Return what is stored for /spook, as Home Assistant keeps it."""
    return dict(hass.data[frontend.DATA_PANELS_CONFIG].get(panel.PANEL_URL_PATH, {}))


async def test_a_stored_show_does_not_bring_spook_back_when_switched_off(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a stored `show_in_sidebar: true` goes when Spook's item goes."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _store_spook_changes(hass_ws_client, hass, show_in_sidebar=True)

    await _set_panel_in_sidebar(hass, shown=False)

    assert (await _spook_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is False
    assert "show_in_sidebar" not in _stored_spook_changes(hass)

    await _set_panel_in_sidebar(hass, shown=True)
    assert (await _spook_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is True


async def test_a_stored_show_for_spook_from_before_is_dropped_at_startup(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a home that comes in with it stored, and Spook's item off."""
    _build(static_path)
    await async_setup_settings(hass)
    async_get_settings(hass).async_set_switches({PANEL_IN_SIDEBAR: False})
    hass.data[frontend.DATA_PANELS_CONFIG][panel.PANEL_URL_PATH] = {
        "show_in_sidebar": True
    }

    await _set_up(hass, set_up_spook)

    assert (await _spook_for_the_frontend(hass_ws_client, hass))[
        "show_in_sidebar"
    ] is False
    assert panel.PANEL_URL_PATH not in hass.data[frontend.DATA_PANELS_CONFIG]


async def test_a_stored_name_icon_and_hide_for_spook_stay(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test only a stored show goes for Spook's panel: the rest is theirs."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    await _store_spook_changes(
        hass_ws_client, hass, title="Boo", icon="mdi:ghost", show_in_sidebar=False
    )

    await _set_panel_in_sidebar(hass, shown=False)
    await _set_panel_in_sidebar(hass, shown=True)

    assert _stored_spook_changes(hass) == {
        "title": "Boo",
        "icon": "mdi:ghost",
        "show_in_sidebar": False,
    }
    shown = await _spook_for_the_frontend(hass_ws_client, hass)
    assert (shown["title"], shown["icon"], shown["show_in_sidebar"]) == (
        "Boo",
        "mdi:ghost",
        False,
    )
