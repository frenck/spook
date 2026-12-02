"""Tests for matching an announcement to a rule of the catalog."""

from __future__ import annotations

from ipaddress import ip_address
from typing import Any

import pytest

from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.hassio import HassioServiceInfo
from homeassistant.helpers.service_info.ssdp import SsdpServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from custom_components.spook.discovery.entries import (
    AppsRule,
    BluetoothRule,
    Check,
    DhcpRule,
    SsdpRule,
    ZeroconfRule,
)
from custom_components.spook.discovery.matching import (
    apps_rule_matches,
    bluetooth_checks_pass,
    dhcp_claimed_by,
    dhcp_rule_matches,
    ssdp_rule_matches,
    zeroconf_claimed_by,
    zeroconf_rule_matches,
)

from .helpers import bluetooth_info


def _info(
    name: str = "Radio._thing._tcp.local.",
    service_type: str = "_thing._tcp.local.",
    properties: dict[str, str | None] | None = None,
    hostname: str = "radio.local.",
    address: str = "192.168.1.10",
) -> ZeroconfServiceInfo:
    """Return an announcement."""
    return ZeroconfServiceInfo(
        ip_address=ip_address(address),
        ip_addresses=[ip_address(address)],
        port=80,
        hostname=hostname,
        type=service_type,
        name=name,
        properties=properties or {},
    )


def _rule(
    name: str | None = None,
    properties: dict[str, str] | None = None,
    require: tuple[Check, ...] = (),
) -> ZeroconfRule:
    """Return a rule for `_thing._tcp`."""
    return ZeroconfRule(
        type="_thing._tcp.local.",
        name=name,
        properties=tuple(sorted((properties or {}).items())),
        require=require,
    )


def test_the_type_has_to_be_the_same() -> None:
    """A rule is for one service type."""
    assert zeroconf_rule_matches(_rule(), _info())
    assert not zeroconf_rule_matches(_rule(), _info(service_type="_other._tcp.local."))


def test_the_name_matches_in_lower_case_like_home_assistant() -> None:
    """Home Assistant lowercases the name before matching, so does Spook."""
    assert zeroconf_rule_matches(
        _rule(name="radio*"), _info(name="RADIO-1._thing._tcp.local.")
    )
    assert not zeroconf_rule_matches(
        _rule(name="radio*"), _info(name="tv._thing._tcp.local.")
    )


def test_properties_match_in_lower_case_and_have_to_be_there() -> None:
    """The way Home Assistant matches properties of a manifest."""
    rule = _rule(properties={"vendor": "acme*"})

    assert zeroconf_rule_matches(rule, _info(properties={"vendor": "ACME Corp"}))
    assert not zeroconf_rule_matches(rule, _info(properties={"vendor": "Other"}))
    assert not zeroconf_rule_matches(rule, _info())


@pytest.mark.parametrize(
    ("check", "properties", "name", "passes"),
    [
        (
            Check("name_equals", value="Radio._thing._tcp.local."),
            {},
            "Radio._thing._tcp.local.",
            True,
        ),
        (
            Check("name_equals", value="Radio._thing._tcp.local."),
            {},
            "radio._thing._tcp.local.",
            False,
        ),
        (
            Check("property_equals", key="model", value="X1"),
            {"model": "X1"},
            None,
            True,
        ),
        (
            Check("property_equals", key="model", value="X1"),
            {"model": "x1"},
            None,
            False,
        ),
        (Check("property_equals", key="model", value="X1"), {}, None, False),
        (Check("property_present", key="model"), {"model": ""}, None, True),
        (Check("property_present", key="model"), {}, None, False),
        (Check("not_a_check_spook_knows", value="anything"), {}, None, False),
    ],
    ids=[
        "name equals",
        "name equals is exact about case",
        "property equals",
        "property equals is exact about case",
        "property equals needs the property",
        "property present",
        "property present needs the property",
        "a check Spook does not know never passes",
    ],
)
def test_checks_are_exact(
    check: Check, properties: dict[str, str], name: str | None, *, passes: bool
) -> None:
    """The checks on top of the matcher do not do wildcards or case."""
    info = _info(name=name or "Radio._thing._tcp.local.", properties=properties)
    assert zeroconf_rule_matches(_rule(require=(check,)), info) is passes


