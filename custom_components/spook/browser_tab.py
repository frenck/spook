"""Spook - Your homie. Your own name and icon for Home Assistant in a browser.

For somebody with several Home Assistants in as many tabs, or a tablet on
the wall that should say which one it is. Set on the Settings page of
Spook's panel.

Two halves. This one is the web app manifest: the name and the icon Home
Assistant gets when somebody installs it as an app, or adds it to a home
screen. Home Assistant hands out the manifest as it is at the moment it is
asked, and its service worker never keeps a copy, so a change counts from
the next time a browser asks. No restart.

The other half is the tab of a page that is open, which the dashboard
bundle looks after (`frontend/dashboard/src/browser-tab.ts`). That is the
title and the icon in the document's head, nothing else: the sidebar, the
login page and the moment before the bundle loads keep Home Assistant's own.

The icon is an image uploaded in the panel, into Home Assistant's own
image upload, the one the picture of a person goes through. Home Assistant
serves it without a login, in the sizes an icon needs. It goes through
Spook on the way in, which writes down its ID: the images on that list are
the only ones Spook takes as an icon, and the only ones it ever deletes.
Replaced or cleared, Spook deletes it: nothing piles up.
"""

from __future__ import annotations

from contextlib import suppress
from copy import deepcopy
from http import HTTPStatus
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.frontend import MANIFEST_JSON, add_manifest_json_key
from homeassistant.components.http import KEY_HASS, KEY_HASS_USER, HomeAssistantView
from homeassistant.components.image_upload import (
    DOMAIN as IMAGE_UPLOAD_DOMAIN,
    MAX_SIZE as IMAGE_LARGEST,
    ImageStorageCollection,
)
from homeassistant.core import callback
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.collection import CHANGE_REMOVED, ItemNotFound
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN
from .settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    SIGNAL_SETTINGS_CHANGED,
    async_get_settings,
    async_read_settings,
)

if TYPE_CHECKING:
    from aiohttp import web

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from .settings import Settings

#: Where the panel uploads an icon: Spook hands it to Home Assistant's own
#: image upload, and writes its ID down before it answers.
ICON_UPLOAD_URL: Final = "/api/spook/browser_tab/icon"

# Set once Spook was set up in this run of Home Assistant. A reload is not a
# start: a panel can have an icon uploaded that it did not set yet.
_DATA_SET_UP_BEFORE: HassKey[bool] = HassKey(f"{DOMAIN}_browser_tab_set_up_before")

#: The square sizes Home Assistant's image upload serves a smaller copy of
#: an image in. The panel takes a square image of at least the biggest, so
#: each copy is exactly the size the manifest says.
ICON_SIZES: Final = (256, 512)

# The keys of the manifest Spook changes. `id` stays what it is: it is how a
# browser knows an installed app is still the same one.
_NAME: Final = "name"
_SHORT_NAME: Final = "short_name"
_ICONS: Final = "icons"


def icon_url(image_id: str, size: int) -> str:
    """Return where Home Assistant serves an uploaded image, at a size.

    Without logging in, the way a browser fetches a tab icon and the icons
    of the manifest. The ID is 32 random characters, nothing to guess.
    """
    return f"/api/image/serve/{image_id}/{size}x{size}"


@callback
def _async_images(hass: HomeAssistant) -> ImageStorageCollection | None:
    """Return Home Assistant's uploaded images.

    Spook depends on the image upload, so it is there. Only a Spook set up
    without its dependencies, like in a test, finds nothing.
    """
    return hass.data.get(IMAGE_UPLOAD_DOMAIN)


@callback
def async_icon_image(hass: HomeAssistant, image_id: str) -> dict[str, Any] | None:
    """Return the uploaded image, if it is one Spook uploaded as an icon."""
    if (
        image_id not in async_get_settings(hass).icon_uploads
        or (images := _async_images(hass)) is None
    ):
        return None

    return images.data.get(image_id)


