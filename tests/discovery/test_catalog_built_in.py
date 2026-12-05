"""Tests for catalog entries of integrations Home Assistant has built in.

Schema version 2: no repository, only infrared rules, from a closed list of
decoders and code tables of the library Home Assistant ships.
"""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from infrared_protocols.codes.nad.amplifier import NADAmplifierCode
import probatio
import pytest

from custom_components.spook.discovery import infrared
from custom_components.spook.discovery.entries import (
    CATALOG_PATH,
    InfraredRule,
    load_catalog,
)
from custom_components.spook.discovery.schema import (
    CATALOG_ENTRY,
    INFRARED_ADDRESS_DECODERS,
    INFRARED_CODE_TABLES,
    INFRARED_FRAME_DECODERS,
)

if TYPE_CHECKING:
    from pathlib import Path

_REVIEWED = {
    "ref": "2026.12.0",
    "manifest_sha256": "0" * 64,
    "config_flow_sha256": "1" * 64,
    "date": "2026-12-03",
    "by": "frenck",
    "evidence": "climate.py:294 decodes received frames with GreeAcCommand",
}


def _built_in() -> dict[str, Any]:
    """Return a built-in entry the schema takes, to break one piece at a time."""
    return {
        "$schema": "../catalog.schema.json",
        "schema_version": 2,
        "domain": "gree_infrared",
        "name": "Gree Infrared",
        "device": "Air conditioner that speaks Gree's protocol",
        "reviewed": dict(_REVIEWED),
        "rules": [
            {
                "protocol": "infrared",
                "kind": "F",
                "match": {"decoders": ["GreeAcCommand"]},
                "evidence": "GreeAcCommand accepts 40 SmartIR climate files",
            },
            {
                "protocol": "infrared",
                "kind": "A",
                "match": {
                    "decoder": "NECCommand",
                    "address": "0x7C87",
                    "codes": ["nad.amplifier.NADAmplifierCode"],
                },
                "commands": 2,
                "evidence": "15 of 18 files NAD",
            },
            {
                "protocol": "infrared",
                "kind": "B",
                "match": {
                    "decoder": "NECCommand",
                    "address": "0x7C87",
                    "codes": ["nad.amplifier.NADAmplifierCode"],
                    "exclusive": ["ZONE_POWER_ON"],
                },
                "commands": 3,
                "evidence": "Shared address, ZONE_POWER_ON only NAD sends",
            },
        ],
    }


def _marketplace() -> dict[str, Any]:
    """Return a Marketplace entry the schema takes."""
    return json.loads((CATALOG_PATH / "meshtastic.json").read_text(encoding="utf-8"))


def test_the_schema_takes_a_built_in_entry() -> None:
    """No repository, infrared rules of every kind."""
    assert CATALOG_ENTRY(_built_in())["domain"] == "gree_infrared"


def test_the_schema_still_takes_a_version_1_entry() -> None:
    """The entries written before version 2 are read as they always were."""
    entry = _marketplace()
    assert entry["schema_version"] == 1
    assert CATALOG_ENTRY(entry)["domain"] == "meshtastic"


def test_the_schema_takes_a_marketplace_entry_of_version_2() -> None:
    """A new Marketplace entry can say version 2 just as well."""
    entry = _marketplace()
    entry["schema_version"] = 2
    assert CATALOG_ENTRY(entry)["domain"] == "meshtastic"


def _frame(entry: dict[str, Any]) -> dict[str, Any]:
    return entry["rules"][0]


def _address(entry: dict[str, Any]) -> dict[str, Any]:
    return entry["rules"][1]


def _exclusive(entry: dict[str, Any]) -> dict[str, Any]:
    return entry["rules"][2]


