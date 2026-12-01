"""Tests for the discovery catalog: its schema, its entries, and what a schema cannot say."""

from __future__ import annotations

import importlib.util
import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any

import probatio
import pytest

import homeassistant.components
from homeassistant.generated.dhcp import DHCP
from homeassistant.generated.zeroconf import ZEROCONF

from custom_components.spook.discovery.entries import (
    CATALOG_PATH,
    CatalogEntry,
    load_catalog,
)
from custom_components.spook.discovery.entries import DhcpRule
from custom_components.spook.discovery.matching import (
    dhcp_claimed_by,
    dhcp_entry_matches,
    dhcp_rule_matches,
    zeroconf_claimed_by,
    zeroconf_entry_matches,
    zeroconf_rule_matches,
)
from custom_components.spook.discovery.schema import CATALOG_ENTRY

from .helpers import FIXTURES, dhcp_info, fixtures, is_dhcp, zeroconf_info

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[2]
CATALOG_FILES = sorted(CATALOG_PATH.glob("*.json"))


def _generator() -> ModuleType:
    """Return the script that writes `catalog.schema.json`."""
    path = ROOT / "script" / "generate_discovery_schema.py"
    spec = importlib.util.spec_from_file_location("generate_discovery_schema", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _raw(file: Path) -> dict[str, Any]:
    """Return a catalog file as JSON, before the schema saw it."""
    return json.loads(file.read_text(encoding="utf-8"))


def _entry(domain: str) -> CatalogEntry:
    """Return an entry of the real catalog."""
    return load_catalog()[domain]


def _valid() -> dict[str, Any]:
    """Return a catalog entry the schema takes, to break one piece at a time."""
    return _raw(CATALOG_PATH / "meshtastic.json")


def test_the_generated_schema_is_current() -> None:
    """The JSON Schema editors check entries with is the schema Spook loads them with."""
    generator = _generator()
    committed = generator.SCHEMA_FILE.read_text(encoding="utf-8")

    assert committed == generator.generate(), (
        "catalog.schema.json is out of date, run "
        "`uv run python script/generate_discovery_schema.py`"
    )


def test_every_entry_points_at_the_generated_schema() -> None:
    """An editor only checks an entry that says where its schema is."""
    for file in CATALOG_FILES:
        assert _raw(file)["$schema"] == "../catalog.schema.json", file.name


def test_the_catalog_has_the_first_entries() -> None:
    """The three entries of the first slice load, nothing left out."""
    assert set(load_catalog()) == {"homematicip_local", "meshtastic", "vaca"}


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_an_entry_is_named_after_its_domain(file: Path) -> None:
    """One file per integration, named after it."""
    assert _raw(file)["domain"] == file.stem


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_an_entry_is_not_for_a_built_in_integration(file: Path) -> None:
    """A custom integration with the name of a built-in one replaces it."""
    components = Path(homeassistant.components.__file__).parent
    assert not (components / file.stem / "manifest.json").is_file()


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_every_rule_says_why(file: Path) -> None:
    """Each rule carries the line upstream that makes it right."""
    for rule in _raw(file)["rules"]:
        assert rule.get("evidence"), f"{file.name}: a rule has no evidence"


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_every_rule_matches_a_fixture(file: Path) -> None:
    """Every rule has a device it is for, as that device announces itself."""
    entry = _entry(file.stem)
    matches = fixtures(entry.domain, "matches")
    infos = [zeroconf_info(fixture) for fixture in matches if not is_dhcp(fixture)]
    requests = [dhcp_info(fixture) for fixture in matches if is_dhcp(fixture)]

    for rule in entry.zeroconf:
        assert any(zeroconf_rule_matches(rule, info) for info in infos), (
            f"{file.name}: no fixture matches the rule for {rule.type}"
        )

    for dhcp_rule in entry.dhcp:
        assert any(dhcp_rule_matches(dhcp_rule, info) for info in requests), (
            f"{file.name}: no fixture matches the rule for {dhcp_rule.macaddress}"
        )


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_no_look_alike_matches(file: Path) -> None:
    """A device that only looks like it is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes")

    assert look_alikes, f"{file.name} has no look-alike"
    for fixture in look_alikes:
        if is_dhcp(fixture):
            assert not dhcp_entry_matches(entry, dhcp_info(fixture)), fixture["about"]
        else:
            assert not zeroconf_entry_matches(entry, zeroconf_info(fixture)), fixture[
                "about"
            ]


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_every_protocol_of_an_entry_has_a_look_alike(file: Path) -> None:
    """A rule is only as good as the device it turns away, per protocol."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes")

    if entry.zeroconf:
        assert any(not is_dhcp(fixture) for fixture in look_alikes), file.name
    if entry.dhcp:
        assert any(is_dhcp(fixture) for fixture in look_alikes), file.name


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_no_built_in_integration_claims_a_match(file: Path) -> None:
    """Spook never suggests a device Home Assistant has an integration for."""
    for fixture in fixtures(file.stem, "matches"):
        if is_dhcp(fixture):
            claimed_by = dhcp_claimed_by(DHCP, dhcp_info(fixture))
        else:
            claimed_by = zeroconf_claimed_by(ZEROCONF, zeroconf_info(fixture))
        assert claimed_by is None, fixture["about"]


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_no_rule_takes_a_type_a_built_in_integration_takes_whole(file: Path) -> None:
    """A service type Home Assistant matches without any condition is not Spook's."""
    for rule in _entry(file.stem).zeroconf:
        unconditional = [
            matcher["domain"]
            for matcher in ZEROCONF.get(rule.type, [])
            if "name" not in matcher and "properties" not in matcher
        ]
        assert not unconditional, f"{rule.type} is taken by {unconditional}"


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_no_rule_takes_a_block_a_built_in_integration_takes_whole(file: Path) -> None:
    """A MAC block Home Assistant matches without a host name is not Spook's.

    By its first six characters, the way Home Assistant's DHCP discovery
    looks at a block.
    """
    for rule in _entry(file.stem).dhcp:
        unconditional = [
            matcher["domain"]
            for matcher in DHCP
            if "hostname" not in matcher
            and str(matcher.get("macaddress", ""))[:6] == rule.macaddress[:6]
        ]
        assert not unconditional, f"{rule.macaddress} is taken by {unconditional}"