@pytest.mark.parametrize(
    ("check", "info", "passes"),
    [
        (
            Check("name_starts_with", value="Radio"),
            _info(name="Radio-1._thing._tcp.local."),
            True,
        ),
        (
            Check("name_starts_with", value="Radio"),
            _info(name="radio-1._thing._tcp.local."),
            False,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(properties={"id": "1;2;SERIAL;4"}),
            True,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(properties={"id": "1;2;SERIAL"}),
            True,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(properties={"id": "1;2; ;4"}),
            False,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(properties={"id": "1;2"}),
            False,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(properties={"id": None}),
            False,
        ),
        (
            Check("property_part", key="id", separator=";", index=2),
            _info(),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": "0123456789"}),
            True,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": "12a4"}),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": "١٢٣"}),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": "1234 "}),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": ""}),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="digits"),
            _info(properties={"serial": None}),
            False,
        ),
        (
            Check("property_shape", key="serial", shape="pattern"),
            _info(properties={"serial": "1234"}),
            False,
        ),
        (
            Check("hostname_starts_with", value="radio-"),
            _info(hostname="Radio-1.local."),
            True,
        ),
        (
            Check("hostname_starts_with", value="radio-"),
            _info(hostname="tv-radio-1.local."),
            False,
        ),
        (Check("address", value="ipv4"), _info(), True),
        (Check("address", value="ipv4"), _info(address="fd00::10"), False),
        (Check("address", value="ipv6"), _info(address="fd00::10"), False),
    ],
    ids=[
        "name starts with",
        "name starts with is exact about case",
        "property part",
        "property part, the last one",
        "property part of only spaces",
        "property part that is not there",
        "property part of a property without a value",
        "property part of a property that is not there",
        "digits",
        "digits and a letter",
        "digits of another script",
        "digits and a space",
        "digits, but none",
        "digits of a property without a value",
        "a shape Spook does not know fits nothing",
        "host name starts with, in any case",
        "host name with the value inside, not in front",
        "an IPv4 address",
        "an IPv6 address",
        "an address family Spook does not know",
    ],
)
def test_the_checks_on_what_a_matcher_cannot_say(
    check: Check, info: ZeroconfServiceInfo, *, passes: bool
) -> None:
    """Each check passes what upstream takes and turns away its look-alike."""
    assert zeroconf_rule_matches(_rule(require=(check,)), info) is passes


def _ssdp(upnp: dict[str, Any]) -> SsdpServiceInfo:
    """Return an SSDP announcement of a thing, with its description."""
    return SsdpServiceInfo(
        ssdp_usn="uuid:thing::upnp:rootdevice",
        ssdp_st="upnp:rootdevice",
        ssdp_headers={"ST": "upnp:rootdevice"},
        upnp={"manufacturer": "Thing Maker", **upnp},
    )


@pytest.mark.parametrize(
    ("serial", "passes"),
    [
        ("7C1EB3000000", True),
        ("7c1eb3000000", True),
        ("7C:1E:B3:00:00:00", True),
        ("7c-1e-b3-00-00-00", True),
        ("7C1EB300000", False),
        ("7C1EB30000000", False),
        ("7C1EB300000G", False),
        ("7C:1E:B3-00:00:00", False),
        ("7C1:EB3:000:000", False),
        ("7C:1E:B3:00:00:00:00", False),
        ("54-0123-4567", False),
        ("", False),
        (None, False),
        ({"value": "7C1EB3000000"}, False),
    ],
)
def test_a_mac_is_twelve_hex_digits_bare_or_in_pairs(
    serial: Any, *, passes: bool
) -> None:
    """Every MAC address this lets through is twelve hex digits without its separators."""
    rule = SsdpRule(
        match=(("manufacturer", "Thing Maker"),),
        require=(Check("field_shape", key="serialNumber", shape="mac"),),
    )
    upnp = {} if serial is None else {"serialNumber": serial}

    assert ssdp_rule_matches(rule, _ssdp(upnp)) is passes


def test_an_ssdp_check_reads_the_description_the_way_a_flow_does() -> None:
    """By the exact key, in the description only: that is all a flow reads."""
    check = Check("field_shape", key="serialNumber", shape="mac")
    rule = SsdpRule(match=(("manufacturer", "Thing Maker"),), require=(check,))
    other = SsdpRule(match=(("manufacturer", "Other Maker"),), require=(check,))
    unknown = SsdpRule(
        match=(("manufacturer", "Thing Maker"),),
        require=(Check("field_equals", key="serialNumber", value="x"),),
    )
    in_other_capitals = _ssdp({"SerialNumber": "7C1EB3000000"})
    as_a_header = SsdpServiceInfo(
        ssdp_usn="uuid:thing::upnp:rootdevice",
        ssdp_st="upnp:rootdevice",
        ssdp_headers={"ST": "upnp:rootdevice", "serialNumber": "7C1EB3000000"},
        upnp={"manufacturer": "Thing Maker"},
    )
    info = _ssdp({"serialNumber": "7C1EB3000000"})

    assert ssdp_rule_matches(rule, info)
    assert not ssdp_rule_matches(other, info)
    assert not ssdp_rule_matches(unknown, info)
    assert not ssdp_rule_matches(rule, in_other_capitals)
    assert not ssdp_rule_matches(rule, as_a_header)


