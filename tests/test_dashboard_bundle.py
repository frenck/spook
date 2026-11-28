"""Tests for loading Spook's dashboard bundle, switched on and off in Labs."""

from __future__ import annotations

import hashlib
from http import HTTPStatus
import logging
from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL
from homeassistant.components.labs import async_update_preview_feature
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.core import CoreState
from homeassistant.loader import async_get_integration
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook import static_files
from custom_components.spook.const import DOMAIN
from custom_components.spook.dashboard_bundle import BUNDLE_URL, PREVIEW_FEATURE

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

BUNDLE = b"// Boo!\n"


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


def _build(content: bytes = BUNDLE) -> None:
    """Put a dashboard bundle where a build puts it."""
    directory = static_files.STATIC_PATH / "dashboard"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "spook.js").write_bytes(content)


def _hashed_url(content: bytes = BUNDLE) -> str:
    """Return the URL a checkout loads a bundle with this content from."""
    return f"{BUNDLE_URL}?v={hashlib.sha256(content).hexdigest()[:16]}"


def _loaded(hass: HomeAssistant) -> set[str]:
    """Return the URLs of Spook's bundle every page loads.

    The frontend writes each extra module into the page it serves, as an
    `import()`, straight from this list.
    """
    return {
        url
        for url in hass.data[DATA_EXTRA_MODULE_URL].urls
        if url.startswith(BUNDLE_URL)
    }


async def _switch(hass: HomeAssistant, *, enabled: bool) -> None:
    """Switch the dashboard elements in Labs, the way its page does."""
    await async_update_preview_feature(hass, DOMAIN, PREVIEW_FEATURE, enabled)
    await hass.async_block_till_done()


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Have Spook ready to set up, with Labs and the frontend it needs.

    The repairs, actions and platforms stay out: setting them up takes long,
    and loading a bundle does not care whether they are there.
    """
    _ = skip_dependency_setup

    # The frontend's own files are not installed for the tests, so it gets an
    # empty development checkout. The list of extra modules does not care.
    (tmp_path / "hass_frontend").mkdir()
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path)}}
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


async def test_labs_knows_the_switch(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test Labs finds the switch in Spook's manifest, and starts it off.

    Without this, every other test here switches something that does not
    exist: Labs refuses to switch a feature no manifest names.
    """
    await _set_up(hass, set_up_spook)

    assert f"{DOMAIN}.{PREVIEW_FEATURE}" in hass.data[LABS_DATA].preview_features
    assert not hass.data[LABS_DATA].data.preview_feature_status


async def test_off_loads_nothing(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a built bundle is not loaded by anyone who did not switch it on.

    It is still served, for the panel's sake. Off means no page asks for it.
    """
    _build()

    await _set_up(hass, set_up_spook)

    assert _loaded(hass) == set()
    response = await (await hass_client_no_auth()).get(BUNDLE_URL)
    assert response.status == HTTPStatus.OK


async def test_on_loads_the_bundle_by_what_was_built(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test switched on, every page loads the bundle that is served.

    A checkout says it is version 0.0.0, whatever was built, so the URL
    carries a hash of the bundle instead. A browser keeps the files for a
    month, and would otherwise hold on to the first build it saw.
    """
    _build()
    await _switch(hass, enabled=True)

    await _set_up(hass, set_up_spook)

    assert _loaded(hass) == {_hashed_url()}
    response = await (await hass_client_no_auth()).get(_hashed_url())
    assert response.status == HTTPStatus.OK
    assert await response.read() == BUNDLE


async def test_on_without_a_bundle_loads_nothing(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test switched on without a build, no page is told to load a bundle.

    A URL with nothing behind it would be an error in every browser
    console, on every page. Only a debug line: most people who run Spook
    from git never built it, and do not need to.
    """
    await _switch(hass, enabled=True)

    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await _set_up(hass, set_up_spook)

    assert _loaded(hass) == set()
    messages = [
        record
        for record in caplog.records
        if record.name.startswith("custom_components.spook")
        and "dashboard bundle" in record.getMessage()
    ]
    assert len(messages) == 1
    assert messages[0].levelno == logging.DEBUG


async def test_a_bundle_only_for_the_panel_is_not_loaded(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a build without the entry does not count as a dashboard bundle.

    Like a build of the panel alone, or one that broke off halfway: the
    directory is served then, but `spook.js` is not in it.
    """
    (static_files.STATIC_PATH / "panel").mkdir(parents=True)
    (static_files.STATIC_PATH / "dashboard" / "chunks").mkdir(parents=True)
    await _switch(hass, enabled=True)

    await _set_up(hass, set_up_spook)

    assert _loaded(hass) == set()


async def test_switching_needs_no_restart(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test switching it in Labs takes effect right away, both ways, and again.

    The next page anybody opens follows the switch. Spook is not reloaded
    for it, and neither is Home Assistant.
    """
    _build()
    await _set_up(hass, set_up_spook)

    await _switch(hass, enabled=True)
    assert _loaded(hass) == {_hashed_url()}

    await _switch(hass, enabled=False)
    assert _loaded(hass) == set()

    await _switch(hass, enabled=True)
    assert _loaded(hass) == {_hashed_url()}


async def test_unloading_takes_it_away(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a Spook that unloads leaves no page loading its bundle.

    And it stops following Labs: switching it on while Spook is gone loads
    nothing either.
    """
    _build()
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)

    assert await hass.config_entries.async_unload(set_up_spook.entry_id)
    await hass.async_block_till_done()
    assert _loaded(hass) == set()

    await _switch(hass, enabled=False)
    await _switch(hass, enabled=True)
    assert _loaded(hass) == set()


async def test_a_reload_loads_what_was_built_since(
    hass: HomeAssistant,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a reload of Spook swaps the bundle for the new build, once.

    That is how working on a frontend goes: build, reload Spook, reload the
    page. The old URL has to go, or every page loads both.
    """
    _build()
    await _switch(hass, enabled=True)
    await _set_up(hass, set_up_spook)

    _build(b"// Boo, again!\n")
    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    assert _loaded(hass) == {_hashed_url(b"// Boo, again!\n")}


async def test_a_release_loads_the_bundle_by_its_version(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a released Spook puts its version in the URL, not a hash.

    A release stamps its version in the manifest, and ships one build with
    it. A new version is a new URL, so browsers fetch the new bundle then.
    """
    integration = await async_get_integration(hass, DOMAIN)
    monkeypatch.setattr(
        integration, "manifest", {**integration.manifest, "version": "2026.12.0"}
    )
    _build()
    await _switch(hass, enabled=True)

    await _set_up(hass, set_up_spook)

    assert _loaded(hass) == {f"{BUNDLE_URL}?v=2026.12.0"}
