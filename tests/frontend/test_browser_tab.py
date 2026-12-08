"""Tests for the title and icon of Home Assistant in the web app manifest."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import timedelta
from http import HTTPStatus
from io import BytesIO
import shutil
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import aiohttp
from PIL import ExifTags, Image, ImageCms, PngImagePlugin
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.frontend import MANIFEST_JSON
from homeassistant.components.image_upload import (
    DOMAIN as IMAGE_UPLOAD_DOMAIN,
    MAX_SIZE as IMAGE_LARGEST,
)
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.frontend.browser_tab import ICON_UPLOAD_URL
from custom_components.spook.const import DOMAIN
from custom_components.spook.base.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    STORAGE_KEY,
    async_get_settings,
    async_setup_settings,
)

from tests.bare_spook_helpers import bare_spook
from tests.conftest import png

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Generator
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import ClientSessionGenerator, WebSocketGenerator

    from homeassistant.core import HomeAssistant

    from tests.conftest import Upload

_KEYS = ("name", "short_name", "icons")


def _images(hass: HomeAssistant) -> dict[str, Any]:
    """Return every uploaded image Home Assistant holds, by ID."""
    return dict(hass.data[IMAGE_UPLOAD_DOMAIN].data)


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


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay of the settings pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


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


async def test_an_uploaded_icon_is_the_icon_of_the_app(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test an icon replaces Home Assistant's, in both sizes it is served in."""
    own = _home_assistant_own()
    await set_up_spook()
    image_id = await upload()

    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert MANIFEST_JSON["icons"] == [
        {
            "src": f"/api/image/serve/{image_id}/256x256",
            "sizes": "256x256",
            "type": "image/png",
            "purpose": "any",
        },
        {
            "src": f"/api/image/serve/{image_id}/512x512",
            "sizes": "512x512",
            "type": "image/png",
            "purpose": "any",
        },
    ]
    assert MANIFEST_JSON["name"] == own["name"]


