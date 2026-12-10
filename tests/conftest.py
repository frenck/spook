"""Test fixtures for Spook."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from http import HTTPStatus
from io import BytesIO
from itertools import count
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import aiohttp
from PIL import Image
import pytest
from pytest_homeassistant.syrupy import HomeAssistantSnapshotExtension

from homeassistant import config_entries, loader, setup
from homeassistant.components.image_upload import DOMAIN as IMAGE_UPLOAD_DOMAIN
from homeassistant.core import HassJobType, get_hassjob_callable_job_type
from homeassistant.helpers import dispatcher, translation
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.frontend import static_files
from custom_components.spook.frontend.browser_tab import ICON_UPLOAD_URL
from custom_components.spook.const import DOMAIN

from . import registry_reads

if TYPE_CHECKING:
    from collections.abc import Coroutine, Iterator
    from pathlib import Path

    from pytest_homeassistant.typing import ClientSessionGenerator
    from syrupy.assertion import SnapshotAssertion

    from homeassistant.core import HomeAssistant
    from homeassistant.loader import Integration


def pytest_configure() -> None:
    """Note what the looks of the repairs read of the entity registry."""
    registry_reads.install()


@pytest.fixture(autouse=True)
def entity_registry_reads_declared() -> Iterator[None]:
    """Fail a test in which a repair read a field it does not declare.

    That repair gets no look when the field changes. See `registry_reads`.
    """
    registry_reads.undeclared.clear()
    yield
    assert not registry_reads.undeclared, (
        "A repair read entity registry fields it does not declare in "
        "`inspect_entity_registry_fields`: "
        + ", ".join(
            f"{repair} read {field} at {where}"
            for repair, field, where in sorted(set(registry_reads.undeclared))
        )
    )


@pytest.fixture(autouse=True)
def dispatcher_listeners_are_callbacks(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[list[str]]:
    """Fail a test in which a signal reached a listener that is no callback.

    The dispatcher runs a plain function, like `ticks.append`, in the
    executor: it is heard a moment later, from another thread, and a test
    that counts it counts what it happened to catch. Connect it with
    `listen` of `dispatcher_helpers`, or decorate it with `@callback`.

    Yields the listeners noted, for the test of this guard.
    """
    plain: list[str] = []
    # A private name of Home Assistant's dispatcher. Gone or renamed, this
    # guard would check nothing: better every test fails and says so.
    generate_job = getattr(dispatcher, "_generate_job", None)
    if generate_job is None:
        pytest.fail(
            "Home Assistant's dispatcher has no `_generate_job` anymore: "
            "the guard on plain listeners in tests/conftest.py checks "
            "nothing until it follows where the dispatcher makes its jobs now"
        )

    def _generate_job_of_a_callback(signal: Any, target: Any) -> Any:
        """Note a listener the dispatcher would run in the executor."""
        if get_hassjob_callable_job_type(target) is HassJobType.Executor:
            plain.append(f"{target!r} on {signal}")
        return generate_job(signal, target)

    monkeypatch.setattr(dispatcher, "_generate_job", _generate_job_of_a_callback)
    yield plain
    assert not plain, "Signals reached listeners that are no callback: " + ", ".join(
        sorted(set(plain))
    )


@pytest.fixture(autouse=True)
def allow_unreleased_spook(monkeypatch: pytest.MonkeyPatch) -> None:
    """Allow loading the local unreleased Spook checkout in Home Assistant tests."""
    monkeypatch.delitem(loader.BLOCKED_CUSTOM_INTEGRATIONS, "spook", raising=False)


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(request: pytest.FixtureRequest) -> None:
    """Enable custom integrations in Home Assistant tests.

    Only in the tests that start a Home Assistant. Asking for it in every
    test would start one for a test that only reads a file, and there are
    thousands of those.
    """
    if "hass" in request.fixturenames:
        request.getfixturevalue("enable_custom_integrations")


_STATIC_DIRECTORIES = count()


@pytest.fixture(autouse=True)
def no_built_frontends(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Keep the frontends built in this checkout out of the tests.

    Whether somebody ran `npm run build` before the tests must not change
    what they find. A test about serving them builds its own.

    Each test gets a directory nobody made yet, and a test that builds
    makes it. Not `tmp_path`: that makes a directory for every test, and
    almost none of them build anything.
    """
    directory = tmp_path_factory.getbasetemp() / f"static-{next(_STATIC_DIRECTORIES)}"
    monkeypatch.setattr(static_files, "STATIC_PATH", directory)


