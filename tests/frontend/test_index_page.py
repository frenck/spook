"""Tests for the browser tab icon in the page Home Assistant serves."""

# pylint: disable=protected-access

from __future__ import annotations

from copy import deepcopy
from http import HTTPStatus
import logging
import sys
from types import ModuleType
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import jinja2
import pytest

from homeassistant.components.frontend import MANIFEST_JSON
from homeassistant.setup import async_setup_component

from custom_components.spook.base.settings import BROWSER_TAB_ICON, async_get_settings
from custom_components.spook.frontend import index_page
from custom_components.spook.frontend.index_page import page_with_icon
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from collections.abc import Generator
    from pathlib import Path

    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.core import HomeAssistant

    from tests.conftest import Upload

# The page the way Home Assistant's frontend builds it, with what matters
# here: its icon links, and the parts Home Assistant fills in.
PAGE = (
    "<!DOCTYPE html><html><head><title>Home Assistant</title>"
    '<meta charset="utf-8">'
    '<link rel="manifest" href="/manifest.json" crossorigin="use-credentials">'
    '<link rel="icon" href="/static/icons/favicon.ico">'
    '<link rel="mask-icon" href="/static/icons/mask-icon.svg" color="#18bcf2">'
    '<link rel="apple-touch-icon" href="/static/icons/favicon-apple-180x180.png">'
    '<meta name="theme-color" content="{{ theme_color }}">'
    "</head><body><home-assistant></home-assistant><script>"
    "{%- for extra_module in extra_modules -%}"
    'import("{{ extra_module }}");'
    "{%- endfor -%}"
    "{%- for extra_script in extra_js_es5 -%}"
    '_ls("{{ extra_script }}");'
    "{%- endfor -%}"
    "</script></body></html>"
)

IMAGE_ID = "0123456789abcdef0123456789abcdef"
ICON = f"/api/image/serve/{IMAGE_ID}/256x256"

_KEYS = ("name", "short_name", "icons")


@pytest.fixture(autouse=True)
def fixture_manifest_put_back() -> Generator[None]:
    """Put the manifest back after every test: it outlives `hass`."""
    before = {key: deepcopy(MANIFEST_JSON[key]) for key in _KEYS}
    yield
    for key, value in before.items():
        MANIFEST_JSON.update_key(key, value)


@pytest.fixture(name="frontend_files")
def fixture_frontend_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Generator[Path]:
    """Return the folder of the frontend's files, the way it is installed.

    The frontend's package is not installed for the tests: this one stands
    in for it, with only the page. Onboarded, or there is no page to serve.
    """
    root = tmp_path / "hass_frontend"
    root.mkdir()
    (root / "index.html").write_text(PAGE, encoding="utf8")

    package = ModuleType("hass_frontend")
    package.where = lambda: root  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "hass_frontend", package)

    with patch(
        "homeassistant.components.onboarding.async_is_onboarded", return_value=True
    ):
        yield root


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


async def _set_up_frontend(hass: HomeAssistant, config: dict[str, Any]) -> Any:
    """Set Home Assistant's frontend up, and return its index view."""
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "frontend", {"frontend": config})
    return hass.http.app.router.named_resources()["frontend:index"]


async def _page(hass_client: ClientSessionGenerator) -> str:
    """Return the page Home Assistant serves a browser."""
    client = await hass_client()
    response = await client.get("/")
    assert response.status == HTTPStatus.OK
    return await response.text()


def _served(icon: str | None = None) -> str:
    """Return the page as Home Assistant renders it, with an icon or without."""
    source = PAGE if icon is None else page_with_icon(PAGE, icon)
    assert source is not None
    return jinja2.Template(source).render(
        theme_color=MANIFEST_JSON["theme_color"],
        extra_modules=frozenset(),
        extra_js_es5=frozenset(),
    )