@pytest.mark.parametrize(
    "change",
    [
        lambda entry: entry.update(schema_version=1),
        lambda entry: entry.update(repository="home-assistant/core"),
        lambda entry: entry["rules"].append(_marketplace()["rules"][0]),
        lambda entry: _frame(entry)["match"].update(decoders=[]),
        lambda entry: _frame(entry)["match"].update(decoders=["MyOwnDecoder"]),
        lambda entry: _frame(entry)["match"].update(decoders=["NECCommand"]),
        lambda entry: _frame(entry).update(kind="C"),
        lambda entry: _frame(entry).pop("evidence"),
        lambda entry: _frame(entry).update(commands=1),
        lambda entry: _frame(entry).update({"class": "a"}),
        lambda entry: _address(entry)["match"].update(decoder="GreeAcCommand"),
        lambda entry: _address(entry)["match"].update(address="0x7c87"),
        lambda entry: _address(entry)["match"].update(address=0x7C87),
        lambda entry: _address(entry)["match"].update(address="0x17C87"),
        lambda entry: _address(entry)["match"].update(codes=[]),
        lambda entry: _address(entry)["match"].update(codes=["nad.MyOwnTable"]),
        lambda entry: _address(entry)["match"].update(exclusive=["ZONE_POWER_ON"]),
        lambda entry: _address(entry).update(commands=1),
        lambda entry: _address(entry).update(commands=4),
        lambda entry: _address(entry).pop("commands"),
        lambda entry: _exclusive(entry)["match"].pop("exclusive"),
        lambda entry: _exclusive(entry)["match"].update(exclusive=[]),
        lambda entry: _exclusive(entry)["match"].update(exclusive=["power on"]),
        lambda entry: _exclusive(entry).update(commands=2),
    ],
    ids=[
        "a built-in entry of version 1",
        "a repository on a built-in entry",
        "a zeroconf rule on a built-in entry",
        "a frame rule without decoders",
        "a decoder Spook does not know",
        "an address decoder on a frame rule",
        "a kind there is none of",
        "a rule without evidence",
        "a count on a frame rule",
        "a class on an infrared rule",
        "a frame decoder on an address rule",
        "an address in lower case",
        "an address as a number",
        "an address over 16 bits",
        "an address rule without code tables",
        "a code table Spook does not know",
        "exclusive commands on an address rule",
        "one command for an address rule",
        "four commands for an address rule",
        "an address rule without a count",
        "an exclusive rule without its exclusive commands",
        "an exclusive rule with none",
        "an exclusive command that is no name in a table",
        "two commands for an exclusive rule",
    ],
)
def test_the_schema_turns_away(change: Any) -> None:
    """Closed like the rest: what the schema does not know is an error."""
    entry = _built_in()
    change(entry)

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def test_the_schema_turns_away_infrared_on_a_marketplace_entry() -> None:
    """Infrared is for Home Assistant's own integrations, nothing else for now."""
    entry = _marketplace()
    entry["schema_version"] = 2
    entry["rules"].append(_frame(_built_in()))

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def _write(tmp_path: Path, entry: dict[str, Any]) -> None:
    (tmp_path / f"{entry['domain']}.json").write_text(
        json.dumps(entry), encoding="utf-8"
    )


def test_a_built_in_entry_loads(tmp_path: Path) -> None:
    """Into rules discovery works with, the address read as the number it is."""
    _write(tmp_path, _built_in())

    entry = load_catalog(tmp_path)["gree_infrared"]

    assert entry.built_in
    assert entry.repository is None
    assert entry.card_per_integration
    assert entry.infrared == (
        InfraredRule(kind="F", decoders=("GreeAcCommand",)),
        InfraredRule(
            kind="A",
            decoders=("NECCommand",),
            address=0x7C87,
            codes=("nad.amplifier.NADAmplifierCode",),
            commands=2,
        ),
        InfraredRule(
            kind="B",
            decoders=("NECCommand",),
            address=0x7C87,
            codes=("nad.amplifier.NADAmplifierCode",),
            commands=3,
            exclusive=("ZONE_POWER_ON",),
        ),
    )


def test_a_rule_loads_with_what_it_found(tmp_path: Path) -> None:
    """A rule of every kind can say `device`, the others keep the entry's word."""
    built_in = _built_in()
    for rule, device in zip(
        built_in["rules"], ("Air conditioner", "Amplifier", None), strict=True
    ):
        if device is not None:
            rule["device"] = device
    _write(tmp_path, built_in)

    entry = load_catalog(tmp_path)["gree_infrared"]

    assert [rule.device for rule in entry.infrared] == [
        "Air conditioner",
        "Amplifier",
        None,
    ]