def test_every_entry_has_fixtures() -> None:
    """No fixtures for an entry that is gone, and none missing for one that is there."""
    assert {path.name for path in FIXTURES.iterdir() if path.is_dir()} == {
        file.stem for file in CATALOG_FILES
    }


@pytest.mark.parametrize(
    ("change", "where"),
    [
        (lambda entry: entry.update(verify="philips_airpurifier_coap"), "verify"),
        (lambda entry: entry["rules"][0].update(verify="anything"), "rules"),
        (lambda entry: entry["rules"][0].update({"class": "c"}), "rules"),
        (lambda entry: entry["rules"][0].update(require=[]), "rules"),
        (lambda entry: entry["rules"][1].pop("require"), "rules"),
        (lambda entry: entry["rules"][1]["match"].update(name="Meshtastic*"), "rules"),
        (lambda entry: entry["rules"][0].update(protocol="usb"), "rules"),
        (lambda entry: entry.update(schema_version=2), "schema_version"),
        (lambda entry: entry["reviewed"].pop("evidence"), "reviewed"),
        (lambda entry: entry["reviewed"].update(manifest_sha256="abc"), "reviewed"),
        (lambda entry: entry.update(rules=[]), "rules"),
        (lambda entry: entry.update(repository="meshtastic"), "repository"),
    ],
    ids=[
        "a verifier",
        "a verifier on a rule",
        "a class that never makes it in",
        "a checked rule without checks",
        "class b without checks",
        "a name pattern that can never match",
        "a protocol Spook does not listen to",
        "a schema version from the future",
        "a review without evidence",
        "a hash that is not one",
        "no rules",
        "a repository without its owner",
    ],
)
def test_the_schema_turns_away(change: Any, where: str) -> None:
    """The schema is closed: what it does not know is an error, not ignored."""
    entry = _valid()
    change(entry)

    with pytest.raises(probatio.Invalid) as err:
        CATALOG_ENTRY(entry)

    assert where in str(err.value)


def _dhcp_rule(**changes: Any) -> dict[str, Any]:
    """Return a DHCP rule the schema takes, with what a test changes in it."""
    rule: dict[str, Any] = {
        "protocol": "dhcp",
        "match": {"macaddress": "02DEAD*", "hostname": "ghost-*"},
        "class": "a",
        "evidence": "config_flow.py:1, the flow takes every device it is handed",
    }
    rule.update(changes)
    return rule


