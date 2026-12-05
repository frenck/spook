"""Spook - Your homie. Adding and removing dashboard resources.

What the Resources page under Settings > Dashboards does, by hand: through
the same collection, so a resource added here is one the page lists and
can delete. The lovelace actions go through here. Resources set in YAML
are only changed by the YAML, and Spook leaves that alone.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import urlsplit

from homeassistant.components.lovelace import DOMAIN as LOVELACE_DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN
from .dashboard_resources import find_duplicates, is_yaml_managed

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.lovelace.resources import (
        ResourceStorageCollection,
    )
    from homeassistant.core import HomeAssistant

# The kinds of file a dashboard loads. Home Assistant also takes `html`,
# an HTML import no browser runs anymore.
RESOURCE_TYPES: Final = ("module", "js", "css")
_WEB_SCHEMES: Final = frozenset({"http", "https"})

_CHANGING: HassKey[asyncio.Lock] = HassKey("spook_resources_changing")


def changing_resources(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock held from reading the resources to changing them.

    Two calls at once would each check against a list without the other's
    file, and both add it: the same file, listed twice. The actions and the
    assistant tools hold the same one.
    """
    return hass.data.setdefault(_CHANGING, asyncio.Lock())


def why_not_a_resource_url(url: str) -> str | None:
    """Return why this is not a URL a dashboard can load, None when it is.

    A path on this Home Assistant, like `/local/card.js`, or a web address.
    Never code itself, like a `data:` or `javascript:` URL: what a resource
    runs, runs for everyone who opens a dashboard, so it comes from a file
    somebody can read.
    """
    if not url:
        return "A resource needs a URL."
    if any(character.isspace() for character in url):
        return f"{url!r} is not a URL: it has spaces in it."

    try:
        parts = urlsplit(url)
    except ValueError:
        return f"{url!r} is not a URL."

    if parts.scheme in _WEB_SCHEMES and parts.netloc:
        return None
    if not parts.scheme and url.startswith("/"):
        return None
    return (
        f"{url!r} is not a URL Spook adds. A resource is a file: a path on "
        "this Home Assistant like '/local/card.js', or an http or https "
        "address. Code itself, like a data: or javascript: URL, is never "
        "added."
    )


async def async_resources(hass: HomeAssistant) -> ResourceStorageCollection:
    """Return the resources Home Assistant stores, loaded, or refuse YAML ones."""
    if (lovelace := hass.data.get(LOVELACE_DOMAIN)) is None or (
        resources := getattr(lovelace, "resources", None)
    ) is None:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_resources_unreachable",
        )
    if is_yaml_managed(resources):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="lovelace_resources_in_yaml",
        )

    # Stored resources load the first time somebody asks for them,
    # normally the dashboard. Read straight, they could be none yet.
    await resources.async_get_info()
    return resources  # type: ignore[no-any-return]


def _check_files(items: list[dict[str, Any]], wanted: dict[str, str]) -> None:
    """Refuse a URL that is not a file, or a file listed under another URL.

    The same file behind another cache buster, or through both `/hacsfiles/`
    and `/local/community/`, gets loaded twice by the browser.
    """
    for url in wanted:
        if why_not_a_resource_url(url) is not None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="lovelace_resource_not_a_url",
                translation_placeholders={"url": url},
            )

    after = [
        {**item, "type": wanted.get(item.get("url"), item.get("type"))}
        for item in items
    ]
    listed = {item.get("url") for item in items}
    after.extend(
        {"type": kind, "url": url} for url, kind in wanted.items() if url not in listed
    )

    # Only a repeat this call makes. Two listings of one file that were
    # there already are the duplicate resources repair's to report, and
    # asking for one of them again changes nothing.
    already = {key: set(urls) for key, urls in find_duplicates(items).items()}
    for key, urls in find_duplicates(after).items():
        if set(urls) == already.get(key):
            continue
        for url in wanted:
            if url in urls and (others := sorted(set(urls) - {url})):
                raise ServiceValidationError(
                    translation_domain=DOMAIN,
                    translation_key="lovelace_resource_listed_twice",
                    translation_placeholders={"url": url, "other": others[0]},
                )


async def async_add_resources(
    hass: HomeAssistant, urls: Iterable[str], resource_type: str
) -> None:
    """Add resources, unless they are there already, like the Resources page.

    One listed already stays, and takes the type given when it had another.
    So asked again, nothing changes. Every URL is checked before the first
    is added.
    """
    async with changing_resources(hass):
        resources = await async_resources(hass)
        items = [dict(item) for item in resources.async_items() or []]
        wanted = {url.strip(): resource_type for url in urls}
        _check_files(items, wanted)

        for item in items:
            if item.get("url") in wanted and item.get("type") != resource_type:
                await resources.async_update_item(
                    item["id"], {"res_type": resource_type}
                )

        listed = {item.get("url") for item in items}
        for url in wanted:
            if url not in listed:
                await resources.async_create_item(
                    {"res_type": resource_type, "url": url}
                )


async def async_remove_resources(hass: HomeAssistant, urls: Iterable[str]) -> None:
    """Remove resources by their URL, every listing of it, like the Resources page.

    A URL that is not listed is no change, so asked again, nothing changes.
    """
    async with changing_resources(hass):
        resources = await async_resources(hass)
        wanted = {url.strip() for url in urls}

        for item in list(resources.async_items() or []):
            if item.get("url") in wanted:
                await resources.async_delete_item(item["id"])
