"""Tests for the discovery catalog: its schema, its entries, and what a schema cannot say."""

from __future__ import annotations

from dataclasses import replace
import importlib.util
import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any

import probatio
import pytest

import homeassistant.components
from homeassistant.generated.bluetooth import BLUETOOTH
from homeassistant.generated.dhcp import DHCP
from homeassistant.generated.ssdp import SSDP
from homeassistant.generated.zeroconf import ZEROCONF
from homeassistant.setup import async_setup_component

from custom_components.spook.discovery import entries
from custom_components.spook.discovery.entries import (
    CATALOG_PATH,
    CatalogEntry,
    Check,
    DhcpRule,
    load_catalog,
)
from custom_components.spook.discovery.infrared import read_rule
from custom_components.spook.discovery.listeners.infrared import InfraredListener
from custom_components.spook.discovery.matching import (
    bluetooth_claimed_by,
    bluetooth_entry_matches,
    bluetooth_rule_matches,
    dhcp_claimed_by,
    dhcp_entry_matches,
    dhcp_rule_matches,
    ssdp_claimed_by,
    ssdp_entry_matches,
    ssdp_rule_matches,
    apps_entry_matches,
    apps_rule_matches,
    zeroconf_claimed_by,
    zeroconf_entry_matches,
    zeroconf_rule_matches,
)
from custom_components.spook.discovery.schema import CATALOG_ENTRY