async def test_a_replaced_icon_is_deleted(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test the icon another replaces leaves no image behind."""
    await set_up_spook()
    settings = async_get_settings(hass)
    first = await upload()
    settings.async_set_texts({BROWSER_TAB_ICON: first})

    second = await upload()
    settings.async_set_texts({BROWSER_TAB_ICON: second})
    await hass.async_block_till_done()

    assert set(_images(hass)) == {second}
    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{second}/")


@pytest.mark.parametrize("replacement", ["another", None])
async def test_a_replaced_icon_goes_only_once_the_replacement_is_on_disk(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
    upload: Upload,
    replacement: str | None,
) -> None:
    """Test the settings on disk never point at an icon already deleted.

    The settings wait a moment before they are written down. Home Assistant
    stopping in that moment would start with the old icon set, its files
    gone, and a broken image in every tab.
    """
    await set_up_spook()
    settings = async_get_settings(hass)
    first = await upload()
    settings.async_set_texts({BROWSER_TAB_ICON: first})
    await hass.async_block_till_done()
    second = await upload() if replacement else None

    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    delete = images.async_delete_item
    # What the settings on disk say is set, each time an image is deleted.
    on_disk: list[str | None] = []

    async def _delete(image_id: str) -> None:
        if STORAGE_KEY not in hass_storage:
            on_disk.append("nothing on disk")
        else:
            on_disk.append(hass_storage[STORAGE_KEY]["data"].get(BROWSER_TAB_ICON))
        await delete(image_id)

    with patch.object(images, "async_delete_item", _delete):
        settings.async_set_texts({BROWSER_TAB_ICON: second})
        await hass.async_block_till_done()

    assert on_disk == [second]
    assert first not in _images(hass)


async def test_an_upload_not_set_yet_stays_while_another_icon_changes(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test a change of the icon deletes the old one, not another's upload.

    Two panels upload an icon each, then save it. The first save must not
    take the second panel's upload, which is not set yet.
    """
    await set_up_spook()
    settings = async_get_settings(hass)
    shown = await upload()
    settings.async_set_texts({BROWSER_TAB_ICON: shown})
    await hass.async_block_till_done()

    first = await upload()
    second = await upload()
    settings.async_set_texts({BROWSER_TAB_ICON: first})
    await hass.async_block_till_done()

    assert set(_images(hass)) == {first, second}

    settings.async_set_texts({BROWSER_TAB_ICON: second})
    await hass.async_block_till_done()

    assert set(_images(hass)) == {second}
    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{second}/")


async def test_clearing_puts_home_assistant_own_back(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test a title and icon set and then cleared leave nothing behind."""
    own = _home_assistant_own()
    await set_up_spook()
    settings = async_get_settings(hass)
    settings.async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: await upload()}
    )

    settings.async_set_texts({BROWSER_TAB_TITLE: None, BROWSER_TAB_ICON: "  "})
    await hass.async_block_till_done()

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own
    assert not _images(hass)


async def test_an_image_of_somebody_else_is_never_deleted(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test only an image Spook uploaded is ever deleted.

    Like the picture of a person, uploaded straight into Home Assistant.
    Even under the name the panel gives an icon: a name is no proof, anybody
    can give an image one, and Home Assistant lets it change. Not taken as
    an icon, not deleted on a start, and not deleted once it is replaced.
    """
    own = _home_assistant_own()
    picture = await upload(through_spook=False)
    await set_up_spook()
    settings = async_get_settings(hass)

    # Straight into the settings, past the websocket that refuses it.
    settings.async_set_texts({BROWSER_TAB_ICON: picture})
    assert MANIFEST_JSON["icons"] == own["icons"]

    settings.async_set_texts({BROWSER_TAB_ICON: None})
    await hass.async_block_till_done()

    assert set(_images(hass)) == {picture}


async def _left_over(hass: HomeAssistant, upload: Upload) -> str:
    """Return an icon Spook uploaded in an earlier run, and never set.

    Like when setting it failed. Spook's view only takes an upload once
    Spook is set up, so this one goes in the way the earlier run left it:
    an image, and its ID on Spook's list.
    """
    await async_setup_settings(hass)
    image_id = await upload(through_spook=False)
    async_get_settings(hass).async_add_icon_upload(image_id)
    return image_id


async def test_an_icon_left_unset_is_deleted_on_a_start(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test an icon uploaded but never set, like when setting it failed, goes."""
    left_over = await _left_over(hass, upload)
    picture = await upload(through_spook=False)

    await set_up_spook()

    assert set(_images(hass)) == {picture}
    assert left_over not in async_get_settings(hass).icon_uploads


async def test_a_reload_keeps_an_upload_not_set_yet(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test a reload between an upload and setting it leaves the upload be.

    A reload is not a start: the panel that uploaded it is about to set it.
    """
    entry = await set_up_spook()
    image_id = await upload()

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert set(_images(hass)) == {image_id}

    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "spook/settings/update", BROWSER_TAB_ICON: image_id}
    )
    assert (await client.receive_json())["success"]
    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{image_id}/")


async def test_an_icon_cleared_as_soon_as_it_can_be_is_deleted(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test an icon cleared the moment the commands are back is still deleted.

    On a reload, the panel can clear it before Spook is done setting up.
    Spook follows the icon before anything can change it.
    """
    entry = await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})
    set_up_commands = spook.async_setup_websocket_commands

    async def _set_up_commands_and_clear(hass: HomeAssistant) -> Any:
        unload = await set_up_commands(hass)
        async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: None})
        return unload

    monkeypatch.setattr(
        spook, "async_setup_websocket_commands", _set_up_commands_and_clear
    )

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


async def test_an_icon_set_while_a_start_tidies_up_stays(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test an icon set while the one before it is deleted is not deleted next.

    A start deletes the icons that are not set, one after the other. Each
    takes a moment, and in that moment a panel can set the next one.
    """
    first, second = sorted([await _left_over(hass, upload) for _ in range(2)])
    settings = async_get_settings(hass)
    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    delete = images.async_delete_item

    async def _delete_while_the_panel_sets_one(image_id: str) -> None:
        if image_id == first:
            settings.async_set_texts({BROWSER_TAB_ICON: second})
        await delete(image_id)

    monkeypatch.setattr(images, "async_delete_item", _delete_while_the_panel_sets_one)

    await set_up_spook()

    assert set(_images(hass)) == {second}
    assert settings.text(BROWSER_TAB_ICON) == second
    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{second}/")


async def test_an_icon_deleted_while_a_start_tidies_up_is_let_go(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test an icon deleted elsewhere while a start tidies up is not shown.

    Spook only follows the images once it is done tidying. What is set is
    checked once more after that, not only before.
    """
    own = _home_assistant_own()
    chosen, left_over = await _left_over(hass, upload), await _left_over(hass, upload)
    settings = async_get_settings(hass)
    settings.async_set_texts({BROWSER_TAB_ICON: chosen})
    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    delete = images.async_delete_item

    async def _delete_while_somebody_deletes_the_set_one(image_id: str) -> None:
        if image_id == left_over:
            await delete(chosen)
        await delete(image_id)

    monkeypatch.setattr(
        images, "async_delete_item", _delete_while_somebody_deletes_the_set_one
    )

    await set_up_spook()

    assert not _images(hass)
    assert settings.text(BROWSER_TAB_ICON) is None
    assert not settings.icon_uploads
    assert MANIFEST_JSON["icons"] == own["icons"]


async def test_a_start_that_failed_takes_uploads_once_it_works(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test a first start that fails halfway still takes uploads on the next.

    Home Assistant takes a view only once in a run, so it is the first
    start that works that hands it over, not the first that tried.
    """
    _ = set_up_spook
    left_over = await _left_over(hass, upload)
    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    delete = images.async_delete_item

    async def _delete_failing(_image_id: str) -> None:
        msg = "Disk on fire"
        raise RuntimeError(msg)

    monkeypatch.setattr(images, "async_delete_item", _delete_failing)
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR

    monkeypatch.setattr(images, "async_delete_item", delete)
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    assert left_over not in _images(hass)
    assert await upload() in async_get_settings(hass).icon_uploads


async def test_an_icon_without_its_folder_is_tidied_away(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload, tmp_path: Path
) -> None:
    """Test an icon whose folder is gone is no reason for Spook not to start.

    Home Assistant lets go of the image, and then trips over the folder
    that is not there. Gone is what deleting it was for.
    """
    left_over = await _left_over(hass, upload)
    other = await _left_over(hass, upload)
    shutil.rmtree(tmp_path / left_over)

    entry = await set_up_spook()

    assert entry.state is ConfigEntryState.LOADED
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads
    assert not (tmp_path / other).exists()


async def test_an_icon_deleted_elsewhere_is_let_go(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test an icon deleted in the media browser is no longer set, or shown."""
    own = _home_assistant_own()
    await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    await hass.data[IMAGE_UPLOAD_DOMAIN].async_delete_item(image_id)
    await hass.async_block_till_done()

    assert async_get_settings(hass).text(BROWSER_TAB_ICON) is None
    assert MANIFEST_JSON["icons"] == own["icons"]


async def test_unloading_puts_home_assistant_own_back(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test a Spook that goes takes its title and icon with it.

    And set up again, they come back: they are settings, kept on disk, and
    the icon stays uploaded meanwhile.
    """
    own = _home_assistant_own()
    entry = await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts(
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: image_id}
    )

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own
    assert set(_images(hass)) == {image_id}

    # Changed while Spook is gone, the manifest stays Home Assistant's.
    async_get_settings(hass).async_set_texts({BROWSER_TAB_TITLE: "Cabin"})
    assert MANIFEST_JSON["name"] == "Home Assistant"

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert MANIFEST_JSON["name"] == "Cabin"
    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{image_id}/")


async def test_disabling_spook_keeps_its_icon(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test a disabled Spook puts Home Assistant's own back, and keeps the icon.

    Disabled is not removed: switched on again, the icon is still the setting.
    """
    own = _home_assistant_own()
    entry = await set_up_spook()
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})

    assert await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()

    assert {key: MANIFEST_JSON[key] for key in _KEYS} == own
    assert set(_images(hass)) == {image_id}

    assert await hass.config_entries.async_set_disabled_by(entry.entry_id, None)
    await hass.async_block_till_done()

    assert MANIFEST_JSON["icons"][0]["src"].startswith(f"/api/image/serve/{image_id}/")


async def test_removing_spook_deletes_its_icons(
    hass: HomeAssistant, set_up_spook: Any, upload: Upload
) -> None:
    """Test Spook removed takes its icons along, and nobody else's image.

    The one set, and one uploaded but not set yet.
    """
    entry = await set_up_spook()
    picture = await upload(through_spook=False)
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: await upload()})
    await upload()

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert set(_images(hass)) == {picture}


async def test_removing_spook_without_a_folder_of_an_icon(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
    set_up_spook: Any,
    upload: Upload,
    tmp_path: Path,
) -> None:
    """Test an icon whose folder is gone does not stop Spook being removed.

    Not the icons after it, deleted in the order of their IDs, nor the
    settings after those.
    """
    entry = await set_up_spook()
    gone, kept = sorted([await upload(), await upload()])
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: kept})
    shutil.rmtree(tmp_path / gone)
    # On disk, so that it being gone after says removing took it.
    await _write_it_down(hass, freezer)
    assert STORAGE_KEY in hass_storage

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert not _images(hass)
    assert STORAGE_KEY not in hass_storage


async def test_removing_spook_past_an_icon_it_cannot_delete(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test an icon whose folder cannot be deleted does not stop the removal.

    Home Assistant lets go of the image first, and then the folder refuses
    to go. Spook names the image, and carries on with the rest.
    """
    entry = await set_up_spook()
    stuck, other = sorted([await upload(), await upload()])
    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    delete = images.async_delete_item

    async def _delete_refused(image_id: str) -> None:
        if image_id != stuck:
            await delete(image_id)
            return

        images.data.pop(image_id)
        msg = "Permission denied"
        raise PermissionError(msg)

    monkeypatch.setattr(images, "async_delete_item", _delete_refused)
    await _write_it_down(hass, freezer)
    assert STORAGE_KEY in hass_storage

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert other not in _images(hass)
    assert STORAGE_KEY not in hass_storage
    assert stuck in caplog.text


async def _remove(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Remove Spook."""
    assert await hass.config_entries.async_remove(entry.entry_id)


async def _disable(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Disable Spook."""
    assert await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )


async def _until_it_goes_in(
    response: asyncio.Future[aiohttp.ClientResponse], going_in: asyncio.Event
) -> None:
    """Wait for an upload to reach the image going in, or fail saying why not.

    An upload answered before that, like by a route that is not there, is
    no race at all.
    """
    reached = asyncio.ensure_future(going_in.wait())
    try:
        done, _ = await asyncio.wait(
            {response, reached}, timeout=10, return_when=asyncio.FIRST_COMPLETED
        )
    finally:
        reached.cancel()

    if reached not in done:
        outcome = (
            (response.exception() or response.result().status)
            if response in done
            else "no answer"
        )
        pytest.fail(f"The upload never reached the image going in: {outcome}")


@pytest.mark.parametrize("leave", [_remove, _disable])
async def test_an_upload_that_lands_while_spook_goes_is_deleted(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
    leave: Callable[[HomeAssistant, MockConfigEntry], Awaitable[None]],
) -> None:
    """Test an upload under way when Spook goes leaves no image behind.

    Removing deletes what Spook wrote down. An upload that lands after that
    would be an image nobody knows is Spook's. Disabled, nothing follows
    the icons: one never set would never be deleted.
    """
    _ = upload
    entry = await set_up_spook()
    images = hass.data[IMAGE_UPLOAD_DOMAIN]
    create = images.async_create_item
    going_in = asyncio.Event()
    gone = asyncio.Event()

    async def _create_once_gone(data: dict[str, Any]) -> dict[str, Any]:
        going_in.set()
        await gone.wait()
        return await create(data)

    monkeypatch.setattr(images, "async_create_item", _create_once_gone)
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field("file", png(), filename="icon.png", content_type="image/png")
    # Not a task of Home Assistant: waiting for those would wait for this.
    response = asyncio.ensure_future(client.post(ICON_UPLOAD_URL, data=form))
    try:
        await _until_it_goes_in(response, going_in)

        await leave(hass, entry)
        gone.set()

        assert (await response).status == HTTPStatus.SERVICE_UNAVAILABLE
        assert not _images(hass)
    finally:
        # Never left hanging, also not by an assert that failed.
        gone.set()
        if not response.done():
            response.cancel()


async def test_removing_spook_past_a_step_that_fails(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
    upload: Upload,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a cleanup step that fails does not stop the ones after it.

    Like the sidebar shortcuts, whose file will not go. Home Assistant
    removes the entry all the same, so there is no trying again later.
    """
    entry = await set_up_spook()
    picture = await upload(through_spook=False)
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: await upload()})
    await _write_it_down(hass, freezer)
    assert STORAGE_KEY in hass_storage

    async def _remove_sidebar_shortcuts_refused(_hass: HomeAssistant) -> None:
        msg = "Is a directory"
        raise IsADirectoryError(msg)

    monkeypatch.setattr(
        spook, "async_remove_sidebar_shortcuts", _remove_sidebar_shortcuts_refused
    )

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert set(_images(hass)) == {picture}
    assert STORAGE_KEY not in hass_storage
    assert "_remove_sidebar_shortcuts_refused" in caplog.text


async def test_spook_upload_waits_for_spook_to_be_enabled(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test a disabled Spook takes no upload, and enabled again, it does.

    Nothing follows the icons while Spook is disabled: one uploaded then
    and never set would never be deleted.
    """
    entry = await set_up_spook()
    await _disable(hass, entry)
    await hass.async_block_till_done()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field("file", png(), filename="icon.png", content_type="image/png")

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.SERVICE_UNAVAILABLE
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads

    assert await hass.config_entries.async_set_disabled_by(entry.entry_id, None)
    await hass.async_block_till_done()

    assert await upload() in async_get_settings(hass).icon_uploads


async def test_removing_a_spook_not_loaded_deletes_its_icons(
    hass: HomeAssistant, hass_storage: dict[str, Any], upload: Upload
) -> None:
    """Test Spook removed while it was disabled still knows its icons.

    Disabled before Home Assistant started, so not loaded in this run: what
    it uploaded is only on disk.
    """
    picture = await upload(through_spook=False)
    image_id = await upload(through_spook=False)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            BROWSER_TAB_ICON: image_id,
            "browser_tab_icon_uploads": [image_id],
        },
    }
    entry = MockConfigEntry(domain=DOMAIN, disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert set(_images(hass)) == {picture}


def _stored_spook_icon(hass_storage: dict[str, Any], image_id: str) -> None:
    """Put an icon Spook uploaded on disk only, for a run that never loaded it.

    In Spook's settings, and in Home Assistant's image upload, which nothing
    started in this run.
    """
    hass_storage["image"] = {
        "version": 1,
        "key": "image",
        "data": {
            "items": [
                {
                    "id": image_id,
                    "name": "spook-browser-tab-icon",
                    "content_type": "image/png",
                    "filesize": 1024,
                    "uploaded_at": "2026-12-03T12:00:00+00:00",
                }
            ]
        },
    }
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            BROWSER_TAB_ICON: image_id,
            "browser_tab_icon_uploads": [image_id],
        },
    }


async def test_removing_a_spook_not_loaded_starts_the_image_upload(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Test Spook removed while disabled deletes its icons, image upload or not.

    Disabled before Home Assistant started, so its dependencies did not
    start either: the image upload starts for the removal. The image goes
    from the disk too, not only from the list of uploads.
    """
    image_id = "0123456789abcdef0123456789abcdef"
    _stored_spook_icon(hass_storage, image_id)
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    image_folder = tmp_path / "image" / image_id
    image_folder.mkdir(parents=True)
    (image_folder / "original").write_bytes(png())
    entry = MockConfigEntry(domain=DOMAIN, disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)
    assert IMAGE_UPLOAD_DOMAIN not in hass.config.components

    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()

    assert IMAGE_UPLOAD_DOMAIN in hass.config.components
    assert image_id not in _images(hass)
    assert not image_folder.exists()


async def test_removing_a_spook_says_which_icons_it_could_not_delete(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test icons that cannot be deleted are named, never dropped in silence.

    The settings go all the same: Spook is removed, so is its data. The log
    names every image, which is what anybody needs to delete them by hand.
    """
    image_id = "0123456789abcdef0123456789abcdef"
    _stored_spook_icon(hass_storage, image_id)
    entry = MockConfigEntry(domain=DOMAIN, disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)
    assert STORAGE_KEY in hass_storage

    with patch(
        "custom_components.spook.frontend.browser_tab.async_setup_component",
        return_value=False,
    ):
        assert await hass.config_entries.async_remove(entry.entry_id)
        await hass.async_block_till_done()

    assert f"could not delete its browser tab icons {image_id}" in caplog.text
    assert STORAGE_KEY not in hass_storage


async def test_spook_upload_is_for_administrators(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test somebody who cannot set the icon cannot upload one through Spook."""
    _ = upload
    await set_up_spook()
    client = await hass_client(hass_read_only_access_token)
    form = aiohttp.FormData()
    form.add_field("file", png(), filename="icon.png", content_type="image/png")

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.UNAUTHORIZED
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(("width", "height"), [(256, 256), (512, 640)])
async def test_spook_upload_is_a_square_of_at_least_512_pixels(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    width: int,
    height: int,
) -> None:
    """Test an icon too small, or not square, is refused before it is kept.

    Home Assistant never makes an image bigger, and the manifest says 512.
    """
    await set_up_spook()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field(
        "file", png(width, height), filename="icon.png", content_type="image/png"
    )

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.BAD_REQUEST
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(
    ("over", "status"), [(0, HTTPStatus.OK), (1, HTTPStatus.BAD_REQUEST)]
)
async def test_spook_upload_holds_the_image_to_the_limit(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    over: int,
    status: HTTPStatus,
) -> None:
    """Test an image of exactly the limit goes in, and a byte more does not.

    The limit is on the image, not on the request around it: the form adds
    a few hundred bytes of its own.
    """
    await set_up_spook()
    client = await hass_client()
    image = png()
    # Pillow reads up to the end of the PNG, and leaves what follows be.
    image += bytes(IMAGE_LARGEST - len(image) + over)
    form = aiohttp.FormData()
    form.add_field("file", image, filename="icon.png", content_type="image/png")

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == status
    assert len(_images(hass)) == (status == HTTPStatus.OK)


@pytest.mark.usefixtures("upload")
async def test_spook_upload_refuses_more_pixels_than_pillow_reads(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    monkeypatch: pytest.MonkeyPatch,
    set_up_spook: Any,
) -> None:
    """Test an image with more pixels than Pillow agrees to read is refused.

    With a reason, not a server error. Pillow's limit is lowered here, to
    not make a test image of hundreds of millions of pixels.
    """
    await set_up_spook()
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100_000)
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field("file", png(), filename="icon.png", content_type="image/png")

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.BAD_REQUEST
    assert "pixels" in (await response.json())["message"]
    assert not _images(hass)


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize("file", [None, "not a file"])
async def test_spook_upload_refuses_a_form_without_a_file(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    file: str | None,
) -> None:
    """Test a form without a file in it is refused, not a server error.

    Home Assistant's image upload refuses it, and Home Assistant answers
    that refusal as a bad request.
    """
    await set_up_spook()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field("name", "icon.png")
    if file is not None:
        form.add_field("file", file)

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.BAD_REQUEST
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


def _photo_with_secrets(image_format: str) -> bytes:
    """Return an icon that says more than its pixels, like a phone's photo.

    Where it was taken, in its EXIF, its XMP or a PNG text. Red on its left
    and blue on its right, stored on its side: its camera says to turn it a
    quarter clockwise, which puts the red on top.
    """
    image = Image.new("RGBA" if image_format == "PNG" else "RGB", (512, 512))
    image.paste("red", (0, 0, 256, 512))
    image.paste("blue", (256, 0, 512, 512))
    exif = Image.Exif()
    exif[ExifTags.Base.Orientation] = 6
    exif[ExifTags.Base.ImageDescription] = "secret: the garden shed"
    exif.get_ifd(ExifTags.IFD.GPSInfo)[ExifTags.GPS.GPSLatitudeRef] = "N"
    with BytesIO() as file:
        if image_format == "PNG":
            text = PngImagePlugin.PngInfo()
            text.add_text("Comment", "secret: the garden shed")
            image.save(file, format="PNG", exif=exif, pnginfo=text)
        else:
            image.save(
                file,
                format="JPEG",
                exif=exif,
                xmp=b"<x:xmpmeta>secret: the garden shed</x:xmpmeta>",
            )
        return file.getvalue()


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(
    ("image_format", "content_type"), [("JPEG", "image/jpeg"), ("PNG", "image/png")]
)
async def test_spook_upload_keeps_the_pixels_only(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    image_format: str,
    content_type: str,
) -> None:
    """Test what an image says besides its pixels never goes in.

    Home Assistant serves the image as uploaded to anybody with its ID, and
    the manifest hands that out. Turned the way its camera said, since that
    goes too.
    """
    await set_up_spook()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field(
        "file",
        _photo_with_secrets(image_format),
        filename="icon",
        content_type=content_type,
    )

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.OK
    image_id = (await response.json())["id"]
    original = hass.data[IMAGE_UPLOAD_DOMAIN].image_dir / image_id / "original"
    kept = original.read_bytes()
    assert b"secret" not in kept
    with Image.open(BytesIO(kept)) as image:
        assert image.format == image_format
        assert not image.getexif()
        # Lossy, so not quite red: red the most, then.
        top = image.convert("RGB").getpixel((256, 64))
        assert top.index(max(top)) == 0
        if image_format == "PNG":
            assert image.mode == "RGBA"


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(
    ("image_format", "content_type"), [("JPEG", "image/jpeg"), ("PNG", "image/png")]
)
async def test_spook_upload_keeps_the_color_profile(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    image_format: str,
    content_type: str,
) -> None:
    """Test the color profile stays, so a Display P3 photo keeps its colors.

    It says how to draw the pixels, not where they were taken.
    """
    await set_up_spook()
    client = await hass_client()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    with BytesIO() as file:
        Image.new("RGB", (512, 512), "red").save(
            file, format=image_format, icc_profile=profile
        )
        photo = file.getvalue()
    form = aiohttp.FormData()
    form.add_field("file", photo, filename="icon", content_type=content_type)

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.OK
    image_id = (await response.json())["id"]
    original = hass.data[IMAGE_UPLOAD_DOMAIN].image_dir / image_id / "original"
    with Image.open(original) as image:
        assert image.info.get("icc_profile") == profile


@pytest.mark.usefixtures("upload")
async def test_spook_upload_refuses_what_it_cannot_strip(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
) -> None:
    """Test an image Spook cannot read to the end is refused.

    A JPEG cut off halfway still opens, with its EXIF in front, but its
    pixels do not decode. Home Assistant's image upload would keep it as it
    is, with where the photo was taken.
    """
    await set_up_spook()
    client = await hass_client()
    photo = _photo_with_secrets("JPEG")
    form = aiohttp.FormData()
    form.add_field(
        "file",
        photo[: len(photo) // 2],
        filename="icon.jpg",
        content_type="image/jpeg",
    )

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.BAD_REQUEST
    assert "read" in (await response.json())["message"]
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


def _image_as(image_format: str) -> bytes:
    """Return a square image of 512 pixels, in a format Pillow writes."""
    with BytesIO() as file:
        Image.new("RGB", (512, 512), "purple").save(file, format=image_format)
        return file.getvalue()


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(
    ("image_format", "content_type"),
    [("WEBP", "image/png"), ("JPEG", "image/png"), ("PNG", "image/gif")],
)
async def test_spook_upload_is_the_format_it_says(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    image_format: str,
    content_type: str,
) -> None:
    """Test an image that is not the format its name says is refused.

    The type comes from the browser, which takes it from the name of the
    file. Home Assistant keeps it, and serves the image as that.
    """
    await set_up_spook()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field(
        "file", _image_as(image_format), filename="icon.png", content_type=content_type
    )

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.BAD_REQUEST
    assert not _images(hass)
    assert not async_get_settings(hass).icon_uploads


@pytest.mark.usefixtures("upload")
@pytest.mark.parametrize(
    ("image_format", "content_type"),
    [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("GIF", "image/gif")],
)
async def test_spook_upload_takes_each_format_home_assistant_takes(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    set_up_spook: Any,
    image_format: str,
    content_type: str,
) -> None:
    """Test a PNG, a JPEG and a GIF that say what they are go in."""
    await set_up_spook()
    client = await hass_client()
    form = aiohttp.FormData()
    form.add_field(
        "file", _image_as(image_format), filename="icon", content_type=content_type
    )

    response = await client.post(ICON_UPLOAD_URL, data=form)

    assert response.status == HTTPStatus.OK
    image_id = (await response.json())["id"]
    assert _images(hass)[image_id]["content_type"] == content_type
    assert async_get_settings(hass).icon_uploads == {image_id}


async def test_the_manifest_served_changes_without_a_restart(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    set_up_spook: Any,
    upload: Upload,
    tmp_path: Path,
) -> None:
    """Test the manifest a browser fetches says what was set, right away.

    Fetched without logging in, the way a browser does.
    """
    # The frontend's own files are not installed for the tests, so it gets
    # an empty development checkout. The manifest does not care.
    (tmp_path / "hass_frontend").mkdir(exist_ok=True)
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

    # The icons of the manifest too, each the size it says.
    image_id = await upload()
    async_get_settings(hass).async_set_texts({BROWSER_TAB_ICON: image_id})
    manifest = await (await client.get("/manifest.json")).json(content_type=None)
    assert [(icon["src"], icon["sizes"]) for icon in manifest["icons"]] == [
        (f"/api/image/serve/{image_id}/256x256", "256x256"),
        (f"/api/image/serve/{image_id}/512x512", "512x512"),
    ]
    for icon in manifest["icons"]:
        response = await client.get(icon["src"])
        assert response.status == HTTPStatus.OK
        assert response.content_type == icon["type"]
        with Image.open(BytesIO(await response.read())) as image:
            assert f"{image.width}x{image.height}" == icon["sizes"]