@pytest.mark.parametrize("device", ["", 42])
def test_the_schema_turns_away_a_rule_s_device(device: Any) -> None:
    """When a rule says what it found, it says it in words."""
    entry = _built_in()
    _exclusive(entry)["device"] = device

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def test_a_rule_loads_whether_it_needs_an_emitter(tmp_path: Path) -> None:
    """Left out, it does. Only a rule set up with the receiver alone says so."""
    built_in = _built_in()
    _exclusive(built_in)["emitter"] = False
    _write(tmp_path, built_in)

    entry = load_catalog(tmp_path)["gree_infrared"]

    assert [rule.emitter for rule in entry.infrared] == [True, True, False]


@pytest.mark.parametrize("emitter", [True, 0, "false"])
def test_the_schema_turns_away_a_rule_s_emitter(emitter: Any) -> None:
    """Needing one is the default: only `false` is something to say."""
    entry = _built_in()
    _frame(entry)["emitter"] = emitter

    with pytest.raises(probatio.Invalid):
        CATALOG_ENTRY(entry)


def test_an_integration_home_assistant_does_not_have_yet_stays_off(
    tmp_path: Path,
) -> None:
    """An older Home Assistant is nothing wrong: the entry waits for a newer one."""
    entry = _built_in()
    entry["domain"] = "daikin_infrared_from_the_future"
    _write(tmp_path, entry)

    assert not load_catalog(tmp_path)


def test_a_frame_rule_reads_into_its_decoders() -> None:
    """The classes of the library the integration decodes with."""
    read = infrared.read_rule(
        InfraredRule(kind="F", decoders=("LgAcCommand", "LgAcFixedCommand"))
    )

    assert read is not None
    assert [found.__name__ for found in read.decoders] == [
        "LgAcCommand",
        "LgAcFixedCommand",
    ]
    assert read.commands == frozenset()


def _nad(**changes: Any) -> InfraredRule:
    rule = {
        "kind": "B",
        "decoders": ("NECCommand",),
        "address": 0x7C87,
        "codes": ("nad.amplifier.NADAmplifierCode",),
        "commands": 3,
        "exclusive": ("ZONE_POWER_ON",),
    }
    rule.update(changes)
    return InfraredRule(**rule)


def test_an_address_rule_reads_into_the_commands_the_integration_sends() -> None:
    """Every code of the table built into a command, the way the integration does."""
    read = infrared.read_rule(_nad())

    assert read is not None
    assert read.commands == {code.to_command().command for code in NADAmplifierCode}
    assert read.exclusive == {NADAmplifierCode.ZONE_POWER_ON.to_command().command}


@pytest.mark.parametrize(
    "changes",
    [
        {"address": 0x0707},
        {"decoders": ("RC6Command",)},
        {"exclusive": ("ZONE_POWER_ONN",)},
    ],
    ids=[
        "a table for another address",
        "a table for another decoder",
        "an exclusive command the table does not have",
    ],
)
def test_a_rule_whose_pieces_do_not_fit_together_reads_into_nothing(
    changes: dict[str, Any],
) -> None:
    """It would never match: left out, with a word in the debug log."""
    assert infrared.read_rule(_nad(**changes)) is None


def test_a_rule_whose_decoder_home_assistant_lacks_reads_into_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An older library is nothing wrong: the rule waits for a newer one."""
    monkeypatch.setitem(INFRARED_FRAME_DECODERS, "LgAcCommand", "no_such_module")

    assert infrared.read_rule(InfraredRule(kind="F", decoders=("LgAcCommand",))) is None


def test_a_decoder_or_table_the_library_lacks_is_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Never an error: a missing module, or a module without it."""
    assert infrared.decoder("NoSuchDecoder") is None
    assert infrared.code_table("nad.no_such_module.Table") is None
    assert infrared.code_table("nad.amplifier.NoSuchTable") is None

    monkeypatch.setitem(INFRARED_FRAME_DECODERS, "Gone", "no_such_module")
    assert infrared.decoder("Gone") is None


@pytest.mark.parametrize(
    "name", sorted({*INFRARED_FRAME_DECODERS, *INFRARED_ADDRESS_DECODERS})
)
def test_every_decoder_on_the_list_is_in_the_library(name: str) -> None:
    """In the version Home Assistant ships: a typo would turn a rule off for good."""
    assert infrared.decoder(name) is not None


@pytest.mark.parametrize("name", INFRARED_CODE_TABLES)
def test_every_code_table_on_the_list_is_in_the_library(name: str) -> None:
    """In the version Home Assistant ships, as a table of codes."""
    table = infrared.code_table(name)
    assert table is not None
    assert all(callable(code.to_command) for code in table)
