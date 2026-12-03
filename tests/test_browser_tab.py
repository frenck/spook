"""Tests for the title and icon of Home Assistant in the web app manifest."""

from __future__ import annotations

from copy import deepcopy
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components.frontend import MANIFEST_JSON
from homeassistant.setup import async_setup_component

from custom_components.spook.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    async_get_settings,
)

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from collections.abc import Generator
    from pathlib import Path

    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.core import HomeAssistant

_KEYS = ("name", "short_name", "icons")


@pytest.fixture(autouse=True)
def fixture_manifest_put_back() -> Generator[None]:
    """Put the manifest back after every test, whatever the test did.

    It lives in a module of Home Assistant, not in `hass`: what one test
    leaves in it, the next one reads.
    """
    before = {key: deepcopy(MANIFEST_JSON[key]) for key in _KEYS}
    yield
    for key, value in before.items():
        MANIFEST_JSON.update_key(key, value)


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


def _home_assistant_own() -> dict[str, Any]:
    """Return what the manifest says before anybody changes it."""
    return {key: deepcopy(MANIFEST_JSON[key]) for key in _KEYS}


async def test_nothing_set_changes_nothing(set_up_spook: Any) -> None:
    """Test a Spook without a title or icon leaves the manifest alone."""
    own = _home_assistant_own()

    await set_up_spook()

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own
    assert MANIFEST_JSON["name"] == "Home Assistant"


async def test_a_title_names_the_app(hass: HomeAssistant, set_up_spook: Any) -> None:
    """Test a title is the name and the short name, and the icons stay."""
    own = _home_assistant_own()
    await set_up_spook()

    async_get_settings(hass).async_set_texts({BROWSER_TAB_TITLE: "Beach house"})

    assert MANIFEST_JSON["name"] == "Beach house"
    assert MANIFEST_JSON["short_name"] == "Beach house"
    assert MANIFEST_JSON["icons"] == own["icons"]
    # The same app as before: a browser knows it by its ID, never renamed.
    assert MANIFEST_JSON["id"] == "/?homescreen=1"


@pytest.mark.parametrize(
    ("icon", "media_type"),
    [
        ("/local/tab.png", "image/png"),
        ("/local/icons/Beach.SVG", "image/svg+xml"),
        ("/local/tab.ico", "image/x-icon"),
    ],
)
async def test_an_icon_is_the_icon_of_the_app(
    hass: HomeAssistant, set_up_spook: Any, icon: str, media_type: str
) -> None:
    """Test an icon replaces Home Assistant's, with the type it is."""
    own = _home_assistant_own()
    await set_up_spook()

    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: icon})

    assert MANIFEST_JSON["icons"] == [
        {"src": icon, "sizes": "any", "type": media_type, "purpose": "any"}
    ]
    assert MANIFEST_JSON["name"] == own["name"]


async def test_clearing_puts_home_assistant_own_back(
    hass: HomeAssistant, set_up_spook: Any
) -> None:
    """Test a title and icon set and then cleared leave nothing behind."""
    own = _home_assistant_own()
    await set_up_spook()
    settings = async_get_settings(hass)
    settings.async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: "/local/tab.png"}
    )

    settings.async_set_texts({BROWSER_TAB_TITLE: None, BROWSER_TAB_ICON: "  "})

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own


async def test_unloading_puts_home_assistant_own_back(
    hass: HomeAssistant, set_up_spook: Any
) -> None:
    """Test a Spook that goes takes its title and icon with it.

    And set up again, they come back: they are settings, kept on disk.
    """
    own = _home_assistant_own()
    entry = await set_up_spook()
    async_get_settings(hass).async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: "/local/tab.png"}
    )

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own

    # Changed while Spook is gone, the manifest stays Home Assistant's.
    async_get_settings(hass).async_set_texts({BROWSER_TAB_TITLE: "Cabin"})
    assert MANIFEST_JSON["name"] == "Home Assistant"

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert MANIFEST_JSON["name"] == "Cabin"
    assert MANIFEST_JSON["icons"][0]["src"] == "/local/tab.png"


async def test_the_manifest_served_changes_without_a_restart(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    set_up_spook: Any,
    tmp_path: Path,
) -> None:
    """Test the manifest a browser fetches says what was set, right away.

    Fetched without logging in, the way a browser does.
    """
    # The frontend's own files are not installed for the tests, so it gets
    # an empty development checkout. The manifest does not care.
    (tmp_path / "hass_frontend").mkdir()
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path)}}
    )
    await set_up_spook()
    client = await hass_client_no_auth()

    async_get_settings(hass).async_set_texts({BROWSER_TAB_TITLE: "Beach house"})
    manifest = await (await client.get("/manifest.json")).json(content_type=None)
    assert manifest["name"] == "Beach house"

    async_get_settings(hass).async_set_texts({BROWSER_TAB_TITLE: None})
    manifest = await (await client.get("/manifest.json")).json(content_type=None)
    assert manifest["name"] == "Home Assistant"