async def _async_delete_icon(
    hass: HomeAssistant, settings: Settings, image_id: str
) -> None:
    """Delete an image Spook uploaded as an icon, and forget it."""
    if (images := _async_images(hass)) is not None:
        # Deleted meanwhile, like in the media browser. Or its folder went
        # missing: Home Assistant lets go of the image first, and then trips
        # over the folder. Either way, it is gone.
        with suppress(ItemNotFound, FileNotFoundError):
            await images.async_delete_item(image_id)

    settings.async_forget_icon_upload(image_id)


async def _async_delete_unset_icons(hass: HomeAssistant, settings: Settings) -> None:
    """Delete every icon Spook uploaded, but the one that is set.

    One that never got set because setting it failed, or one left by a
    Spook that stopped halfway: an icon nobody sees is a file nobody needs.
    """
    for image_id in sorted(settings.icon_uploads):
        # Set meanwhile, while the one before was deleted.
        if image_id == settings.text(BROWSER_TAB_ICON):
            continue

        await _async_delete_icon(hass, settings, image_id)


async def _async_delete_replaced_icon(
    hass: HomeAssistant, settings: Settings, image_id: str | None
) -> None:
    """Delete the icon that was replaced or cleared, and only that one.

    Not every other upload of the panel: another panel can have one up that
    it is about to set. Set again meanwhile, it stays.
    """
    if (
        image_id is None
        or settings.text(BROWSER_TAB_ICON) == image_id
        or image_id not in settings.icon_uploads
    ):
        return

    await _async_delete_icon(hass, settings, image_id)


async def async_remove_browser_tab_icons(hass: HomeAssistant) -> None:
    """Delete every icon Spook uploaded, for Spook being removed.

    Before its settings go: they are what says which images are Spook's.
    """
    settings = await async_read_settings(hass)
    for image_id in sorted(settings.icon_uploads):
        await _async_delete_icon(hass, settings, image_id)


class IconUploadView(HomeAssistantView):
    """Upload an icon for the browser tab, and write down that it is Spook's.

    Home Assistant's own image upload does the work: Spook only writes down
    the ID, before it answers. Nothing can come between: no image of Spook
    that Spook does not know of, and no image Spook takes for its own that
    somebody else uploaded.
    """

    url = ICON_UPLOAD_URL
    name = "api:spook:browser_tab:icon"

    async def post(self, request: web.Request) -> web.Response:
        """Upload the image, and answer with what Home Assistant kept."""
        # Setting the icon is for administrators only, so uploading it is too.
        if not request[KEY_HASS_USER].is_admin:
            raise Unauthorized

        hass = request.app[KEY_HASS]
        settings = async_get_settings(hass)
        # Spook removed: there is nowhere to write it down.
        if (images := _async_images(hass)) is None or not settings.is_written_down:
            return self.json_message(
                "Spook is not set up", HTTPStatus.SERVICE_UNAVAILABLE
            )

        # As big as Home Assistant's own image upload takes, set the way it
        # sets it.
        # pylint: disable-next=protected-access
        request._client_max_size = IMAGE_LARGEST  # noqa: SLF001

        image = await images.async_create_item(dict(await request.post()))
        settings.async_add_icon_upload(image["id"])
        return self.json(image)


def _icons(image_id: str, image: dict[str, Any]) -> list[dict[str, str]]:
    """Return the icons of the manifest for one uploaded image."""
    return [
        {
            "src": icon_url(image_id, size),
            "sizes": f"{size}x{size}",
            "type": image["content_type"],
            "purpose": "any",
        }
        for size in ICON_SIZES
    ]


async def _async_tidy_icons(
    hass: HomeAssistant, settings: Settings, *, starting: bool
) -> None:
    """Start from icons that add up, before following any change.

    An icon deleted while Spook was not looking, like in the media browser,
    is not one to show: it would be a broken image in every tab. And an icon
    that is not set is one nobody sees, but only on a start: on a reload, a
    panel can have one uploaded that it is about to set.
    """
    if (images := _async_images(hass)) is None:
        return

    if (icon := settings.text(BROWSER_TAB_ICON)) is not None and async_icon_image(
        hass, icon
    ) is None:
        settings.async_set_texts({BROWSER_TAB_ICON: None})

    # Deleted while Spook was not looking: nothing left to delete.
    for image_id in settings.icon_uploads - set(images.data):
        settings.async_forget_icon_upload(image_id)

    if starting:
        await _async_delete_unset_icons(hass, settings)


