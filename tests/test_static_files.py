"""Tests for serving the files Spook's frontends are built into."""

from __future__ import annotations

from http import HTTPStatus
import logging
from typing import TYPE_CHECKING

from aiohttp import hdrs, web
import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import CoreState
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook import static_files
from custom_components.spook.const import DOMAIN
from custom_components.spook.static_files import STATIC_URL, THEME_PICTURES_URL

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

BUNDLE = f"{STATIC_URL}/dashboard/spook.js"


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


@pytest.fixture(name="static_path")
def fixture_static_path() -> Path:
    """Return where Spook looks for its built files in this test, not built yet.

    Not the checkout's: `no_built_frontends` in the conftest points it at a
    directory of the test's own.
    """
    return static_files.STATIC_PATH


def _build(static_path: Path) -> None:
    """Put a dashboard bundle where a build puts it."""
    (static_path / "dashboard").mkdir(parents=True)
    (static_path / "dashboard" / "spook.js").write_text("// Boo!\n")


@pytest.fixture(name="set_up_spook")
async def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    skip_dependency_setup: None,
) -> MockConfigEntry:
    """Have Spook ready to set up as a config entry, with only what serving needs.

    The repairs, actions and platforms stay out: setting them up takes long,
    and serving files does not care whether they are there.
    """
    _ = skip_dependency_setup

    # With dependencies skipped, there would be no web server to serve from,
    # and no frontend to hand the dashboard bundle to. The frontend's files
    # are not installed for the tests, so it gets an empty development
    # checkout.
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


def _directories_served(hass: HomeAssistant) -> int:
    """Count how often Home Assistant serves the directory of Spook's files."""
    return sum(
        1
        for resource in hass.http.app.router.resources()
        if isinstance(resource, web.StaticResource) and resource.canonical == STATIC_URL
    )


async def test_the_built_files_are_served(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a built bundle is served, to anyone, with cache headers.

    No login: a browser loads the files of a page before it has one, the
    way it loads the frontend's own.
    """
    _build(static_path)

    await _set_up(hass, set_up_spook)

    response = await (await hass_client_no_auth()).get(BUNDLE)
    assert response.status == HTTPStatus.OK
    assert await response.text() == "// Boo!\n"
    assert "max-age" in response.headers[hdrs.CACHE_CONTROL]


async def test_nothing_is_served_without_a_build(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    caplog: pytest.LogCaptureFixture,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a checkout without a build sets up as a backend, and says so once.

    Only at debug level: a checkout that nobody built is how most people
    who run Spook from git have it, and not something to fix.
    """
    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        await _set_up(hass, set_up_spook)

    assert _directories_served(hass) == 0
    response = await (await hass_client_no_auth()).get(BUNDLE)
    assert response.status == HTTPStatus.NOT_FOUND

    # The dashboard bundle says on its own that it is not there. This is
    # about the directory that is not served.
    messages = [
        record
        for record in caplog.records
        if record.name.startswith("custom_components.spook")
        and record.module == "static_files"
        and str(static_path) in record.getMessage()
    ]
    assert len(messages) == 1
    assert messages[0].levelno == logging.DEBUG


async def test_a_reload_serves_the_files_once(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a reload of Spook does not add a second route for its files.

    aiohttp takes the same path twice without a word, and keeps answering
    from the first. Each reload would leave one more behind.
    """
    _build(static_path)
    await _set_up(hass, set_up_spook)

    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    assert _directories_served(hass) == 1
    response = await (await hass_client_no_auth()).get(BUNDLE)
    assert response.status == HTTPStatus.OK


async def test_a_reload_serves_what_was_built_since(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test a build made while Spook runs is served after a reload of Spook.

    That is how working on a frontend goes: start Home Assistant, build,
    reload. A restart is not needed.
    """
    await _set_up(hass, set_up_spook)
    _build(static_path)

    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    response = await (await hass_client_no_auth()).get(BUNDLE)
    assert response.status == HTTPStatus.OK


@pytest.mark.parametrize(
    "asked_and_sent",
    [
        ("gzip, deflate, br, zstd", "br", b"brotli"),
        ("gzip, deflate", "gzip", b"gzip"),
        ("identity", None, b"// Boo!\n"),
    ],
    ids=["brotli", "gzip only", "neither"],
)
async def test_a_compressed_file_is_sent_when_the_browser_takes_it(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    static_path: Path,
    set_up_spook: MockConfigEntry,
    asked_and_sent: tuple[str, str | None, bytes],
) -> None:
    """Test the file a build compressed is sent when the browser asks for it.

    Home Assistant compresses nothing it serves from a static path. It only
    sends a `.br` or `.gz` that sits next to the file. Browsers ask for
    Brotli over HTTPS only, so plain `http://` gets the gzip one.

    Not decompressed on the way in, so the bytes say which file was sent.
    """
    accept_encoding, content_encoding, body = asked_and_sent
    _build(static_path)
    (static_path / "dashboard" / "spook.js.br").write_bytes(b"brotli")
    (static_path / "dashboard" / "spook.js.gz").write_bytes(b"gzip")

    await _set_up(hass, set_up_spook)

    response = await (await hass_client_no_auth()).get(
        BUNDLE,
        headers={hdrs.ACCEPT_ENCODING: accept_encoding},
        auto_decompress=False,
    )
    assert response.status == HTTPStatus.OK
    assert response.headers.get(hdrs.CONTENT_ENCODING) == content_encoding
    assert response.content_type == "text/javascript"
    assert await response.read() == body


async def test_theme_pictures_are_served_without_a_build(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    set_up_spook: MockConfigEntry,
) -> None:
    """Test the pictures of the themes are served, built or not, once.

    They are part of the repository: a theme that names one gets it from a
    checkout nobody built too. A reload adds no second route for them.
    """
    await _set_up(hass, set_up_spook)
    assert await hass.config_entries.async_reload(set_up_spook.entry_id)
    await hass.async_block_till_done()

    response = await (await hass_client_no_auth()).get(
        f"{THEME_PICTURES_URL}/halloween.svg"
    )
    assert response.status == HTTPStatus.OK
    assert response.content_type == "image/svg+xml"
    assert "max-age" in response.headers[hdrs.CACHE_CONTROL]
    assert (
        sum(
            1
            for resource in hass.http.app.router.resources()
            if isinstance(resource, web.StaticResource)
            and resource.canonical == THEME_PICTURES_URL
        )
        == 1
    )
