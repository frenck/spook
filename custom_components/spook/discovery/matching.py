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

    from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from .entries import CatalogEntry, Check, DhcpRule, ZeroconfRule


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


def dhcp_rule_matches(rule: DhcpRule, info: DhcpServiceInfo) -> bool:
    """Return whether a DHCP request passes a rule, on its whole MAC pattern.

    The whole pattern, not the first six characters of it that Home
    Assistant's own DHCP discovery looks at: a rule for a smaller block than
    a whole one means that smaller block.
    """
    if not fnmatchcase(info.macaddress.upper(), rule.macaddress):
        return False

    return rule.hostname is None or fnmatchcase(info.hostname.lower(), rule.hostname)


def dhcp_entry_matches(entry: CatalogEntry, info: DhcpServiceInfo) -> bool:
    """Return whether a DHCP request passes any DHCP rule of an entry."""
    return any(dhcp_rule_matches(rule, info) for rule in entry.dhcp)


def dhcp_claimed_by(
    matchers: Iterable[Mapping[str, Any]], info: DhcpServiceInfo
) -> str | None:
    """Return the domain that already claims a DHCP request, if any does.

    The matchers are Home Assistant's own list, as the loader hands it out.
    Matched at least as widely as Home Assistant's DHCP discovery matches
    them, which is looser than Spook's own rules: of a MAC pattern it only
    compares the first six characters. Wider is the safe side here, a device
    that might be claimed is not Spook's to suggest. Matchers for registered
    devices claim nothing here, they only follow devices an integration
    already has; the guards look at those on their own.
    """
    mac = info.macaddress.upper()
    hostname = info.hostname.lower()

    for matcher in matchers:
        if "registered_devices" in matcher:
            continue

        if (pattern := matcher.get("macaddress")) is not None and mac[:6] != str(
            pattern
        )[:6]:
            continue

        if (pattern := matcher.get("hostname")) is not None and not fnmatchcase(
            hostname, str(pattern)
        ):
            continue

        if "macaddress" in matcher or "hostname" in matcher:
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
