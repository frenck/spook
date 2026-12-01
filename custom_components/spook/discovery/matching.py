"""Spook - Your homie. Whether an announcement is a device of the catalog.

Pure functions: an announcement and a rule go in, yes or no comes out.
Matching works the way Home Assistant matches a manifest, names and property
values in lower case and with wildcards, so a rule copied from a manifest
means here what it means there. The checks on top are exact.
"""

from __future__ import annotations

from fnmatch import fnmatchcase
from typing import TYPE_CHECKING, Any

from .schema import CHECK_NAME_EQUALS, CHECK_PROPERTY_EQUALS, CHECK_PROPERTY_PRESENT

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from .entries import CatalogEntry, Check, ZeroconfRule


def zeroconf_rule_matches(rule: ZeroconfRule, info: ZeroconfServiceInfo) -> bool:
    """Return whether an announcement passes a rule: its matcher and its checks."""
    if info.type != rule.type:
        return False

    if rule.name is not None and not fnmatchcase(info.name.lower(), rule.name):
        return False

    if rule.properties and not _properties_match(dict(rule.properties), info):
        return False

    return all(_check_passes(check, info) for check in rule.require)


def zeroconf_entry_matches(entry: CatalogEntry, info: ZeroconfServiceInfo) -> bool:
    """Return whether an announcement passes any zeroconf rule of an entry."""
    return any(zeroconf_rule_matches(rule, info) for rule in entry.zeroconf)


def zeroconf_claimed_by(
    matchers: Mapping[str, Iterable[Mapping[str, Any]]], info: ZeroconfServiceInfo
) -> str | None:
    """Return the domain that already claims an announcement, if any does.

    The matchers are Home Assistant's own table, built-in and installed
    integrations alike, as the loader hands it out. Matched the way
    Home Assistant's zeroconf discovery matches them.
    """
    for matcher in matchers.get(info.type, ()):
        if "name" in matcher and not fnmatchcase(info.name.lower(), matcher["name"]):
            continue

        if "properties" in matcher and not _properties_match(
            matcher["properties"], info
        ):
            continue

        return str(matcher["domain"])

    return None


def _properties_match(patterns: Mapping[str, str], info: ZeroconfServiceInfo) -> bool:
    """Return whether every property is there, and fits its pattern."""
    for key, pattern in patterns.items():
        value = info.properties.get(key)
        if value is None or not fnmatchcase(value.lower(), pattern):
            return False
    return True


def _check_passes(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether an announcement passes one of a rule's checks."""
    if check.check == CHECK_NAME_EQUALS:
        return info.name == check.value

    if check.check == CHECK_PROPERTY_EQUALS:
        return check.key is not None and info.properties.get(check.key) == check.value

    if check.check == CHECK_PROPERTY_PRESENT:
        return check.key is not None and check.key in info.properties

    # The schema knows no other check. One it lets through some day without
    # Spook knowing it should never let a device through.
    return False