from .helpers import (
    FIXTURES,
    app_message,
    bluetooth_info,
    dhcp_info,
    fixtures,
    ssdp_info,
    zeroconf_info,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from types import ModuleType

ROOT = Path(__file__).parents[2]
CATALOG_FILES = sorted(CATALOG_PATH.glob("*.json"))

# Entries of integrations to install from the Marketplace, and of ones Home
# Assistant has built in. Those have no repository, and only infrared rules.
MARKETPLACE_FILES = [
    file
    for file in CATALOG_FILES
    if "repository" in json.loads(file.read_text(encoding="utf-8"))
]
BUILT_IN_FILES = [file for file in CATALOG_FILES if file not in MARKETPLACE_FILES]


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


def _home_assistant_has(domain: str) -> bool:
    """Return whether the Home Assistant under test has an integration."""
    components = Path(homeassistant.components.__file__).parent
    return (components / domain / "manifest.json").is_file()


def _ssdp_rule(match: dict[str, str]) -> dict[str, Any]:
    """Return an SSDP rule with a matcher, to break."""
    return {"protocol": "ssdp", "match": match, "class": "a", "evidence": "x"}


def _apps_rule(match: dict[str, str]) -> dict[str, Any]:
    """Return an apps rule with a matcher, to break."""
    return {"protocol": "apps", "match": match, "class": "a", "evidence": "x"}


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
    """Every entry loads, nothing left out.

    One Home Assistant has built in only once Home Assistant has it.
    """
    assert set(load_catalog()) == {
        file.stem for file in BUILT_IN_FILES if _home_assistant_has(file.stem)
    } | {
        "2n_intercom",
        "ab_ble_gateway",
        "acit",
        "acova_timerprog",
        "adam_audio",
        "aer_smartmatic",
        "apple_homeview",
        "arcadia_lumenize",
        "aromadd",
        "artsauna_ble",
        "atflee",
        "azimut_energy",
        "balans",
        "bedjet",
        "bindicator",
        "birdie",
        "bitfocus_companion",
        "blanco_unit_ha",
        "bms_ble",
        "bold",
        "bora_one",
        "botslab360",
        "btr5",
        "cala",
        "cameraui",
        "cdwx8",
        "chihiros",
        "daikin_br",
        "daikin_madoka",
        "danfoss_eco",
        "dars_remote_id",
        "davis_weatherlink_live",
        "desky_desk",
        "difluid_scale",
        "domintell",
        "ecovacs_winbot",
        "ef_ble",
        "ember_mug",
        "enecess",
        "energomera_ble",
        "energyme",
        "enocean_ble",
        "espruino",
        "evakool",
        "fcast",
        "fellow_stagg_ekg_pro",
        "festool_connected",
        "flamerite",
        "fp_smart_connect",
        "freeds",
        "furby_connect",
        "gardena_smart_local_preview",
        "gbs_control",
        "genial_t31",
        "glowrium",
        "ha_braun_ble",
        "hcu_integration",
        "homematicip_local",
        "homewhiz",
        "homey_hass",
        "homgar_ble",
        "honda_generator",
        "huesyncbox",
        "hughes_power_watchdog",
        "hyperhdr",
        "ibepower",
        "idotmatrix",
        "infuse",
        "inkbird_thermometer",
        "innoxel",
        "ipmi",
        "junghome_ble",
        "jura",
        "kathrein_wallbox",
        "keba_keenergy",
        "keba_p40",
        "kef_connector",
        "kube",
        "kubu",
        "lego_power",
        "letratag",
        "lightwave_smart",
        "luke_roberts",
        "marstek_ct",
        "masterbuilt_ble",
        "matic_robot",
        "meshtastic",
        "mitsubishi_wf_rac",
        "ml_localservice",
        "mlgw",
        "nescafe_ble",
        "nespresso",
        "ooler",
        "openhasp",
        "otodata_ble",
        "pax_ble",
        "petkit_ble",
        "petoneer_smartdot",
        "pitboss",
        "plaiiinlight",
        "plejd",
        "poolside",
        "powerbaas",
        "powerpal_direct",
        "powerroam_ble",
        "protimeter_ble",
        "prusa_connect",
        "pura",
        "quietcool_ble",
        "ranzenpost",
        "ravlight",
        "renpho_food_scale",
        "salt_sentry",
        "salter",
        "secomat",
        "skykettle",
        "sleepytroll",
        "so_diffuser_ble",
        "sofabaton_hub",
        "sofabaton_x1s",
        "soilx",
        "solarbuffer",
        "sonoff",
        "splashme",
        "sproutlink",
        "stagg_ekg_plus",
        "sungrow",
        "sunlit",
        "svago",
        "svs_subwoofer",
        "syncleo",
        "terma_moa_blue",
        "teufel_lan",
        "tewke",
        "thermoworks_bt",
        "triki",
        "truenas_link",
        "tryfi",
        "tuiss2ha",
        "turntouch",
        "ulanzi_light",
        "unfoldedcircle",
        "universal_bf700_ble_scale",
        "unraid_management_agent",
        "upgrait_heatcontrol",
        "upright_go2",
        "vaca",
        "vatra",
        "veloretti_ble",
        "vestaboard",
        "vimar_byme_plus",
        "violet_pool_controller",
        "vogels_motion_mount_ble",
        "volcano_hybrid",
        "votronic_ble",
        "warp_charger",
        "wattpilot_flex",
        "welock_ble",
        "winkhaus_doorclient",
        "wiser",
        "wyze_floor_lamp",
        "xiaomi_home",
        "yandex_station",
        "yeelock",
        "yi_hack",
        "z2m_tracker",
        "zendure_restapi",
        "zeptrion_air",
    }


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_an_entry_is_named_after_its_domain(file: Path) -> None:
    """One file per integration, named after it."""
    assert _raw(file)["domain"] == file.stem


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_an_entry_is_not_for_a_built_in_integration(file: Path) -> None:
    """A custom integration with the name of a built-in one replaces it."""
    components = Path(homeassistant.components.__file__).parent
    assert not (components / file.stem / "manifest.json").is_file()


@pytest.mark.parametrize("file", CATALOG_FILES, ids=lambda file: file.stem)
def test_every_rule_says_why(file: Path) -> None:
    """Each rule carries the line upstream that makes it right."""
    for rule in _raw(file)["rules"]:
        assert rule.get("evidence"), f"{file.name}: a rule has no evidence"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_rule_matches_a_fixture(file: Path) -> None:
    """Every rule has a device it is for, as that device announces itself."""
    entry = _entry(file.stem)
    infos = [zeroconf_info(fixture) for fixture in fixtures(entry.domain, "matches")]

    for rule in entry.zeroconf:
        assert any(zeroconf_rule_matches(rule, info) for info in infos), (
            f"{file.name}: no fixture matches the rule for {rule.type}"
        )


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_look_alike_matches(file: Path) -> None:
    """A device that only looks like it is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes")

    assert look_alikes or not entry.zeroconf, f"{file.name} has no look-alike"
    for fixture in look_alikes:
        assert not zeroconf_entry_matches(entry, zeroconf_info(fixture)), fixture[
            "about"
        ]


# Devices more than one entry fits, by the entries. The card of such a
# device offers a choice, so a new pair is a decision, not an accident: it
# goes here, and each entry of it still clears the trust bar on its own.
SHARED_MATCHES = {
    frozenset({"sofabaton_hub", "sofabaton_x1s"}),
}


def _fits(catalog: dict[str, CatalogEntry], protocol: str, fixture: Any) -> set[str]:
    """Return the entries a fixture of a protocol matches."""
    if protocol == "ssdp":
        info = ssdp_info(fixture)
        return {e.domain for e in catalog.values() if ssdp_entry_matches(e, info)}

    if protocol == "bluetooth":
        ble = bluetooth_info(fixture)
        return {e.domain for e in catalog.values() if bluetooth_entry_matches(e, ble)}

    if protocol == "dhcp":
        request = dhcp_info(fixture)
        return {e.domain for e in catalog.values() if dhcp_entry_matches(e, request)}

    if protocol == "apps":
        service, message = app_message(fixture)
        return {
            e.domain
            for e in catalog.values()
            if apps_entry_matches(e, service, message)
        }

    announcement = zeroconf_info(fixture)
    return {
        e.domain for e in catalog.values() if zeroconf_entry_matches(e, announcement)
    }


def test_a_device_that_fits_more_than_one_entry_is_known() -> None:
    """Every fixture another entry matches too is one of the known pairs."""
    catalog = load_catalog()
    shared: set[frozenset[str]] = set()

    for file in CATALOG_FILES:
        for protocol in ("zeroconf", "ssdp", "bluetooth", "dhcp", "apps"):
            for fixture in fixtures(file.stem, "matches", protocol):
                if len(fits := _fits(catalog, protocol, fixture)) > 1:
                    shared.add(frozenset(fits))

    assert shared == SHARED_MATCHES


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_built_in_integration_claims_a_match(file: Path) -> None:
    """Spook never suggests a device Home Assistant has an integration for."""
    for fixture in fixtures(file.stem, "matches"):
        assert zeroconf_claimed_by(ZEROCONF, zeroconf_info(fixture)) is None, fixture[
            "about"
        ]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_rule_takes_a_type_a_built_in_integration_takes_whole(file: Path) -> None:
    """A service type Home Assistant matches without any condition is not Spook's."""
    for rule in _entry(file.stem).zeroconf:
        unconditional = [
            matcher["domain"]
            for matcher in ZEROCONF.get(rule.type, [])
            if "name" not in matcher and "properties" not in matcher
        ]
        assert not unconditional, f"{rule.type} is taken by {unconditional}"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_ssdp_rule_matches_a_fixture(file: Path) -> None:
    """Every SSDP rule has a device it is for, as that device announces itself."""
    entry = _entry(file.stem)
    infos = [
        ssdp_info(fixture) for fixture in fixtures(entry.domain, "matches", "ssdp")
    ]

    for rule in entry.ssdp:
        assert any(ssdp_rule_matches(rule, info) for info in infos), (
            f"{file.name}: no fixture matches the SSDP rule {dict(rule.match)}"
        )


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_ssdp_look_alike_matches(file: Path) -> None:
    """An SSDP device that only looks like it is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes", "ssdp")

    assert look_alikes or not entry.ssdp, f"{file.name} has no SSDP look-alike"
    for fixture in look_alikes:
        assert not ssdp_entry_matches(entry, ssdp_info(fixture)), fixture["about"]


def _without(rule: Any, index: int) -> Any:
    """Return a rule with one of its checks taken out."""
    return replace(rule, require=rule.require[:index] + rule.require[index + 1 :])


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_check_has_a_look_alike_only_it_turns_away(file: Path) -> None:
    """A check nothing fails on could sit in an entry and do nothing, unnoticed.

    So for every check there is a look-alike that passes the rest of its
    rule and only fails on that check.
    """
    entry = _entry(file.stem)
    protocols: list[tuple[Any, Any, list[Any]]] = [
        (
            entry.zeroconf,
            zeroconf_rule_matches,
            [zeroconf_info(each) for each in fixtures(entry.domain, "look_alikes")],
        ),
        (
            entry.ssdp,
            ssdp_rule_matches,
            [ssdp_info(each) for each in fixtures(entry.domain, "look_alikes", "ssdp")],
        ),
        (
            entry.bluetooth,
            bluetooth_rule_matches,
            [
                bluetooth_info(each)
                for each in fixtures(entry.domain, "look_alikes", "bluetooth")
            ],
        ),
        (
            entry.apps,
            lambda rule, message: apps_rule_matches(rule, *message),
            [
                app_message(each)
                for each in fixtures(entry.domain, "look_alikes", "apps")
            ],
        ),
    ]

    for rules, rule_matches, look_alikes in protocols:
        for rule in rules:
            for index, check in enumerate(rule.require):
                without = _without(rule, index)
                assert any(
                    rule_matches(without, info) and not rule_matches(rule, info)
                    for info in look_alikes
                ), f"{file.name}: no look-alike only the check {check} turns away"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_built_in_integration_claims_an_ssdp_match(file: Path) -> None:
    """Spook never suggests an SSDP device Home Assistant has an integration for."""
    for fixture in fixtures(file.stem, "matches", "ssdp"):
        assert ssdp_claimed_by(SSDP, ssdp_info(fixture)) is None, fixture["about"]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_bluetooth_rule_matches_a_fixture(file: Path) -> None:
    """Every Bluetooth rule has a device it is for, as that device advertises."""
    entry = _entry(file.stem)
    infos = [
        bluetooth_info(fixture)
        for fixture in fixtures(entry.domain, "matches", "bluetooth")
    ]

    for rule in entry.bluetooth:
        assert any(bluetooth_rule_matches(rule, info) for info in infos), (
            f"{file.name}: no fixture matches the Bluetooth rule {rule.matcher}"
        )


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_bluetooth_fixture_matches(file: Path) -> None:
    """A fixture that should match, and does not, is a test that tests nothing."""
    entry = _entry(file.stem)

    for fixture in fixtures(entry.domain, "matches", "bluetooth"):
        assert bluetooth_entry_matches(entry, bluetooth_info(fixture)), fixture["about"]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_bluetooth_look_alike_matches(file: Path) -> None:
    """A Bluetooth device that only looks like it is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes", "bluetooth")

    assert look_alikes or not entry.bluetooth, (
        f"{file.name} has no Bluetooth look-alike"
    )
    for fixture in look_alikes:
        assert not bluetooth_entry_matches(entry, bluetooth_info(fixture)), fixture[
            "about"
        ]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_built_in_integration_claims_a_bluetooth_match(file: Path) -> None:
    """Spook never suggests a Bluetooth device Home Assistant has an integration for."""
    for fixture in fixtures(file.stem, "matches", "bluetooth"):
        claimed_by = bluetooth_claimed_by(BLUETOOTH, bluetooth_info(fixture))
        assert claimed_by is None, f"{fixture['about']}: claimed by {claimed_by}"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_bluetooth_rule_is_one_of_a_built_in_integration(file: Path) -> None:
    """A Bluetooth matcher Home Assistant already has is not Spook's to suggest."""
    built_in = [
        {key: value for key, value in matcher.items() if key != "domain"}
        for matcher in BLUETOOTH
    ]
    for rule in _entry(file.stem).bluetooth:
        assert rule.matcher not in built_in, f"{rule.matcher} is built in"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_dhcp_rule_matches_a_fixture(file: Path) -> None:
    """Every DHCP rule has a device it is for, as that device asks for an address."""
    entry = _entry(file.stem)
    infos = [
        dhcp_info(fixture) for fixture in fixtures(entry.domain, "matches", "dhcp")
    ]

    for rule in entry.dhcp:
        assert any(dhcp_rule_matches(rule, info) for info in infos), (
            f"{file.name}: no fixture matches the DHCP rule for {rule.macaddress}"
        )


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_dhcp_look_alike_matches(file: Path) -> None:
    """A device on the same block that is something else is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes", "dhcp")

    assert look_alikes or not entry.dhcp, f"{file.name} has no DHCP look-alike"
    for fixture in look_alikes:
        assert not dhcp_entry_matches(entry, dhcp_info(fixture)), fixture["about"]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_built_in_integration_claims_a_dhcp_match(file: Path) -> None:
    """Spook never suggests a DHCP device Home Assistant has an integration for."""
    for fixture in fixtures(file.stem, "matches", "dhcp"):
        assert dhcp_claimed_by(DHCP, dhcp_info(fixture)) is None, fixture["about"]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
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


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_every_apps_rule_matches_a_fixture(file: Path) -> None:
    """Every apps rule has an app it is for, as the Supervisor lists its message."""
    entry = _entry(file.stem)
    messages = [
        app_message(fixture) for fixture in fixtures(entry.domain, "matches", "apps")
    ]

    for rule in entry.apps:
        assert any(
            apps_rule_matches(rule, service, info) for service, info in messages
        ), f"{file.name}: no fixture matches the apps rule for {rule.service}"


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_no_apps_look_alike_matches(file: Path) -> None:
    """An app that only looks like it is never suggested."""
    entry = _entry(file.stem)
    look_alikes = fixtures(entry.domain, "look_alikes", "apps")

    assert look_alikes or not entry.apps, f"{file.name} has no apps look-alike"
    for fixture in look_alikes:
        assert not apps_entry_matches(entry, *app_message(fixture)), fixture["about"]


@pytest.mark.parametrize("file", MARKETPLACE_FILES, ids=lambda file: file.stem)
def test_an_app_names_the_integration_of_its_entry(file: Path) -> None:
    """An app asks for an integration by its domain, so a rule is for its own."""
    for rule in _entry(file.stem).apps:
        assert rule.service == file.stem


def test_every_entry_has_fixtures() -> None:
    """No fixtures for an entry that is gone, and none missing for one that is there."""
    assert {path.name for path in FIXTURES.iterdir() if path.is_dir()} == {
        file.stem for file in CATALOG_FILES
    }


def test_the_schema_takes_a_hash_for_another_cited_file() -> None:
    """A helper the evidence cites gets its hash next to the two every review has."""
    entry = _valid()
    entry["reviewed"]["other_files_sha256"] = {"helpers/zeroconf.py": "0" * 64}

    assert CATALOG_ENTRY(entry)["reviewed"]["other_files_sha256"] == {
        "helpers/zeroconf.py": "0" * 64
    }


def test_the_schema_takes_an_underscore_inside_a_service_name() -> None:
    """Home Assistant browses those too, like `_philipstv_rpc._tcp.local.`."""
    entry = _valid()
    entry["rules"][0]["match"]["type"] = "_matic_hermes._tcp.local."

    assert CATALOG_ENTRY(entry)["rules"][0]["match"]["type"] == (
        "_matic_hermes._tcp.local."
    )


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
        (
            lambda entry: entry["rules"][0]["match"].update(
                type="__meshtastic._tcp.local."
            ),
            "rules",
        ),
        (lambda entry: entry.update(schema_version=3), "schema_version"),
        (lambda entry: entry["reviewed"].pop("evidence"), "reviewed"),
        (lambda entry: entry["reviewed"].update(manifest_sha256="abc"), "reviewed"),
        (lambda entry: entry.update(rules=[]), "rules"),
        (lambda entry: entry.update(repository="meshtastic"), "repository"),
        (lambda entry: entry.update(rules=[_ssdp_rule({})]), "rules"),
        (
            lambda entry: entry.update(rules=[_ssdp_rule({"modelName": "OpenCCU"})]),
            "rules",
        ),
        (
            lambda entry: entry.update(rules=[_ssdp_rule({"Manufacturer": "OpenCCU"})]),
            "rules",
        ),
        (lambda entry: entry.update(rules=[_ssdp_rule({"st": ""})]), "rules"),
        (
            lambda entry: entry.update(
                rules=[{**_ssdp_rule({"st": "urn:x"}), "class": "b"}]
            ),
            "rules",
        ),
        (
            lambda entry: entry["reviewed"].update(
                other_files_sha256={"config_flow.py": "0" * 64}
            ),
            "reviewed",
        ),
        (
            lambda entry: entry["reviewed"].update(
                other_files_sha256={"manifest.json": "0" * 64}
            ),
            "reviewed",
        ),
        (
            lambda entry: entry["reviewed"].update(other_files_sha256={}),
            "reviewed",
        ),
        (
            lambda entry: entry["reviewed"].update(
                other_files_sha256={"helpers.py": "abc"}
            ),
            "reviewed",
        ),
        (
            lambda entry: entry.update(rules=[_apps_rule({"service": "Meshtastic"})]),
            "rules",
        ),
        (
            lambda entry: entry.update(
                rules=[{**_apps_rule({"service": "meshtastic"}), "class": "b"}]
            ),
            "rules",
        ),
        (
            lambda entry: entry.update(
                rules=[
                    {
                        **_apps_rule({"service": "meshtastic"}),
                        "require": [{"check": "name_equals", "value": "x"}],
                        "class": "b",
                    }
                ]
            ),
            "rules",
        ),
        (
            lambda entry: entry.update(
                rules=[
                    {
                        **_apps_rule({"service": "meshtastic"}),
                        "require": [{"check": "config_equals", "key": "token"}],
                        "class": "b",
                    }
                ]
            ),
            "rules",
        ),
    ],
    ids=[
        "a verifier",
        "a verifier on a rule",
        "a class that never makes it in",
        "a checked rule without checks",
        "class b without checks",
        "a name pattern that can never match",
        "a protocol Spook does not listen to",
        "a service name that starts with two underscores",
        "a schema version from the future",
        "a review without evidence",
        "a hash that is not one",
        "no rules",
        "a repository without its owner",
        "an SSDP rule without a matcher",
        "an SSDP rule Home Assistant never looks up",
        "an SSDP key spelled other than Home Assistant spells it",
        "an SSDP value that is empty",
        "an SSDP rule that claims checks it does not have",
        "a second hash for the config flow",
        "a second hash for the manifest",
        "other files, but none",
        "another file with a hash that is not one",
        "an app service that is no domain",
        "an apps rule that claims checks it does not have",
        "a zeroconf check on an apps rule",
        "a check that would read an app's secrets",
    ],
)
def test_the_schema_turns_away(change: Any, where: str) -> None:
    """The schema is closed: what it does not know is an error, not ignored."""
    entry = _valid()
    change(entry)

    with pytest.raises(probatio.Invalid) as err:
        CATALOG_ENTRY(entry)

    assert where in str(err.value)


def _bluetooth_match(entry: dict[str, Any]) -> dict[str, Any]:
    """Return the match of the Bluetooth rule of an entry."""
    return next(
        rule["match"] for rule in entry["rules"] if rule["protocol"] == "bluetooth"
    )


def _bluetooth_rule(entry: dict[str, Any]) -> dict[str, Any]:
    """Return the Bluetooth rule of an entry."""
    return next(rule for rule in entry["rules"] if rule["protocol"] == "bluetooth")


@pytest.mark.parametrize(
    "change",
    [
        lambda entry: _bluetooth_match(entry).pop("service_uuid"),
        lambda entry: _bluetooth_match(entry).update(local_name="EF*"),
        lambda entry: _bluetooth_match(entry).update(local_name="E?-X"),
        lambda entry: _bluetooth_match(entry).update(manufacturer_data_start=[19]),
        lambda entry: _bluetooth_match(entry).update(manufacturer_id=65536),
        lambda entry: _bluetooth_match(entry).update(
            manufacturer_id=46517, manufacturer_data_start=[256]
        ),
        lambda entry: _bluetooth_match(entry).update(
            service_uuid="6BA1B218-15A8-461F-9FA8-5DCAE273EAFD"
        ),
        lambda entry: _bluetooth_match(entry).update(address="AA:BB:CC:DD:EE:FF"),
        lambda entry: _bluetooth_rule(entry).update({"class": "b"}),
        lambda entry: _bluetooth_rule(entry).update(
            require=[{"check": "rssi_at_least", "value": -90}]
        ),
        lambda entry: _bluetooth_rule(entry).update(
            {"class": "b", "require": [{"check": "name_equals", "value": "Mesh"}]}
        ),
    ],
    ids=[
        "a matcher that matches every device in range",
        "a name pattern too broad for Home Assistant",
        "a wildcard in the first three characters",
        "the start of manufacturer data without its manufacturer",
        "a manufacturer ID that does not fit in two bytes",
        "a byte that is not one",
        "a UUID in capitals, which never matches",
        "an address, which a rule for every such device never has",
        "a checked Bluetooth rule without checks",
        "checks on an exact Bluetooth rule",
        "a zeroconf check on a Bluetooth rule",
    ],
)
def test_the_schema_turns_away_a_bluetooth_rule(change: Any) -> None:
    """A Bluetooth rule is Home Assistant's own matcher, and a safe one."""
    entry = _valid()
    change(entry)

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def _checked_rule(protocol: str, check: dict[str, Any]) -> dict[str, Any]:
    """Return a checked rule of a protocol, with one check."""
    match: dict[str, Any] = {
        "zeroconf": {"type": "_thing._tcp.local."},
        "ssdp": {"manufacturer": "Thing Maker"},
        "bluetooth": {"manufacturer_id": 986},
    }[protocol]
    return {
        "protocol": protocol,
        "match": match,
        "require": [check],
        "class": "b",
        "evidence": "config_flow.py:1, the flow checks the same",
    }


@pytest.mark.parametrize(
    ("protocol", "check"),
    [
        ("zeroconf", {"check": "name_starts_with", "value": "WiserHeat"}),
        (
            "zeroconf",
            {"check": "property_part", "key": "id", "separator": ";", "index": 0},
        ),
        ("zeroconf", {"check": "property_shape", "key": "sn", "shape": "digits"}),
        ("zeroconf", {"check": "property_shape", "key": "mac", "shape": "mac"}),
        ("zeroconf", {"check": "hostname_starts_with", "value": "zapp-"}),
        ("zeroconf", {"check": "address", "value": "ipv4"}),
        ("ssdp", {"check": "field_shape", "key": "serialNumber", "shape": "mac"}),
        ("ssdp", {"check": "field_shape", "key": "serialNumber", "shape": "digits"}),
        ("bluetooth", {"check": "address_starts_with", "value": "E2:15:"}),
        ("bluetooth", {"check": "address_starts_with", "value": "E2:15:00"}),
        ("bluetooth", {"check": "name_ends_with_address"}),
        (
            "bluetooth",
            {
                "check": "service_data_byte",
                "uuid": "0000fe39-0000-1000-8000-00805f9b34fb",
                "index": 0,
                "values": [1, 6],
                "min_length": 2,
            },
        ),
        (
            "bluetooth",
            {
                "check": "service_data_byte",
                "uuid": "0000fe39-0000-1000-8000-00805f9b34fb",
                "index": 3,
                "values": [255],
            },
        ),
        ("bluetooth", {"check": "rssi_at_least", "value": -90}),
    ],
)
def test_the_schema_takes_a_check(protocol: str, check: dict[str, Any]) -> None:
    """Every check of the closed list, on the protocol it is for."""
    entry = _valid()
    entry["rules"] = [_checked_rule(protocol, check)]

    CATALOG_ENTRY(entry)


@pytest.mark.parametrize(
    ("protocol", "check"),
    [
        ("zeroconf", {"check": "name_starts_with", "value": ""}),
        ("zeroconf", {"check": "property_part", "key": "id", "separator": ";"}),
        (
            "zeroconf",
            {"check": "property_part", "key": "id", "separator": ";", "index": -1},
        ),
        (
            "zeroconf",
            {"check": "property_part", "key": "id", "separator": "", "index": 0},
        ),
        ("zeroconf", {"check": "property_shape", "key": "sn", "shape": "[0-9]+"}),
        (
            "zeroconf",
            {"check": "property_shape", "key": "sn", "shape": "digits", "length": 8},
        ),
        ("zeroconf", {"check": "property_shape", "key": "sn"}),
        ("zeroconf", {"check": "hostname_starts_with", "value": "ZAPP-"}),
        ("zeroconf", {"check": "address", "value": "ipv6"}),
        ("zeroconf", {"check": "address", "value": "ipv4", "not": True}),
        ("zeroconf", {"check": "field_shape", "key": "sn", "shape": "mac"}),
        ("ssdp", {"check": "property_shape", "key": "sn", "shape": "mac"}),
        ("ssdp", {"check": "field_shape", "key": "serialNumber", "shape": "hex"}),
        ("ssdp", {"check": "field_shape", "shape": "mac"}),
        ("bluetooth", {"check": "address_starts_with", "value": "e2:15:"}),
        ("bluetooth", {"check": "address_starts_with", "value": "E215"}),
        ("bluetooth", {"check": "address_starts_with", "value": ""}),
        ("bluetooth", {"check": "name_ends_with_address", "value": "DY"}),
        (
            "bluetooth",
            {"check": "service_data_byte", "uuid": "fe39", "index": 0, "values": [1]},
        ),
        (
            "bluetooth",
            {
                "check": "service_data_byte",
                "uuid": "0000fe39-0000-1000-8000-00805f9b34fb",
                "index": 0,
                "values": [],
            },
        ),
        (
            "bluetooth",
            {
                "check": "service_data_byte",
                "uuid": "0000fe39-0000-1000-8000-00805f9b34fb",
                "index": 0,
                "values": [256],
            },
        ),
        (
            "bluetooth",
            {
                "check": "service_data_byte",
                "uuid": "0000fe39-0000-1000-8000-00805f9b34fb",
                "values": [1],
            },
        ),
        ("bluetooth", {"check": "rssi_at_least", "value": "-90"}),
        ("bluetooth", {"check": "rssi_at_least", "value": -200}),
        ("bluetooth", {"check": "manufacturer_data_byte", "index": 12, "values": [48]}),
        ("zeroconf", {"check": "rssi_at_least", "value": -90}),
    ],
    ids=[
        "a prefix that is empty",
        "a part without its index",
        "a part counted from the end",
        "a part without a separator",
        "a pattern instead of a shape",
        "a length nothing needed yet",
        "a shape check without its shape",
        "a host name prefix with a capital, which can never match",
        "an address family nothing needed yet",
        "a check turned around, which nothing needed yet",
        "an SSDP check on a zeroconf rule",
        "a zeroconf check on an SSDP rule",
        "a shape Spook does not know",
        "a field check without its field",
        "an address prefix in lower case, which Home Assistant never hands over",
        "an address prefix without its colons",
        "an address prefix that is empty",
        "a value on a check that takes none",
        "a short UUID, which Home Assistant never hands over",
        "service data with no value to have",
        "a byte that is not one",
        "service data without its index",
        "a signal as text",
        "a signal no radio hears",
        "a check on manufacturer data, which nothing needed yet",
        "a Bluetooth check on a zeroconf rule",
    ],
)
def test_the_schema_turns_away_a_check(protocol: str, check: dict[str, Any]) -> None:
    """A check outside the closed list, or missing what it needs, is an error."""
    entry = _valid()
    entry["rules"] = [_checked_rule(protocol, check)]

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def test_the_schema_turns_away_checks_on_an_exact_ssdp_rule() -> None:
    """Class (a) is exact on its matcher alone, so it has no checks."""
    entry = _valid()
    rule = _checked_rule(
        "ssdp", {"check": "field_shape", "key": "serialNumber", "shape": "mac"}
    )
    entry["rules"] = [{**rule, "class": "a"}]

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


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


def test_an_app_rule_for_another_integration_is_left_out(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """An app names the integration it wants. A rule for another one is a mistake."""
    entry = _valid()
    entry["rules"].append(_apps_rule({"service": "lora_thing"}))
    (tmp_path / "meshtastic.json").write_text(json.dumps(entry), encoding="utf-8")

    with caplog.at_level(logging.ERROR):
        assert not load_catalog(tmp_path)

    assert "an app rule is for lora_thing" in caplog.text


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
    assert entry.ssdp == ()
    assert [rule.matcher for rule in entry.bluetooth] == [
        {"service_uuid": "6ba1b218-15a8-461f-9fa8-5dcae273eafd", "connectable": True}
    ]


def test_an_ssdp_rule_loads_next_to_a_zeroconf_one() -> None:
    """One entry, two protocols: each listener gets the rules of its own."""
    entry = _entry("homematicip_local")

    assert [rule.type for rule in entry.zeroconf] == ["_openccu-loom._tcp.local."]
    assert [dict(rule.match) for rule in entry.ssdp] == [
        {"manufacturer": "OpenCCU", "manufacturerURL": "https://openccu.de"}
    ]

    # The zeroconf rule finds the loom daemon, the SSDP one the CCU itself.
    assert entry.device == "OpenCCU loom daemon"
    assert [rule.device for rule in entry.ssdp] == ["OpenCCU"]


def test_checks_load_with_all_they_say() -> None:
    """A check reaches matching with every field the schema let through."""
    assert _entry("sungrow").zeroconf[0].require == (
        Check(check="property_part", key="inverter", separator=";", index=2),
    )
    assert _entry("2n_intercom").ssdp[0].require == (
        Check(check="field_shape", key="serialNumber", shape="mac"),
    )


def test_a_bluetooth_rule_hands_out_a_matcher_of_its_own() -> None:
    """Home Assistant's Bluetooth keeps the matcher it gets, so each is a fresh one."""
    rule = _entry("ef_ble").bluetooth[0]

    first = rule.matcher
    first["manufacturer_data_start"].append(0)

    assert rule.matcher != first
    assert rule.matcher == {
        "connectable": True,
        "local_name": "EF-HD3*",
        "manufacturer_data_start": [19, 72, 68, 51, 49],
        "manufacturer_id": 46517,
    }


def test_the_built_in_entries() -> None:
    """The integrations Home Assistant has for remote controls, so far."""
    assert {file.stem for file in BUILT_IN_FILES} == {
        "benq_projector_infrared",
        "daikin_infrared",
        "edifier_infrared",
        "fujitsu_infrared",
        "gree_infrared",
        "lg_infrared",
        "nad_infrared",
        "philips_infrared",
        "samsung_infrared",
    }


def _built_in_entries(monkeypatch: pytest.MonkeyPatch) -> dict[str, CatalogEntry]:
    """Return every built-in entry, also for one this Home Assistant lacks yet."""
    monkeypatch.setattr(entries, "_is_built_in", lambda _domain: True)
    return load_catalog()


@pytest.mark.parametrize("file", BUILT_IN_FILES, ids=lambda file: file.stem)
def test_every_infrared_rule_reads_into_the_library(
    file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """In the version Home Assistant ships: a rule that cannot is off for good."""
    for rule in _built_in_entries(monkeypatch)[file.stem].infrared:
        assert read_rule(rule) is not None, f"{file.name}: {rule}"


async def _heard_by(
    hass: HomeAssistant, entry: CatalogEntry, fixture: dict[str, Any]
) -> bool:
    """Return whether the listener reports the entry for a fixture's presses.

    One frame under `timings`, or a session of button presses under `frames`.
    """
    if "infrared" not in hass.config.components:
        assert await async_setup_component(hass, "infrared", {})

    found: list[CatalogEntry] = []
    listener = InfraredListener(
        hass, (entry,), lambda heard, _info: found.append(heard), lambda _gone: None
    )
    await listener.async_start()
    for frame in fixture.get("frames", [fixture.get("timings")]):
        listener.async_hear("infrared.receiver", frame)
    await listener.async_stop()

    return bool(found)


@pytest.mark.parametrize("file", BUILT_IN_FILES, ids=lambda file: file.stem)
async def test_every_infrared_fixture_matches(
    hass: HomeAssistant, file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The maker's remote is heard: one frame, or the buttons its rule needs."""
    entry = _built_in_entries(monkeypatch)[file.stem]
    matches = fixtures(file.stem, "matches", "infrared")
    assert matches
    for fixture in matches:
        assert await _heard_by(hass, entry, fixture), fixture["about"]


@pytest.mark.parametrize("file", BUILT_IN_FILES, ids=lambda file: file.stem)
async def test_no_infrared_look_alike_matches(
    hass: HomeAssistant, file: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not another maker's remote, not one button over and over."""
    entry = _built_in_entries(monkeypatch)[file.stem]
    look_alikes = fixtures(file.stem, "look_alikes", "infrared")
    assert look_alikes
    for fixture in look_alikes:
        assert not await _heard_by(hass, entry, fixture), fixture["about"]


@pytest.mark.parametrize(
    ("about", "device", "emitter"),
    [
        (
            "An LG air conditioner remote: cool to 22 °C",
            "Air conditioner (LG protocol)",
            True,
        ),
        ("An LG TV remote: volume up, mute, HDMI 2", "LG TV", False),
    ],
    ids=["air conditioner", "TV"],
)
async def test_lg_s_remotes_are_heard_by_lg_alone_as_their_own_device(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    about: str,
    device: str,
    emitter: bool,  # noqa: FBT001
) -> None:
    """Through every built-in entry: one card, for the device the remote is for.

    LG's TV is set up with the receiver alone, its air conditioner needs an
    emitter.
    """
    [fixture] = [
        each
        for each in fixtures("lg_infrared", "matches", "infrared")
        if each["about"].startswith(about)
    ]
    assert await async_setup_component(hass, "infrared", {})

    found: list[tuple[str, str | None, bool]] = []
    listener = InfraredListener(
        hass,
        _built_in_entries(monkeypatch).values(),
        lambda entry, info: found.append((entry.domain, info.device, info.emitter)),
        lambda _gone: None,
    )
    await listener.async_start()
    for frame in fixture.get("frames", [fixture.get("timings")]):
        listener.async_hear("infrared.receiver", frame)
    await listener.async_stop()

    assert found == [("lg_infrared", device, emitter)]
