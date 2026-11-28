"""Tests for Spook's panel, and the Labs preview feature that switches it on."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.frontend import DATA_PANELS
from homeassistant.components.labs import async_update_preview_feature
from homeassistant.core import CoreState
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook import panel, static_files
from custom_components.spook.const import DOMAIN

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
    """Have Spook ready to set up, with the frontend and Labs, and little else.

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
    assert await async_setup_component(hass, "labs", {})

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


async def _switch(hass: HomeAssistant, *, enabled: bool) -> None:
    """Switch the panel's preview feature, the way the Labs page does."""
    await async_update_preview_feature(hass, DOMAIN, panel.PREVIEW_FEATURE, enabled)
    await hass.async_block_till_done()


def _spook_panel(hass: HomeAssistant) -> Any:
    """Return the panel at /spook, or None."""
    return hass.data.get(DATA_PANELS, {}).get(panel.PANEL_URL_PATH)


async def test_the_preview_feature_is_found_by_labs(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test Labs lists the panel's preview feature, switched off.

    Off is the default, and off means no panel at all. Labs only lists the
    features of integrations that are loaded.
    """
    await _set_up(hass, set_up_spook)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "labs/list"})
    response = await client.receive_json()

    assert response["success"]
    features = {
        (feature["domain"], feature["preview_feature"]): feature
        for feature in response["result"]["features"]
    }
    assert features[DOMAIN, panel.PREVIEW_FEATURE]["enabled"] is False


async def test_switched_on_with_a_build(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the panel is there when the feature is on and there is a build.

    In an iframe, behind the gear on Spook's card, for administrators, and
    not in the sidebar.
    """
    _build(static_path)
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)

    registered = _spook_panel(hass)
    assert registered is not None
    assert registered.require_admin is True
    assert registered.config_panel_domain == DOMAIN
    assert registered.sidebar_title is None
    assert registered.sidebar_icon is None

    config = registered.config["_panel_custom"]
    assert config["name"] == "spook-panel"
    assert config["embed_iframe"] is True
    assert config["module_url"].startswith(f"{PANEL_ENTRY}?v=")


async def test_switched_on_without_a_build(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a checkout nobody built shows no panel, and says why at debug."""
    await _switch(hass, enabled=True)
    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await _set_up(hass, set_up_spook)

    assert _spook_panel(hass) is None
    assert any(
        record.levelno == logging.DEBUG and "not built" in record.getMessage()
        for record in caplog.records
    )


async def test_switched_off(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test there is no panel while the feature is off, built or not."""
    _build(static_path)
    await _set_up(hass, set_up_spook)

    assert _spook_panel(hass) is None


async def test_switching_needs_no_reload(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the panel comes and goes with the feature, both ways, live."""
    _build(static_path)
    await _set_up(hass, set_up_spook)
    assert _spook_panel(hass) is None

    await _switch(hass, enabled=True)
    assert _spook_panel(hass) is not None

    await _switch(hass, enabled=False)
    assert _spook_panel(hass) is None

    # And back once more, which would raise if the first one was still there.
    await _switch(hass, enabled=True)
    assert _spook_panel(hass) is not None


async def test_an_unload_removes_the_panel(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test unloading Spook takes the panel away, and stops following Labs.

    Switched on while Spook is not loaded, there is still no panel: nothing
    is there to answer it.
    """
    _build(static_path)
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)
    assert _spook_panel(hass) is not None

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    assert _spook_panel(hass) is None

    await _switch(hass, enabled=False)
    await _switch(hass, enabled=True)
    assert _spook_panel(hass) is None


async def test_a_reload_keeps_one_panel(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a reload of Spook puts the panel back, without a conflict."""
    _build(static_path)
    await _switch(hass, enabled=True)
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
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)

    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "get_panels"})
    assert panel.PANEL_URL_PATH in (await admin.receive_json())["result"]

    user = await hass_ws_client(hass, hass_read_only_access_token)
    await user.send_json_auto_id({"type": "get_panels"})
    assert panel.PANEL_URL_PATH not in (await user.receive_json())["result"]


async def test_a_checkout_busts_the_cache_by_content(
    hass: HomeAssistant,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a checkout, version 0.0.0, puts a hash of the build in the URL.

    The files are cached for a month, and a checkout's version never
    changes. So a new build has to make a new URL, or the browser keeps the
    old one.
    """
    _build(static_path, "// Boo!\n")
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)
    first = _spook_panel(hass).config["_panel_custom"]["module_url"]

    _build(static_path, "// Boo! Again.\n")
    await _switch(hass, enabled=False)
    await _switch(hass, enabled=True)
    second = _spook_panel(hass).config["_panel_custom"]["module_url"]

    assert first != second
    assert "0.0.0" not in first


async def test_a_release_busts_the_cache_by_version(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a release puts its version in the URL, which a release changes."""

    # pylint: disable-next=too-few-public-methods
    class _Released:
        version = "4.0.0"

    monkeypatch.setattr(
        panel, "async_get_loaded_integration", lambda _hass, _domain: _Released
    )
    _build(static_path)
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)

    assert (
        _spook_panel(hass).config["_panel_custom"]["module_url"]
        == f"{PANEL_ENTRY}?v=4.0.0"
    )