def test_the_page_gets_the_icon() -> None:
    """Test the icon in the tab link and the home screen's, the mask gone."""
    assert page_with_icon(PAGE, ICON) == PAGE.replace(
        '<link rel="icon" href="/static/icons/favicon.ico">',
        f'<link rel="icon" href="{ICON}" '
        'data-spook-home-assistant-href="/static/icons/favicon.ico" '
        f'data-spook-href="{ICON}">',
    ).replace(
        '<link rel="mask-icon" href="/static/icons/mask-icon.svg" color="#18bcf2">',
        "",
    ).replace(
        '<link rel="apple-touch-icon" href="/static/icons/favicon-apple-180x180.png">',
        f'<link rel="apple-touch-icon" href="{ICON}">',
    )


@pytest.mark.parametrize(
    "icon",
    [
        "/local/icon.png",
        "/api/image/serve/{{ theme_color }}/256x256",
        '/api/image/serve/abc"><script>alert(1)</script>/256x256',
        f"/api/image/serve/{IMAGE_ID}/256x256?x",
    ],
)
def test_only_an_uploaded_image_goes_in(icon: str) -> None:
    """Test nothing that could be read as HTML or a template goes in."""
    assert page_with_icon(PAGE, icon) is None


@pytest.mark.parametrize(
    "page",
    [
        PAGE.replace('<link rel="icon" href="/static/icons/favicon.ico">', ""),
        PAGE.replace(
            '<link rel="icon" href="/static/icons/favicon.ico">',
            '<link rel="icon" href="/a.ico"><link rel="icon" href="/b.png">',
        ),
        PAGE.replace(
            '<link rel="icon" href="/static/icons/favicon.ico">', '<link rel="icon">'
        ),
    ],
    ids=["no-icon", "two-icons", "no-href"],
)
def test_a_page_it_does_not_know_stays(page: str) -> None:
    """Test a page with icon links other than Spook knows is left alone."""
    assert page_with_icon(page, ICON) is None


def test_the_home_screen_icon_is_optional() -> None:
    """Test a page without a home screen or mask icon still gets the tab's."""
    page = PAGE.replace(
        '<link rel="apple-touch-icon" href="/static/icons/favicon-apple-180x180.png">',
        "",
    ).replace(
        '<link rel="mask-icon" href="/static/icons/mask-icon.svg" color="#18bcf2">',
        "",
    )

    assert page_with_icon(page, ICON) == page.replace(
        '<link rel="icon" href="/static/icons/favicon.ico">',
        f'<link rel="icon" href="{ICON}" '
        'data-spook-home-assistant-href="/static/icons/favicon.ico" '
        f'data-spook-href="{ICON}">',
    )


@pytest.mark.usefixtures("frontend_files")
async def test_the_served_page_follows_the_icon(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test the page has the icon from the next load on, and loses it again."""
    index = await _set_up_frontend(hass, {})
    entry = await set_up_spook()
    home_assistant = await _page(hass_client)
    assert home_assistant == _served()
    home_assistant_template = index._template_cache  # noqa: SLF001
    assert home_assistant_template is not None

    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})
    assert await _page(hass_client) == _served(f"/api/image/serve/{image_id}/256x256")

    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: None})
    assert await _page(hass_client) == home_assistant
    assert index._template_cache is home_assistant_template  # noqa: SLF001

    # Another icon (a cleared one is deleted), and Spook unloads: Home
    # Assistant's own template is back, the very one.
    other_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: other_id})
    assert await _page(hass_client) == _served(f"/api/image/serve/{other_id}/256x256")
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert await _page(hass_client) == home_assistant
    assert index._template_cache is home_assistant_template  # noqa: SLF001


@pytest.mark.usefixtures("frontend_files")
async def test_an_icon_set_before_the_start_is_served(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test Spook starting with an icon set serves it straight away."""
    await _set_up_frontend(hass, {})
    entry = await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})
    assert await hass.config_entries.async_unload(entry.entry_id)

    assert await hass.config_entries.async_setup(entry.entry_id)

    assert await _page(hass_client) == _served(f"/api/image/serve/{image_id}/256x256")