@pytest.fixture(autouse=True)
def no_listening_discovery(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep a whole Spook set up in a test from listening on the network.

    Discovery is on unless somebody switched it off, so setting Spook up
    starts it: sockets, and a zeroconf browser of its own. The tests about
    discovery set it up themselves, with listeners that hear what the test
    says.
    """

    async def _async_setup_no_discovery(
        _hass: HomeAssistant,
    ) -> Callable[[], Coroutine[Any, Any, None]]:
        """Set up no discovery."""

        async def _async_unload() -> None:
            """Stop nothing."""

        return _async_unload

    monkeypatch.setattr(spook, "async_setup_discovery", _async_setup_no_discovery)


@pytest.fixture
def skip_dependency_setup(monkeypatch: pytest.MonkeyPatch) -> None:
    """Skip dependency setup for focused Spook config entry unit tests."""

    async def async_process_deps_reqs_noop(
        hass: HomeAssistant,
        config: dict[str, object],
        integration: Integration,
    ) -> None:
        """Skip dependency and requirement setup."""
        _ = hass, config, integration

    monkeypatch.setattr(
        config_entries,
        "async_process_deps_reqs",
        async_process_deps_reqs_noop,
    )
    monkeypatch.setattr(
        setup,
        "async_process_deps_reqs",
        async_process_deps_reqs_noop,
    )


@pytest.fixture
def snapshot(snapshot: SnapshotAssertion) -> SnapshotAssertion:  # pylint: disable=redefined-outer-name
    """Use the Home Assistant snapshot extension."""
    return snapshot.use_extension(HomeAssistantSnapshotExtension)


@pytest.fixture
async def spook_translations(hass: HomeAssistant) -> None:
    """Load Spook's translations, the way Home Assistant does setting Spook up.

    A translated error takes its message from them, and only from those of an
    integration Home Assistant counts as loaded. Without both, the message is
    only its translation key, and a test cannot tell what people read.
    """
    await translation.async_load_integrations(hass, {DOMAIN})
    hass.config.components.add(DOMAIN)


@pytest.fixture(scope="session")
def private_config_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Give each test process its own directory for sub-integration links."""
    return tmp_path_factory.mktemp("config")


@pytest.fixture
def hass_config_dir(private_config_dir: Path) -> str:  # pylint: disable=redefined-outer-name
    """Give Home Assistant the config dir of this test process."""
    return str(private_config_dir)


#: Uploads an image and returns the ID Home Assistant keeps it under. The
#: way the panel does, through Spook, unless told otherwise.
type Upload = Callable[..., Awaitable[str]]


def png(width: int = 512, height: int = 512) -> bytes:
    """Return a PNG, by default square and 512 pixels: the smallest Spook takes."""
    with BytesIO() as file:
        Image.new("RGB", (width, height), "purple").save(file, format="PNG")
        return file.getvalue()


@pytest.fixture
async def upload(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    tmp_path: Path,
) -> Upload:
    """Return what uploads an image, the way the panel does.

    Home Assistant's own image upload is set up the way it is next to Spook,
    with its images in a folder of the test. Through Spook, which only takes
    one once Spook is set up. Or with `through_spook=False` straight into
    Home Assistant's, like the picture of a person.
    """
    assert await async_setup_component(hass, "http", {})
    with patch.object(hass.config, "path", return_value=str(tmp_path)):
        assert await async_setup_component(hass, IMAGE_UPLOAD_DOMAIN, {})
    client = await hass_client()

    async def _upload(
        *, through_spook: bool = True, name: str = "spook-browser-tab-icon"
    ) -> str:
        form = aiohttp.FormData()
        form.add_field("file", png(), filename=name, content_type="image/png")
        url = ICON_UPLOAD_URL if through_spook else "/api/image/upload"
        response = await client.post(url, data=form)
        assert response.status == HTTPStatus.OK
        return str((await response.json())["id"])

    return _upload
