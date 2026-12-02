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
# writes and keeps updating, so most existing keys, and the issue IDs made
# from them, stay what they were.
_HACS_PREFIX = "/hacsfiles/"
_HACS_THROUGH_LOCAL_PREFIX = "/local/community/"

# Separates the resource type from what it points at, in the key that decides
# whether two resources are the same one.
_SEPARATOR = "|"

# The types the browser loads once per exact URL, however often they are
# listed. A `module` goes through the module map, which is keyed on the exact
# URL, so a second `<script type="module">` with the same URL does not run it
# again. A `css` with the same URL applies the same rules twice, which changes
# nothing. For these only two different URLs for one thing load it twice.
# A classic `js` script runs every time it is added, so for that one, and any
# type not listed here, an exact repeat is already one load too many.
_LOADED_ONCE_PER_URL = frozenset({"module", "css"})


def is_local(url: str) -> bool:
    """Return whether this URL maps to a file Home Assistant serves itself."""
    return url.startswith(_LOCAL_PREFIXES)


def _target(url: str) -> str:
    """Return what a URL points at, ignoring cache busting on local files.

    For a local file the query string is cache busting, so `card.js?v=1` and
    `card.js?v=2` are one file, and the browser loading both is what breaks
    the card. For anything else the query can be the difference between two
    real files, so only an exact repeat counts.

    A card installed by HACS can be reached two ways, so `/local/community/`
    is spelled as `/hacsfiles/` here to make both land on one key.
    """
    if not is_local(url):
        return url

    path = url.split("?", 1)[0]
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


def _loads_twice(resource_type: str, urls: list[str]) -> bool:
    """Return whether the browser ends up loading one of these twice.

    Home Assistant adds a fresh element for every resource, without checking
    what is already there. Whether that loads the file again is up to the
    browser, and depends on the type.
    """
    if resource_type in _LOADED_ONCE_PER_URL:
        return len(set(urls)) > 1

    return len(urls) > 1


def find_duplicates(items: Iterable[dict]) -> dict[str, list[str]]:
    """Return every resource listed more than once, by what it points at.

    Only the ones that load something twice. An exact repeat of a `module` or
    a `css` is untidy, but harmless, and not worth a repair.
    """
    seen: dict[str, tuple[str, list[str]]] = {}
    for item in items:
        if item.get("url"):
            _, urls = seen.setdefault(group_key(item), (item.get("type", ""), []))
            urls.append(item["url"])

    return {
        key: urls
        for key, (resource_type, urls) in seen.items()
        if _loads_twice(resource_type, urls)
    }


def describe(key: str, urls: list[str]) -> str:
    """Return one line naming a duplicated resource."""
    unique = sorted(set(urls))
    if len(unique) == 1:
        # Name it as it appears in the list. For a local resource the target
        # is the path with the query taken off, so reporting that would send
        # somebody looking for a URL that is not in there.
        return f"- `{unique[0]}`, listed {len(urls)} times"

    listed = ", ".join(f"`{url}`" for url in unique)
    return f"- `{shown_name(key, urls)}`, listed {len(urls)} times: {listed}"


def redundant_item_ids(items: Iterable[dict], key: str) -> list[str]:
    """Return the IDs of the copies to clear, keeping one.

    The one kept is the last, which is the most recently added. For the case
    this exists to clean up, a card updated by adding a resource for the new
    version instead of editing the old one, that is the version somebody
    actually meant to end up with.

    Unless one of them is a `/hacsfiles/` copy: then the last of those is
    kept. HACS only ever maintains its own `/hacsfiles/` entry, and adds it
    back when it is gone. Clearing it in favour of a `/local/community/` copy
    brings the duplicate straight back on the next HACS update.
    """
    matching = [item for item in items if item.get("url") and group_key(item) == key]
    if not matching:
        return []

    from_hacs = [item for item in matching if item["url"].startswith(_HACS_PREFIX)]
    kept = (from_hacs or matching)[-1]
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
