"""Spook - Your homie. Shared rules for dashboard resources.

Both the repair that finds duplicated resources and the fix flow that clears
them need to agree on what makes two resources the same thing. They live on
opposite sides of an import cycle, so the rule lives here.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.lovelace import DOMAIN as LOVELACE_DOMAIN

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.collection import ChangeListener

# Resources served out of the configuration directory, where the path is the
# file. Anything else is somebody else's server, and a query string there can
# genuinely change what comes back.
_LOCAL_PREFIXES = ("/local/", "/hacsfiles/")

# HACS serves `<config>/www/community` as `/hacsfiles`, and Home Assistant
# serves `<config>/www` as `/local`. So `/local/community/card/card.js` and
# `/hacsfiles/card/card.js` are one file on disk, and listing both loads the
# card twice. Both get the `/hacsfiles/` form in the key: that is the one HACS
# wrote, so most existing keys, and the issue IDs made from them, stay what
# they were. The Marketplace, which replaced HACS, still serves both.
_HACS_PREFIX = "/hacsfiles/"
_HACS_THROUGH_LOCAL_PREFIX = "/local/community/"

# Separates the resource type from what it points at, in the key that decides
# whether two resources are the same one.
_SEPARATOR = "|"


def is_local(url: str) -> bool:
    """Return whether this URL maps to a file Home Assistant serves itself."""
    return url.startswith(_LOCAL_PREFIXES)


def _target(url: str) -> str:
    """Return what a URL points at, ignoring cache busting on local files.

    For a local file the query string is cache busting, so `card.js?v=1` and
    `card.js?v=2` are one file, and the browser loading both is what breaks
    the card. So is a fragment, like `card.js#v2`: the server never sees
    it. For anything else the query can be the difference between two real
    files, so only an exact repeat counts.

    A card installed by HACS can be reached two ways, so `/local/community/`
    is spelled as `/hacsfiles/` here to make both land on one key.
    """
    if not is_local(url):
        return url

    path = url.split("#", 1)[0].split("?", 1)[0]
    if path.startswith(_HACS_THROUGH_LOCAL_PREFIX):
        return _HACS_PREFIX + path.removeprefix(_HACS_THROUGH_LOCAL_PREFIX)
    return path


def group_key(item: dict) -> str:
    """Return what makes two resources the same thing.

    The type is part of it. Home Assistant loads a `module` differently from a
    `css`, so the same URL under two types is two different instructions, not
    a repeat. Clearing one of those would take away something that was meant
    to be there.
    """
    return f"{item.get('type', '')}{_SEPARATOR}{_target(item.get('url', ''))}"


def target_of(key: str) -> str:
    """Return the part of a key worth showing somebody."""
    return key.split(_SEPARATOR, 1)[-1]


def shown_name(key: str, urls: list[str]) -> str:
    """Return the name to show for a duplicated resource.

    The key spells a HACS card as `/hacsfiles/`, which may not be how it is
    listed. When every copy uses one spelling, that spelling is the name, so
    nobody is sent looking for a URL they never wrote down.
    """
    listed = {url.split("?", 1)[0] if is_local(url) else url for url in urls}
    if len(listed) == 1:
        return listed.pop()

    return target_of(key)


def find_duplicates(items: Iterable[dict]) -> dict[str, list[str]]:
    """Return every resource the browser ends up loading twice.

    That takes two different URLs for one file. The same URL listed twice is
    loaded once, whatever the type. The dashboard skips a `js` or `css` URL it
    already loaded, the browser runs a `module` once per URL, and a type the
    dashboard does not know is never loaded at all.

    So only a local file can end up here: behind two cache busters, or listed
    through both `/hacsfiles/` and `/local/community/`. Anything else is keyed
    on its exact URL, and an exact repeat of it is untidy, but harmless.
    """
    seen: dict[str, list[str]] = {}
    for item in items:
        if item.get("url"):
            seen.setdefault(group_key(item), []).append(item["url"])

    return {key: urls for key, urls in seen.items() if len(set(urls)) > 1}


def describe(key: str, urls: list[str]) -> str:
    """Return one line naming a duplicated resource."""
    listed = ", ".join(f"`{url}`" for url in sorted(set(urls)))
    return f"- `{shown_name(key, urls)}`, listed {len(urls)} times: {listed}"


def redundant_item_ids(items: Iterable[dict], key: str) -> list[str]:
    """Return the IDs of the copies to clear, keeping one.

    The one kept is the last, which is the most recently added. For the case
    this exists to clean up, a card updated by adding a resource for the new
    version instead of editing the old one, that is the version somebody
    actually meant to end up with.

    Unless the Marketplace installed it: then the copy it keeps up to date
    is kept. That is the first one in `/local/community/`, which it gives
    the version installed on every update, and adds back when it is gone.
    Any other copy keeps the version it had when it was added, and `/local/`
    is cached for a month, so that can be an older card than the one
    installed. #3219.

    Without a `/local/community/` copy, the first `/hacsfiles/` one. That is
    where HACS put it, and the Marketplace moves it to `/local/community/`
    when Home Assistant starts, in the same place in the list.
    """
    matching = [item for item in items if item.get("url") and group_key(item) == key]
    if not matching:
        return []

    from_marketplace = [
        item for item in matching if item["url"].startswith(_HACS_THROUGH_LOCAL_PREFIX)
    ]
    from_hacs = [item for item in matching if item["url"].startswith(_HACS_PREFIX)]
    if from_marketplace or from_hacs:
        kept = (from_marketplace or from_hacs)[0]
    else:
        kept = matching[-1]

    return [item["id"] for item in matching if item is not kept and item.get("id")]


def is_yaml_managed(resources: object) -> bool:
    """Return whether these resources come from YAML rather than the interface.

    A storage-mode collection can be written to. One built from a `lovelace:`
    block in the configuration cannot, so anything offering to change it would
    be a button that quietly does nothing, and anything pointing at the
    Resources page is sending somebody to a screen that cannot help them.

    Asked by attribute rather than by class, because this is another
    integration's object and Spook is a guest in it.
    """
    return not hasattr(resources, "async_delete_item")


def async_watch_resources(
    hass: HomeAssistant,
    on_change: ChangeListener,
) -> Callable[[], None] | None:
    """Call `on_change` whenever a dashboard resource is added or removed.

    `EVENT_LOVELACE_UPDATED` does not cover this. Home Assistant fires that
    when a dashboard configuration is saved, while the resource collection
    tells its own listeners and nobody else. Without this a resource added
    from Settings goes unnoticed until something unrelated loads or the house
    restarts.

    Returns nothing when there is nothing to watch. Resources listed in YAML
    are a plain list rather than an observable collection, and they cannot
    change without a reload anyway.
    """
    if (lovelace := hass.data.get(LOVELACE_DOMAIN)) is None:
        return None

    # Reached by attribute rather than assumed: this is another integration's
    # data, and Spook is a guest in it.
    if (resources := getattr(lovelace, "resources", None)) is None:
        return None

    if not hasattr(resources, "async_add_listener"):
        return None

    return resources.async_add_listener(on_change)