async def test_a_development_frontend_stays(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
    frontend_files: Path,
) -> None:
    """Test the page of a development checkout of the frontend is left alone.

    Home Assistant reads that one again for every page, so a change to it
    shows. Spook putting a template in place would stop that.
    """
    index = await _set_up_frontend(
        hass, {"development_repo": str(frontend_files.parent)}
    )
    await set_up_spook()

    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert await _page(hass_client) == _served()
    assert index._template_cache is None  # noqa: SLF001


@pytest.mark.usefixtures("frontend_files")
async def test_a_template_of_somebody_else_stays(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test a template put in place before Spook is never replaced."""
    index = await _set_up_frontend(hass, {})
    theirs = jinja2.Template("<html>Somebody else's</html>")
    index._template_cache = theirs  # noqa: SLF001
    await set_up_spook()

    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert index._template_cache is theirs  # noqa: SLF001
    assert await _page(hass_client) == "<html>Somebody else's</html>"


@pytest.mark.usefixtures("frontend_files")
async def test_a_template_put_in_place_after_spook_stays(
    hass: HomeAssistant,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test Spook never puts its own back over one somebody put after it."""
    index = await _set_up_frontend(hass, {})
    entry = await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    theirs = jinja2.Template("<html>Somebody else's</html>")
    index._template_cache = theirs  # noqa: SLF001

    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: None})
    assert index._template_cache is theirs  # noqa: SLF001

    # Another one: the one cleared is deleted.
    other_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: other_id})
    assert index._template_cache is theirs  # noqa: SLF001

    assert await hass.config_entries.async_unload(entry.entry_id)
    assert index._template_cache is theirs  # noqa: SLF001


async def test_a_page_from_another_file_stays(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
    frontend_files: Path,
) -> None:
    """Test Spook does nothing when the file is not what Home Assistant serves.

    Like a frontend that changed on disk after Home Assistant read it.
    """
    await _set_up_frontend(hass, {})
    home_assistant = await _page(hass_client)
    (frontend_files / "index.html").write_text(
        PAGE.replace("<title>", "<title>Changed "), encoding="utf8"
    )
    await set_up_spook()

    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert await _page(hass_client) == home_assistant


@pytest.mark.usefixtures("frontend_files")
async def test_a_failure_while_looking_leaves_the_page(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test Spook sets up fine when it cannot find out how the page is made.

    The manifest still gets the icon: only Safari misses out.
    """
    await _set_up_frontend(hass, {})
    with patch.object(
        index_page, "_read_page", side_effect=OSError("Permission denied")
    ):
        await set_up_spook()

    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert await _page(hass_client) == _served()
    assert MANIFEST_JSON["icons"][0]["src"] == f"/api/image/serve/{image_id}/256x256"
    assert "Spook could not find out how Home Assistant serves its page" in (
        caplog.text
    )


@pytest.mark.usefixtures("frontend_files")
async def test_a_failure_while_changing_leaves_the_page(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a failure to make Spook's page serves Home Assistant's own."""
    await _set_up_frontend(hass, {})
    await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    other_id = await upload()
    caplog.set_level(logging.WARNING)
    with patch.object(index_page.jinja2, "Template", side_effect=RuntimeError("Boo")):
        async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: other_id})

    # Not the icon before either: Home Assistant's own.
    assert await _page(hass_client) == _served()
    assert "Spook could not put its browser tab icon in the page" in caplog.text
    # The manifest carries on.
    assert MANIFEST_JSON["icons"][0]["src"] == f"/api/image/serve/{other_id}/256x256"


async def test_no_frontend_no_page(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test Spook without Home Assistant's frontend set up only does the manifest."""
    await set_up_spook()
    image_id = await upload()

    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert MANIFEST_JSON["icons"][0]["src"] == f"/api/image/serve/{image_id}/256x256"
