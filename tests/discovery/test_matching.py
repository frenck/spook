"""Tests for matching an announcement to a rule of the catalog."""

from __future__ import annotations

from ipaddress import ip_address
from typing import Any

import pytest

from homeassistant.helpers.service_info.dhcp import DhcpServiceInfo
from homeassistant.helpers.service_info.hassio import HassioServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from custom_components.spook.discovery.entries import (
    AppsRule,
    Check,
    DhcpRule,
    ZeroconfRule,
)
from custom_components.spook.discovery.matching import (
    apps_rule_matches,
    dhcp_claimed_by,
    dhcp_rule_matches,
    zeroconf_claimed_by,
    zeroconf_rule_matches,
)


def _info(
    name: str = "Radio._thing._tcp.local.",
    service_type: str = "_thing._tcp.local.",
    properties: dict[str, str] | None = None,
) -> ZeroconfServiceInfo:
    """Return an announcement."""
    address = ip_address("192.168.1.10")
    return ZeroconfServiceInfo(
        ip_address=address,
        ip_addresses=[address],
        port=80,
        hostname="radio.local.",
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