async def _async_tidy_icons_and_take_uploads(
    hass: HomeAssistant, settings: Settings
) -> None:
    """Tidy the icons up, and on the first set up of a run, take uploads."""
    starting = not hass.data.get(_DATA_SET_UP_BEFORE, False)
    hass.data[_DATA_SET_UP_BEFORE] = True
    await _async_tidy_icons(hass, settings, starting=starting)

    # Once in a run: Home Assistant cannot take a view back. After tidying,
    # so no upload comes in while unset icons are deleted.
    if starting and hass.http is not None:
        hass.http.register_view(IconUploadView())


@callback
def _async_follow_images(
    settings: Settings, images: ImageStorageCollection
) -> CALLBACK_TYPE:
    """Let go of an icon once its image is deleted elsewhere.

    Like in the media browser. Returns what stops following.
    """

    async def _async_image_changed(
        change_type: str, image_id: str, _image: dict[str, Any]
    ) -> None:
        if change_type != CHANGE_REMOVED:
            return

        settings.async_forget_icon_upload(image_id)
        if image_id == settings.text(BROWSER_TAB_ICON):
            settings.async_set_texts({BROWSER_TAB_ICON: None})

    return images.async_add_listener(_async_image_changed)


async def async_setup_browser_tab(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Put the title and icon somebody set in the manifest, and keep them there.

    Returns what puts Home Assistant's own back, for when Spook unloads.
    """
    settings = async_get_settings(hass)
    images = _async_images(hass)

    # What the manifest says before Spook changes it, to put back when the
    # setting is cleared, or Spook goes. The manifest lives as long as Home
    # Assistant runs, through any reload of Spook.
    original: dict[str, Any] = {
        key: deepcopy(MANIFEST_JSON[key]) for key in (_NAME, _SHORT_NAME, _ICONS)
    }

    await _async_tidy_icons_and_take_uploads(hass, settings)

    # The icon as Spook last saw it, to delete once another replaces it.
    shown_icon = settings.text(BROWSER_TAB_ICON)

    @callback
    def _async_set(key: str, value: Any) -> None:
        """Change one key, only when it changes: every change writes it out."""
        if MANIFEST_JSON[key] != value:
            add_manifest_json_key(key, value)

    @callback
    def _async_follow() -> None:
        """Make the manifest say what is set, or what it said before."""
        nonlocal shown_icon
        title = settings.text(BROWSER_TAB_TITLE)
        icon = settings.text(BROWSER_TAB_ICON)
        image = None if icon is None else async_icon_image(hass, icon)

        _async_set(_NAME, title or original[_NAME])
        _async_set(_SHORT_NAME, title or original[_SHORT_NAME])
        _async_set(
            _ICONS,
            deepcopy(original[_ICONS])
            if icon is None or image is None
            else _icons(icon, image),
        )

        # Replaced or cleared: the old one is not coming back. Asking for it
        # again is uploading it again.
        if icon != shown_icon:
            replaced, shown_icon = shown_icon, icon
            hass.async_create_task(
                _async_delete_replaced_icon(hass, settings, replaced),
                eager_start=True,
            )

    unsubscribe = async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _async_follow)
    stop_following_images = (
        None if images is None else _async_follow_images(settings, images)
    )
    _async_follow()

    @callback
    def _async_unload() -> None:
        """Stop following, and put Home Assistant's own back.

        The icon stays uploaded: it is a setting, and set up again, Spook
        shows it again.
        """
        unsubscribe()
        if stop_following_images is not None:
            stop_following_images()
        for key, value in original.items():
            _async_set(key, value)

    return _async_unload


@callback
def async_describe_browser_tab(hass: HomeAssistant) -> dict[str, Any]:
    """Return what the browser tab shows, the way a tool for assistants says it."""
    settings = async_get_settings(hass)
    icon = settings.text(BROWSER_TAB_ICON)
    return {
        "title": settings.text(BROWSER_TAB_TITLE),
        "icon": None
        if icon is None
        else {"image_id": icon, "url": icon_url(icon, ICON_SIZES[-1])},
    }