def test_the_schema_takes_a_dhcp_rule() -> None:
    """A MAC block, a host name pattern on top, exact on its matcher."""
    entry = _valid()
    entry["rules"].append(_dhcp_rule())
    entry["rules"].append(_dhcp_rule(match={"macaddress": "02DEADBEEF01"}))

    assert CATALOG_ENTRY(entry)


@pytest.mark.parametrize(
    "rule",
    [
        _dhcp_rule(match={"hostname": "ghost-*"}),
        _dhcp_rule(match={"macaddress": "02DEA*"}),
        _dhcp_rule(match={"macaddress": "*"}),
        _dhcp_rule(match={"macaddress": "02dead*"}),
        _dhcp_rule(match={"macaddress": "02:DE:AD*"}),
        _dhcp_rule(match={"macaddress": "02DEAD*", "hostname": "Ghost-*"}),
        _dhcp_rule(match={"macaddress": "02DEAD*", "registered_devices": True}),
        _dhcp_rule(**{"class": "b"}),
        _dhcp_rule(require=[{"check": "name_equals", "value": "ghost"}]),
    ],
    ids=[
        "a host name alone",
        "less than a whole block",
        "any address",
        "an address in lower case",
        "an address with separators",
        "a host name pattern that can never match",
        "devices an integration has already",
        "a check that does not exist for DHCP",
        "a zeroconf check",
    ],
)
def test_the_schema_turns_away_a_dhcp_rule(rule: dict[str, Any]) -> None:
    """A DHCP rule starts from a whole MAC block, and is exact on its matcher."""
    entry = _valid()
    entry["rules"].append(rule)

    with pytest.raises(probatio.Invalid) as err:
        CATALOG_ENTRY(entry)

    assert "rules" in str(err.value)


def test_a_dhcp_rule_loads_into_what_discovery_works_with(tmp_path: Path) -> None:
    """The DHCP rules of an entry, next to its zeroconf rules."""
    entry = _valid()
    entry["rules"].append(_dhcp_rule())
    (tmp_path / "meshtastic.json").write_text(json.dumps(entry), encoding="utf-8")

    loaded = load_catalog(tmp_path)["meshtastic"]

    assert loaded.dhcp == (DhcpRule(macaddress="02DEAD*", hostname="ghost-*"),)
    assert [rule.type for rule in loaded.zeroconf] == [
        "_meshtastic._tcp.local.",
        "_http._tcp.local.",
    ]


def test_a_broken_entry_is_left_out_and_the_others_keep_working(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """One typo does not take down the rest of the catalog."""
    (tmp_path / "meshtastic.json").write_text(json.dumps(_valid()), encoding="utf-8")
    broken = _raw(CATALOG_PATH / "vaca.json")
    broken["rules"][0]["class"] = "d"
    (tmp_path / "vaca.json").write_text(json.dumps(broken), encoding="utf-8")
    (tmp_path / "not_json.json").write_text("{", encoding="utf-8")

    with caplog.at_level(logging.ERROR):
        catalog = load_catalog(tmp_path)

    assert set(catalog) == {"meshtastic"}
    assert "vaca.json is left out" in caplog.text
    assert "not_json.json is left out" in caplog.text


def test_an_entry_in_the_wrong_file_is_left_out(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A file named after another domain is a copy that was not finished."""
    (tmp_path / "vaca.json").write_text(json.dumps(_valid()), encoding="utf-8")

    with caplog.at_level(logging.ERROR):
        assert not load_catalog(tmp_path)

    assert "it is for meshtastic" in caplog.text


def test_an_entry_for_a_domain_home_assistant_gained_is_left_out(
    tmp_path: Path,
) -> None:
    """Once Home Assistant has the integration built in, its discovery is the answer."""
    entry = _valid()
    entry["domain"] = "wled"
    (tmp_path / "wled.json").write_text(json.dumps(entry), encoding="utf-8")

    assert not load_catalog(tmp_path)


def test_an_entry_loads_into_what_discovery_works_with() -> None:
    """The fields discovery uses, from the file, and nothing it does not."""
    entry = _entry("meshtastic")

    assert entry.repository == "meshtastic/home-assistant"
    assert entry.author == "meshtastic"
    assert entry.repository_url == "https://github.com/meshtastic/home-assistant"
    assert entry.device == "Meshtastic radio"
    assert [rule.type for rule in entry.zeroconf] == [
        "_meshtastic._tcp.local.",
        "_http._tcp.local.",
    ]
