"""Spook - Your homie. Whether an announcement is a device of the catalog.

Pure functions: an announcement and a rule go in, yes or no comes out.
Matching works the way Home Assistant matches a manifest, so a rule copied
from a manifest means here what it means there. For zeroconf, names and
property values in lower case and with wildcards. For SSDP, every value
exactly as written, the keys in any case. For Bluetooth, Home Assistant's
own matcher. An app names its integration itself, so its service matches
exactly. The checks on top are exact, capitals and all, except on a host
name, which DNS reads without them, and on a Bluetooth name and address,
which a flow reads in capitals.
"""

from __future__ import annotations

from fnmatch import fnmatchcase
from ipaddress import IPv4Address
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers.service_info.ssdp import ATTR_UPNP_UDN

from .schema import (
    ADDRESS_IPV4,
    CHECK_ADDRESS,
    CHECK_ADDRESS_STARTS_WITH,
    CHECK_APP_SLUG,
    CHECK_CONFIG_PRESENT,
    CHECK_FIELD_SHAPE,
    CHECK_HOSTNAME_STARTS_WITH,
    CHECK_NAME_ENDS_WITH_ADDRESS,
    CHECK_NAME_EQUALS,
    CHECK_NAME_STARTS_WITH,
    CHECK_PROPERTY_EQUALS,
    CHECK_PROPERTY_PART,
    CHECK_PROPERTY_PRESENT,
    CHECK_PROPERTY_SHAPE,
    CHECK_RSSI_AT_LEAST,
    CHECK_SERVICE_DATA_BYTE,
    SHAPE_DIGITS,
    SHAPE_MAC,
    SSDP_PRIMARY_KEYS,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

    from homeassistant.components.bluetooth import BluetoothServiceInfoBleak
    from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
    from homeassistant.helpers.service_info.hassio import HassioServiceInfo
    from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
    from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

    from .entries import (
        AppsRule,
        BluetoothRule,
        CatalogEntry,
        Check,
        DhcpRule,
        SsdpRule,
        ZeroconfRule,
    )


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


def ssdp_udn(info: SsdpServiceInfo) -> str | None:
    """Return the device's own ID in an SSDP announcement, if it has one.

    The one Home Assistant's SSDP discovery keys a device by: from the
    announcement, or else from the device's description.
    """
    udn = info.ssdp_udn or info.upnp.get(ATTR_UPNP_UDN)
    return str(udn) if udn else None


def ssdp_rule_matches(rule: SsdpRule, info: SsdpServiceInfo) -> bool:
    """Return whether an SSDP announcement passes a rule: its matcher and its checks."""
    fields = _ssdp_fields(info)
    if not _ssdp_matcher_matches(dict(rule.match), fields):
        return False

    return all(_ssdp_check_passes(check, info) for check in rule.require)


def ssdp_entry_matches(entry: CatalogEntry, info: SsdpServiceInfo) -> bool:
    """Return whether an SSDP announcement passes any SSDP rule of an entry."""
    return ssdp_matching_rule(entry, info) is not None


def ssdp_matching_rule(entry: CatalogEntry, info: SsdpServiceInfo) -> SsdpRule | None:
    """Return the first SSDP rule of an entry an announcement passes, if any."""
    return next((rule for rule in entry.ssdp if ssdp_rule_matches(rule, info)), None)


def ssdp_claimed_by(
    matchers: Mapping[str, Iterable[Mapping[str, str]]], info: SsdpServiceInfo
) -> str | None:
    """Return the domain that already claims an SSDP announcement, if any does.

    The matchers are by domain, the way the loader hands them out. Matched
    the way Home Assistant's SSDP discovery matches them.
    """
    fields = _ssdp_fields(info)
    for domain in sorted(matchers):
        if any(_ssdp_matcher_matches(matcher, fields) for matcher in matchers[domain]):
            return domain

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


def bluetooth_rule_matches(
    rule: BluetoothRule, info: BluetoothServiceInfoBleak
) -> bool:
    """Return whether an advertisement passes a rule.

    Asked of Home Assistant's own Bluetooth matcher, the one it asks for a
    manifest, so a rule means here exactly what it means there. Then of the
    rule's checks.
    """
    return _ble_device_matches(rule.matcher, info) and bluetooth_checks_pass(rule, info)


def bluetooth_checks_pass(rule: BluetoothRule, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether an advertisement passes the checks of a rule.

    Only the checks: for an advertisement Home Assistant's Bluetooth matched
    to the rule already.
    """
    return all(_bluetooth_check_passes(check, info) for check in rule.require)


def bluetooth_entry_matches(
    entry: CatalogEntry, info: BluetoothServiceInfoBleak
) -> bool:
    """Return whether an advertisement passes any Bluetooth rule of an entry."""
    return any(bluetooth_rule_matches(rule, info) for rule in entry.bluetooth)


def bluetooth_claimed_by(
    matchers: Iterable[Mapping[str, Any]], info: BluetoothServiceInfoBleak
) -> str | None:
    """Return the domain that already claims an advertisement, if any does.

    The matchers are Home Assistant's own list, built-in and installed
    integrations alike, as the loader hands it out.
    """
    for matcher in matchers:
        if _ble_device_matches(matcher, info):
            return str(matcher["domain"])

    return None


def apps_rule_matches(rule: AppsRule, service: str, info: HassioServiceInfo) -> bool:
    """Return whether an app's message passes a rule: its service and its checks."""
    if service != rule.service:
        return False

    return all(_app_check_passes(check, info) for check in rule.require)


def apps_entry_matches(
    entry: CatalogEntry, service: str, info: HassioServiceInfo
) -> bool:
    """Return whether an app's message passes any apps rule of an entry."""
    return any(apps_rule_matches(rule, service, info) for rule in entry.apps)


def _app_check_passes(check: Check, info: HassioServiceInfo) -> bool:
    """Return whether an app's message passes one of a rule's checks."""
    if check.check == CHECK_APP_SLUG:
        # The Supervisor puts the app's repository in front of its slug, as
        # a hash of the address somebody added it with. Only the part after
        # it is the app's own, and an app copied in by hand has `local_`.
        return info.slug == check.value or info.slug.endswith(f"_{check.value}")

    if check.check == CHECK_CONFIG_PRESENT:
        # Only whether it has a value. What the value is, often a token, is
        # none of Spook's business.
        return check.key is not None and bool(info.config.get(check.key))

    # The schema knows no other check. One it lets through some day without
    # Spook knowing it should never let an app through.
    return False


def _ssdp_fields(info: SsdpServiceInfo) -> dict[str, Any]:
    """Return the headers and the description of an announcement, in one.

    By key in lower case, the way Home Assistant looks them up. Where both
    have a key, the description wins, as it does there.
    """
    return {
        **{key.lower(): value for key, value in info.ssdp_headers.items()},
        **{key.lower(): value for key, value in info.upnp.items()},
    }


def _ssdp_matcher_matches(
    matcher: Mapping[str, str], fields: Mapping[str, Any]
) -> bool:
    """Return whether every key of a matcher has its value, exactly.

    Home Assistant only looks a matcher up by one of its primary keys. One
    without any of them never matches there, and so never here either.
    """
    if not any(key in matcher for key in SSDP_PRIMARY_KEYS):
        return False

    return all(fields.get(key.lower()) == value for key, value in matcher.items())


def _ble_device_matches(
    matcher: Mapping[str, Any], info: BluetoothServiceInfoBleak
) -> bool:
    """Return whether Home Assistant's Bluetooth matches an advertisement."""
    # Imported here: Home Assistant's Bluetooth brings its libraries along,
    # and a Home Assistant without them still loads Spook. Only an
    # advertisement, which takes those libraries, ever gets this far.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.bluetooth.match import (  # noqa: PLC0415
        ble_device_matches,
    )

    return ble_device_matches(matcher, info)  # type: ignore[arg-type]


def _properties_match(patterns: Mapping[str, str], info: ZeroconfServiceInfo) -> bool:
    """Return whether every property is there, and fits its pattern."""
    for key, pattern in patterns.items():
        value = info.properties.get(key)
        if value is None or not fnmatchcase(value.lower(), pattern):
            return False
    return True


def _check_passes(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether an announcement passes one of a rule's checks."""
    # The schema knows no other check. One it lets through some day without
    # Spook knowing it should never let a device through.
    if (passes := _ZEROCONF_CHECKS.get(check.check)) is None:
        return False

    return passes(check, info)


def _name_equals(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether the name is exactly the value."""
    return info.name == check.value


def _name_starts_with(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether the name starts with the value, capitals and all."""
    return check.value is not None and info.name.startswith(check.value)


def _property_equals(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether a property is there and is exactly the value."""
    return check.key is not None and info.properties.get(check.key) == check.value


def _property_present(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether a property is there, with or without a value."""
    return check.key is not None and check.key in info.properties


def _property_part(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether a property, split on the separator, has more than spaces at the index."""
    if check.key is None or check.separator is None or check.index is None:
        return False

    if (value := info.properties.get(check.key)) is None:
        return False

    parts = value.split(check.separator)
    return check.index < len(parts) and bool(parts[check.index].strip())


def _property_shape(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether a property is there and has the shape."""
    return check.key is not None and _has_shape(
        info.properties.get(check.key), check.shape
    )


def _hostname_starts_with(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether the host name starts with the value, in any case."""
    return check.value is not None and info.hostname.lower().startswith(check.value)


def _address(check: Check, info: ZeroconfServiceInfo) -> bool:
    """Return whether the address Home Assistant hands the flow is of the family.

    The one address a flow gets as `host`. Home Assistant picks the first of
    the addresses the device announced that is not link-local, IPv4 ones
    first. So a flow that wants any IPv4 address of them, and one that wants
    `host` to be IPv4, both turn away no announcement this lets through.
    """
    return check.value == ADDRESS_IPV4 and isinstance(info.ip_address, IPv4Address)


_ZEROCONF_CHECKS: Final[dict[str, Callable[[Check, ZeroconfServiceInfo], bool]]] = {
    CHECK_NAME_EQUALS: _name_equals,
    CHECK_NAME_STARTS_WITH: _name_starts_with,
    CHECK_PROPERTY_EQUALS: _property_equals,
    CHECK_PROPERTY_PRESENT: _property_present,
    CHECK_PROPERTY_PART: _property_part,
    CHECK_PROPERTY_SHAPE: _property_shape,
    CHECK_HOSTNAME_STARTS_WITH: _hostname_starts_with,
    CHECK_ADDRESS: _address,
}


def _ssdp_check_passes(check: Check, info: SsdpServiceInfo) -> bool:
    """Return whether an SSDP announcement passes one of a rule's checks.

    On a field of the device's description, by its exact key. Not the way the
    matcher reads keys: a flow reads the description as Home Assistant hands
    it over, a plain mapping, so a field in other capitals or a header of the
    same name is nothing to it.
    """
    # The schema knows no other check. One it lets through some day without
    # Spook knowing it should never let a device through.
    if check.check != CHECK_FIELD_SHAPE or check.key is None:
        return False

    return _has_shape(info.upnp.get(check.key), check.shape)


def _bluetooth_check_passes(check: Check, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether an advertisement passes one of a rule's checks."""
    # The schema knows no other check. One it lets through some day without
    # Spook knowing it should never let a device through.
    if (passes := _BLUETOOTH_CHECKS.get(check.check)) is None:
        return False

    return passes(check, info)


def _address_starts_with(check: Check, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether the address starts with the value, in any case."""
    return isinstance(check.value, str) and info.address.upper().startswith(check.value)


def _name_ends_with_address(_check: Check, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether the name ends with the device's own address.

    The address without its colons, in any case. A proxy can pair a name it
    heard before with another address, and such a name carries the address
    of another device. Only a real address counts: some systems hand out a
    made-up one, and a name never ends with that.
    """
    address = info.address.upper()
    if not _is_mac(address) or ":" not in address:
        return False

    return (info.name or "").upper().endswith(address.replace(":", ""))


def _service_data_byte(check: Check, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether the service data of a UUID has one of the values at the index.

    And is at least `min_length` bytes long, so a flow that reads a few bytes
    more finds them there.
    """
    if check.uuid is None or check.index is None:
        return False

    data = info.service_data.get(check.uuid)
    if data is None or len(data) <= check.index:
        return False

    if check.min_length is not None and len(data) < check.min_length:
        return False

    return data[check.index] in check.values


def _rssi_at_least(check: Check, info: BluetoothServiceInfoBleak) -> bool:
    """Return whether the signal is at least the value, in dBm."""
    return (
        isinstance(check.value, int)
        and info.rssi is not None
        and info.rssi >= check.value
    )


_BLUETOOTH_CHECKS: Final[
    dict[str, Callable[[Check, BluetoothServiceInfoBleak], bool]]
] = {
    CHECK_ADDRESS_STARTS_WITH: _address_starts_with,
    CHECK_NAME_ENDS_WITH_ADDRESS: _name_ends_with_address,
    CHECK_SERVICE_DATA_BYTE: _service_data_byte,
    CHECK_RSSI_AT_LEAST: _rssi_at_least,
}


# The plain ASCII ones. What Python calls a digit also takes the digits of
# other scripts, which no serial number has.
_DIGITS: Final = frozenset("0123456789")
_HEX_DIGITS: Final = frozenset("0123456789abcdefABCDEF")

# Twelve hex digits, written bare or in pairs.
_MAC_LENGTH: Final = 12


def _has_shape(value: Any, shape: str | None) -> bool:
    """Return whether a value is text of a shape."""
    if not isinstance(value, str) or not value:
        return False

    if shape == SHAPE_DIGITS:
        return all(character in _DIGITS for character in value)

    if shape == SHAPE_MAC:
        return _is_mac(value)

    # The schema knows no other shape, and one it does not know fits nothing.
    return False


def _is_mac(value: str) -> bool:
    """Return whether a value is a MAC address: bare, or in pairs with `:` or `-`."""
    for separator in (":", "-"):
        if separator in value:
            # Written in pairs, it is the bare digits with the separator put
            # back between every two, and nothing else.
            digits = value.replace(separator, "")
            pairs = separator.join(
                digits[start : start + 2] for start in range(0, len(digits), 2)
            )
            return value == pairs and _is_bare_mac(digits)

    return _is_bare_mac(value)


def _is_bare_mac(value: str) -> bool:
    """Return whether a value is twelve hex digits."""
    return len(value) == _MAC_LENGTH and all(digit in _HEX_DIGITS for digit in value)