FE39 = "0000fe39-0000-1000-8000-00805f9b34fb"


def _advertisement(
    name: str = "DYDOSEA1B2C3D4E5F6",
    address: str = "A1:B2:C3:D4:E5:F6",
    service_data: dict[str, str] | None = None,
    rssi: int = -60,
) -> Any:
    """Return an advertisement, as Home Assistant's Bluetooth hands it over."""
    return bluetooth_info(
        {
            "name": name,
            "address": address,
            "connectable": True,
            "service_data": service_data or {},
            "rssi": rssi,
        }
    )


_BATTERY = Check("service_data_byte", uuid=FE39, index=0, values=(1, 6), min_length=2)


@pytest.mark.parametrize(
    ("check", "advertisement", "passes"),
    [
        (
            Check("address_starts_with", value="E2:15:"),
            _advertisement(address="E2:15:00:01:02:03"),
            True,
        ),
        (
            Check("address_starts_with", value="E2:15:"),
            _advertisement(address="e2:15:00:01:02:03"),
            True,
        ),
        (
            Check("address_starts_with", value="E2:15:"),
            _advertisement(address="E3:15:00:01:02:03"),
            False,
        ),
        (Check("name_ends_with_address"), _advertisement(), True),
        (
            Check("name_ends_with_address"),
            _advertisement(name="DYDOSEa1b2c3d4e5f6"),
            True,
        ),
        (
            Check("name_ends_with_address"),
            _advertisement(address="11:22:33:44:55:66"),
            False,
        ),
        (Check("name_ends_with_address"), _advertisement(name="DYDOSE"), False),
        (
            Check("name_ends_with_address"),
            _advertisement(name="DYDOSEA1B2C3D4E5F6X"),
            False,
        ),
        (
            Check("name_ends_with_address"),
            _advertisement(
                name="DYDOSE0A1B2C3D4E5F",
                address="0A1B2C3D-4E5F-0000-0000-00000A1B2C3D",
            ),
            False,
        ),
        (_BATTERY, _advertisement(service_data={FE39: "0650"}), True),
        (_BATTERY, _advertisement(service_data={FE39: "0164"}), True),
        (_BATTERY, _advertisement(service_data={FE39: "0250"}), False),
        (_BATTERY, _advertisement(service_data={FE39: "06"}), False),
        (_BATTERY, _advertisement(service_data={}), False),
        (
            _BATTERY,
            _advertisement(
                service_data={"0000fe2c-0000-1000-8000-00805f9b34fb": "0650"}
            ),
            False,
        ),
        (
            Check("service_data_byte", uuid=FE39, index=3, values=(255,)),
            _advertisement(service_data={FE39: "0650"}),
            False,
        ),
        (Check("rssi_at_least", value=-90), _advertisement(rssi=-90), True),
        (Check("rssi_at_least", value=-90), _advertisement(rssi=-91), False),
        (Check("manufacturer_data_byte", value=1), _advertisement(), False),
    ],
    ids=[
        "an address in the range",
        "an address in lower case, read in capitals like upstream does",
        "an address outside the range",
        "a name that ends with the device's own address",
        "a name with the address in lower case, read in capitals like upstream does",
        "a name that carries another device's address",
        "a name without an address",
        "a name with the address inside, not at the end",
        "a made-up address, the kind some systems hand out",
        "service data with one of the values at the index",
        "service data with the other value",
        "service data with another value",
        "service data shorter than the flow reads",
        "no service data",
        "service data of another UUID",
        "service data that ends before the index",
        "a signal right at the value",
        "a signal just under it",
        "a check Spook does not know",
    ],
)
def test_the_bluetooth_checks(
    check: Check, advertisement: Any, *, passes: bool
) -> None:
    """Each check passes what upstream takes and turns away its look-alike."""
    rule = BluetoothRule(match=(), require=(check,))

    assert bluetooth_checks_pass(rule, advertisement) is passes


def test_claimed_by_reports_who() -> None:
    """The first matcher in Home Assistant's table that fits, by its domain."""
    matchers = {
        "_thing._tcp.local.": [
            {"domain": "tv", "name": "tv*"},
            {"domain": "radio_maker", "properties": {"vendor": "acme*"}},
            {"domain": "catch_all"},
        ]
    }

    assert zeroconf_claimed_by(matchers, _info(name="tv._thing._tcp.local.")) == "tv"
    assert (
        zeroconf_claimed_by(matchers, _info(properties={"vendor": "acme"}))
        == "radio_maker"
    )
    assert zeroconf_claimed_by(matchers, _info()) == "catch_all"
    assert (
        zeroconf_claimed_by(matchers, _info(service_type="_other._tcp.local.")) is None
    )


def _request(
    macaddress: str = "02dead1beef0", hostname: str = "ghost-plug"
) -> DhcpServiceInfo:
    """Return a DHCP request, as Home Assistant's DHCP discovery hands it out."""
    return DhcpServiceInfo(ip="192.168.1.20", hostname=hostname, macaddress=macaddress)


@pytest.mark.parametrize(
    ("rule", "request_info", "matches"),
    [
        (DhcpRule("02DEAD*", None), _request(), True),
        (DhcpRule("02DEAD*", None), _request(macaddress="02deae1beef0"), False),
        (DhcpRule("02DEAD1*", None), _request(), True),
        (DhcpRule("02DEAD1*", None), _request(macaddress="02dead2beef0"), False),
        (DhcpRule("02DEAD1BEEF0", None), _request(), True),
        (DhcpRule("02DEAD*", "ghost-*"), _request(), True),
        (DhcpRule("02DEAD*", "ghost-*"), _request(hostname="Ghost-Plug"), True),
        (DhcpRule("02DEAD*", "ghost-*"), _request(hostname="printer"), False),
        (DhcpRule("02DEAD*", "ghost-*"), _request(hostname=""), False),
    ],
    ids=[
        "in the block",
        "outside the block",
        "in a smaller block",
        "next to a smaller block, in the same whole one",
        "one address",
        "in the block with its name",
        "a name in capitals, lowered the way Home Assistant does",
        "in the block with another name",
        "in the block without a name",
    ],
)
def test_a_dhcp_rule_matches_its_whole_pattern(
    rule: DhcpRule, request_info: DhcpServiceInfo, *, matches: bool
) -> None:
    """All of the MAC pattern counts, not the first six characters of it."""
    assert dhcp_rule_matches(rule, request_info) is matches


@pytest.mark.parametrize(
    ("matchers", "claimed_by"),
    [
        ([{"domain": "plug", "macaddress": "02DEAD*"}], "plug"),
        ([{"domain": "plug", "macaddress": "02DEAD2*"}], "plug"),
        ([{"domain": "plug", "macaddress": "02DEAE*"}], None),
        ([{"domain": "plug", "hostname": "ghost-*"}], "plug"),
        ([{"domain": "plug", "hostname": "printer*"}], None),
        (
            [{"domain": "plug", "macaddress": "02DEAD*", "hostname": "printer*"}],
            None,
        ),
        ([{"domain": "plug", "registered_devices": True}], None),
        ([], None),
    ],
    ids=[
        "the same block",
        "a smaller block, which Home Assistant reads as the whole one",
        "another block",
        "a host name alone",
        "another host name",
        "the same block with another name",
        "devices an integration has already",
        "no matchers",
    ],
)
def test_dhcp_claims_are_as_wide_as_home_assistant_reads_them(
    matchers: list[dict[str, object]], claimed_by: str | None
) -> None:
    """Home Assistant's DHCP discovery only looks at the first six characters."""
    assert dhcp_claimed_by(matchers, _request()) == claimed_by


def _app(slug: str, config: dict[str, str]) -> HassioServiceInfo:
    """Return an app's message, as Home Assistant builds it."""
    return HassioServiceInfo(config=config, name="App", slug=slug, uuid="0" * 32)


@pytest.mark.parametrize(
    ("slug", "expected"),
    [
        ("thing", True),
        ("75fd3202_thing", True),
        ("local_thing", True),
        ("75fd3202_something", False),
        ("75fd3202_thing_edge", False),
        ("thing_edge", False),
    ],
)
def test_an_app_slug_is_the_part_after_its_repository(
    slug: str, *, expected: bool
) -> None:
    """The Supervisor puts a hash of the repository in front, nothing else."""
    rule = AppsRule(service="thing", require=(Check(check="app_slug", value="thing"),))

    assert apps_rule_matches(rule, "thing", _app(slug, {})) is expected


@pytest.mark.parametrize(
    ("config", "expected"),
    [
        ({"token": "secret"}, True),
        ({"token": ""}, False),
        ({"token": None}, False),
        ({}, False),
    ],
)
def test_a_config_key_needs_a_value(config: dict[str, Any], *, expected: bool) -> None:
    """Present with nothing in it is as good as missing to the integration."""
    rule = AppsRule(
        service="thing", require=(Check(check="config_present", key="token"),)
    )

    assert apps_rule_matches(rule, "thing", _app("thing", config)) is expected


def test_an_app_for_another_integration_does_not_match() -> None:
    """The service is the integration, exactly."""
    rule = AppsRule(service="thing", require=())

    assert not apps_rule_matches(rule, "thing2", _app("thing", {}))
