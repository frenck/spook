"""Test X-ray's Connections: the backend answers every case as recorded."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
import pytest

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    floor_registry as fr,
)

from custom_components.spook.xray.connections import answer
from custom_components.spook.xray.connections.reading import (
    HUB,
    is_weak,
    locale_key,
    read,
)
from custom_components.spook.xray.connections.scopes import (
    _merged_hub_line,  # pylint: disable=protected-access
    read_floor,
)
from custom_components.spook.xray.model import async_overview, async_read_model

from . import xray_connections_cases as cases_helper
from .xray_big_home import big_home
from .xray_connections_cases import answer_case, load_cases, recorded

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

CASES = load_cases()


@pytest.mark.parametrize("key", sorted(CASES["cases"]))
def test_answers_every_case_as_recorded(key: str) -> None:
    """Each case is answered the way it is recorded, field for field."""
    case = CASES["cases"][key]
    assert answer_case(CASES, case) == recorded(case)


def test_a_case_written_again_still_matches() -> None:
    """Test a case `script/xray_connections_cases.py write` answered again matches.

    The script saves the whole answer, with what the backend says of the
    whole home on top of what the panel's readers did.
    """
    key = next(
        key for key, case in CASES["cases"].items() if case["scope"]["kind"] == "home"
    )
    written = {**CASES["cases"][key]}
    written["answer"] = answer_case(CASES, written, compare=False)

    assert answer_case(CASES, written) == recorded(written)


def test_sorts_an_accent_by_its_letter() -> None:
    """Test names sort like `localeCompare`: letter, then accent, then case."""
    names = ["Zebra", "Éclair", "Eclair", "eclair", "attic"]

    assert sorted(names, key=locale_key) == [
        "attic",
        "eclair",
        "Eclair",
        "Éclair",
        "Zebra",
    ]


def test_only_a_floor_that_is_gone_has_no_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a mistake in the backend never passes as a floor that is not there.

    `write` would save it as no answer, and the next match would pass.
    """
    key = next(
        key for key, case in CASES["cases"].items() if case["scope"]["kind"] == "floor"
    )

    def broken(*_args: Any, **_kwargs: Any) -> None:
        raise KeyError(_args)

    monkeypatch.setattr(cases_helper, "answer", broken)

    with pytest.raises(KeyError):
        answer_case(CASES, CASES["cases"][key])


# The builders of the panel's tests (`xray-connections.test.ts`), so a test
# ported from there reads the same.
TWO_HOURS_AGO = {"at": "2026-12-05T10:00:00Z", "exact": True}


def _device(device_id: str, **overrides: Any) -> dict[str, Any]:
    return {
        "id": device_id,
        "name": device_id,
        "kind": "device",
        "integration": "zha",
        "hub": None,
        "part_of": None,
        "same_as": [],
        "state": "ok",
        "battery": None,
        "domain": "light",
        "integration_name": None,
        "battery_low": False,
        "area_inherited": False,
        "twin_of": None,
    } | overrides


def _home(*devices: dict[str, Any]) -> dict[str, Any]:
    """Return a kitchen with a coordinator and a plug, a hallway with a bridge."""
    every = [
        _device("coordinator", kind="hub"),
        _device("plug"),
        _device("sensor", domain="binary_sensor"),
        _device("lamp", integration="wled"),
        _device("bridge", kind="hub", integration="hue"),
        _device("bulb", integration="hue", hub="bridge"),
        *devices,
    ]
    return {
        "floors": [
            {
                "id": "down",
                "name": "Ground floor",
                "level": 0,
                "icon": None,
                "areas": ["kitchen", "hallway"],
            }
        ],
        "areas": [
            {
                "id": "kitchen",
                "name": "Kitchen",
                "floor": "down",
                "icon": None,
                "devices": ["coordinator", "plug", "sensor", "lamp"],
            },
            {
                "id": "hallway",
                "name": "Hallway",
                "floor": "down",
                "icon": None,
                "devices": ["bridge", "bulb", *(device["id"] for device in devices)],
            },
        ],
        "devices": every,
        "no_room": [],
        "services": [],
    }


def _link(source: str, to: str, **overrides: Any) -> dict[str, Any]:
    return {
        "from": source,
        "to": to,
        "from_node": source,
        "to_node": to,
        "protocol": "zigbee",
        "source": "zha",
        "entry_id": "zha-entry",
        "uses": True,
        "known_from": "route_table",
        "strength": "strong",
        "value": 200,
        "unit": "lqi",
        "heard_by": "to",
        "measured": TWO_HOURS_AGO,
        "to_home": False,
        "sleeps": False,
        "route_for": None,
        "behind": [],
    } | overrides


def _signal(device: str, **overrides: Any) -> dict[str, Any]:
    return {
        "device": device,
        "node": device,
        "protocol": "zigbee",
        "source": "mqtt",
        "entry_id": "mqtt-entry",
        "strength": "strong",
        "value": 120,
        "unit": "lqi",
        "rssi": None,
        "measured": TWO_HOURS_AGO,
        "status": None,
    } | overrides


def _source(**overrides: Any) -> dict[str, Any]:
    return {
        "protocol": "zigbee",
        "integration": "zha",
        "entry_id": "zha-entry",
        "title": "Zigbee",
        "problem": None,
        "listen_only": [],
    } | overrides


def _links(signals: list[dict[str, Any]], *sources: dict[str, Any]) -> dict[str, Any]:
    return {
        "links": [
            _link("plug", "coordinator", to_home=True),
            _link("sensor", "plug", known_from="child", sleeps=True),
        ],
        "signals": signals,
        "sources": [_source(), *sources],
    }


def _hue(device: str, status: str) -> dict[str, Any]:
    return _signal(
        device,
        source="hue",
        entry_id="hue-entry",
        node=f"mac-{device}",
        value=None,
        unit=None,
        status=status,
        strength="weak" if status == "one_way" else None,
    )


def test_marks_only_one_way_as_weak() -> None:
    """Trouble and unreachable can be a switch at the wall: only one way is weak."""
    overview = _home(
        *(
            _device(lamp, integration="hue", hub="bridge")
            for lamp in ("lamp_2", "lamp_3", "lamp_4")
        )
    )
    links = _links(
        [
            _hue("bulb", "reached"),
            _hue("lamp_2", "issue"),
            _hue("lamp_3", "one_way"),
            _hue("lamp_4", "unreachable"),
        ],
        _source(integration="hue", entry_id="hue-entry", title="Hue Bridge"),
    )

    reading = read(overview, links)

    for device in ("bulb", "lamp_2", "lamp_4"):
        assert not is_weak(reading.devices[device]["strength"]), device
    assert is_weak(reading.devices["lamp_3"]["strength"])
    assert [(way["device"], way["status"], way["to"]) for way in reading.weak] == [
        ("lamp_3", "one_way", "Hue Bridge")
    ]


def test_a_folded_weak_is_a_bridge_word_only_when_every_weak_one_is() -> None:
    """Test a measured weak link folded with a Hue one way stays a reading."""

    def line(strength: str | None, *, by_word: bool, status: str | None) -> dict:
        return {
            "strength": strength,
            "strength_by_word": by_word,
            "measured": {"at": None, "exact": False},
            "status": status,
            "unreachable_by": None,
            "status_last": False,
            "behind": {},
        }

    one_way = line("weak", by_word=True, status="one_way")
    trouble = line(None, by_word=False, status="issue")
    measured = line("weak", by_word=False, status=None)

    # The weak of the one way, the word of the trouble: still by word.
    folded = _merged_hub_line(one_way, trouble)
    assert (folded["strength"], folded["status"]) == ("weak", "issue")
    assert folded["strength_by_word"]
    assert _merged_hub_line(trouble, one_way)["strength_by_word"]

    # A measured weak among them: a reading, whichever comes first.
    assert not _merged_hub_line(one_way, measured)["strength_by_word"]
    assert not _merged_hub_line(measured, one_way)["strength_by_word"]


def test_a_folded_word_is_a_last_word_only_when_every_one_saying_it_is() -> None:
    """Test a folded line says the bridge's last word only of what it said then."""

    def line(status: str | None, *, last: bool) -> dict:
        return {
            "strength": None,
            "strength_by_word": False,
            "measured": {"at": None, "exact": False},
            "status": status,
            "unreachable_by": None,
            "status_last": last,
            "behind": {},
        }

    before = line("issue", last=True)
    now = line("reached", last=False)
    trouble_now = line("issue", last=False)

    # The trouble wins, and only the last word says it.
    folded = _merged_hub_line(now, before)
    assert (folded["status"], folded["status_last"]) == ("issue", True)
    assert _merged_hub_line(before, now)["status_last"]

    # Said now too: now.
    assert not _merged_hub_line(before, trouble_now)["status_last"]
    assert not _merged_hub_line(trouble_now, before)["status_last"]

    # The last word of a status that does not win says nothing.
    assert not _merged_hub_line(line("reached", last=True), trouble_now)["status_last"]


def test_a_box_says_low_and_very_low_weak_and_never_unreachable() -> None:
    """A box's low and very low are weak; a device or box it cannot reach is not.

    The Overkiz reader says `low` as weak and `verylow` as none. A device the
    box cannot reach has the box's word, `unreachable`, and a box that cannot
    be reached (`hub_unreachable`) gives no signal at all: neither is weak.
    """
    overview = _home(
        *(
            _device(cover, integration="overkiz")
            for cover in ("blinds", "awning", "shutter", "gate")
        )
    )
    box = {"protocol": "io_homecontrol", "source": "overkiz", "unit": None}
    links = _links(
        [
            _signal("blinds", **box, entry_id="tahoma", strength="weak", value=20),
            _signal("awning", **box, entry_id="tahoma", strength="none", value=5),
            _signal(
                "shutter",
                **box,
                entry_id="tahoma",
                strength=None,
                value=None,
                status="unreachable",
            ),
        ],
        _source(
            protocol="io_homecontrol",
            integration="overkiz",
            entry_id="tahoma",
            title="TaHoma",
        ),
        _source(
            protocol="io_homecontrol",
            integration="overkiz",
            entry_id="other-tahoma",
            title="TaHoma upstairs",
            problem="hub_unreachable",
        ),
    )

    reading = read(overview, links)

    assert [way["device"] for way in reading.weak] == ["awning", "blinds"]
    assert not is_weak(reading.devices["shutter"]["strength"])
    assert not is_weak(reading.devices["gate"]["strength"])


def test_an_unknown_moment_stays_no_age() -> None:
    """A reading of no known moment is no age, never now."""
    unknown = {"at": None, "exact": False}
    overview = _home()
    links = _links([])
    links["links"] = [
        _link("plug", "coordinator", to_home=True, measured=unknown),
        _link("sensor", "plug", known_from="child", sleeps=True, measured=unknown),
    ]

    reading = read(overview, links)
    found = answer(reading)

    assert reading.devices["plug"]["measured"] == unknown
    (zigbee,) = found["networks"]
    assert zigbee["measured"] == unknown
    # No moment to be the oldest of.
    assert found["oldest"] is None


# What only the backend says of the whole home: the recorded answers of the
# panel never had it, so these pin it.


def _leaned_on() -> dict[str, Any]:
    """Return the links of the kitchen, with who leans on each hop."""
    links = _links([])
    links["links"][0]["behind"] = ["plug", "sensor"]
    links["links"][1]["behind"] = ["sensor"]
    return links


def _backbone(found: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the lines of an answer that are hops of the backbone."""
    return [line for line in found["lines"] if line["backbone"]]


def test_a_line_of_the_home_says_its_age_and_who_leans_on_it() -> None:
    """Test a backbone line carries its age, who leans on it, and where it ends."""
    found = answer(read(_home(), _leaned_on()))

    (line,) = _backbone(found)
    assert (line["from"], line["to"]) == (
        {"kind": "device", "id": "plug"},
        {"kind": "device", "id": "coordinator"},
    )
    assert line["measured"] == TWO_HOURS_AGO
    assert line["behind"] == ["plug", "sensor"]
    assert found["busiest"] == line["key"]
    assert found["home_ends"] == ["coordinator"]


def test_the_first_of_two_as_busy_is_the_busiest() -> None:
    """Test a tie for busiest goes to the first line, in the order of the lines."""
    overview = _home(_device("plug_2"), _device("sensor_2", domain="binary_sensor"))
    links = _leaned_on()
    links["links"] = [
        _link("plug_2", "coordinator", to_home=True, behind=["plug_2", "sensor_2"]),
        _link("sensor_2", "plug_2", known_from="child", behind=["sensor_2"]),
        *links["links"],
    ]

    found = answer(read(overview, links))

    backbone = _backbone(found)
    assert [len(line["behind"]) for line in backbone] == [2, 2]
    assert found["busiest"] == backbone[0]["key"]
    assert backbone[0]["from"]["id"] == "plug_2"


def test_the_line_most_lean_on_is_the_busiest() -> None:
    """Test the busiest is the line with the most behind it, wherever it is."""
    overview = _home(
        _device("plug_2"),
        _device("sensor_2", domain="binary_sensor"),
        _device("sensor_3", domain="binary_sensor"),
    )
    links = _leaned_on()
    links["links"] = [
        _link("plug_2", "coordinator", to_home=True, behind=["plug_2", "sensor_2"]),
        _link("sensor_2", "plug_2", known_from="child", behind=["sensor_2"]),
        _link("sensor_3", "plug", known_from="child", behind=["sensor_3"]),
        *links["links"],
    ]
    links["links"][3]["behind"] = ["plug", "sensor", "sensor_3"]

    found = answer(read(overview, links))

    backbone = _backbone(found)
    assert [len(line["behind"]) for line in backbone] == [2, 3]
    assert found["busiest"] == backbone[1]["key"]


def test_no_line_no_busiest_and_no_end() -> None:
    """Test a home whose networks say no route has no line, busiest or end.

    Only the line of the Hue bulb to its bridge: the hub Home Assistant
    registers it behind, which says nothing of a route.
    """
    links = _links([])
    links["links"] = []

    found = answer(read(_home(), links))

    assert [line["known_from"] for line in found["lines"]] == ["through_hub"]
    assert found["busiest"] is None
    assert found["home_ends"] == []


def test_a_failed_try_makes_no_end_of_the_home() -> None:
    """Test a hop that did not get through says nothing of where a network ends.

    A Z-Wave device that tried the stick directly and failed: the floor and
    room never draw that try, so the whole home does not either.
    """
    links = _leaned_on()
    links["links"].append(
        _link(
            "lamp",
            "bridge",
            protocol="zwave",
            entry_id="zwave-entry",
            uses=False,
            known_from="tried",
            to_home=True,
        )
    )

    found = answer(read(_home(), links))

    assert found["home_ends"] == ["coordinator"]


def test_a_line_of_no_known_moment_has_no_age() -> None:
    """Test a line nobody knows the moment of says no age, never now."""
    unknown = {"at": None, "exact": False}
    links = _leaned_on()
    links["links"][0]["measured"] = unknown

    found = answer(read(_home(), links))

    assert found["lines"][0]["measured"] == unknown


def _script() -> Any:
    """Return `script/xray_connections_cases.py`, which is no package."""
    spec = importlib.util.spec_from_file_location(
        "xray_connections_cases_script",
        Path(__file__).parents[3] / "script/xray_connections_cases.py",
    )
    assert spec is not None
    assert spec.loader is not None
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    return script


def test_folding_nothing_keeps_the_cases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a recording with nothing in it never empties the cases."""
    script = _script()
    cases = tmp_path / "cases.json"
    cases.write_text("kept")
    monkeypatch.setattr(script, "CASES", cases)
    (tmp_path / "record").mkdir()
    (tmp_path / "record" / "empty.jsonl").write_text("")

    for folder in (tmp_path / "record", tmp_path / "missing"):
        with pytest.raises(SystemExit, match="Nothing was recorded"):
            script.fold(folder)

    assert cases.read_text() == "kept"


def test_folding_has_the_backend_answer_what_was_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a folded ask is answered by the backend, its names whole.

    The panel's tests write UTF-8, one ask per line. `JSON.stringify` leaves
    a line separator in a name as it is, so only a newline ends an ask.
    """
    script = _script()
    cases = tmp_path / "cases.json"
    monkeypatch.setattr(script, "CASES", cases)
    name = "二階\u2028landing"
    overview = _home()
    overview["floors"][0]["name"] = name
    links = _leaned_on()
    asked = {
        "scope": {"kind": "home", "id": None},
        "overview": overview,
        "links": links,
    }
    (tmp_path / "record").mkdir()
    (tmp_path / "record" / "one.jsonl").write_text(
        json.dumps(asked, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    script.fold(tmp_path / "record")

    folded = json.loads(cases.read_text(encoding="utf-8"))
    (kept,) = folded["overviews"].values()
    assert kept["floors"][0]["name"] == name
    (case,) = folded["cases"].values()
    assert case["answer"] == json.loads(json.dumps(answer(read(overview, links))))


def test_folding_adds_to_the_cases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test folding keeps every case there, also one no test asks any more.

    The homes of the panel's old reader tests live only in the cases now.
    A case asked again keeps the answer it has: only `write` answers anew.
    """
    script = _script()
    cases = tmp_path / "cases.json"
    monkeypatch.setattr(script, "CASES", cases)
    record = tmp_path / "record"
    record.mkdir()

    def ask(kind: str) -> None:
        asked = {
            "scope": {"kind": kind, "id": None if kind == "home" else "down"},
            "overview": _home(),
            "links": _leaned_on(),
        }
        (record / f"{kind}.jsonl").write_text(
            json.dumps(asked) + "\n", encoding="utf-8"
        )

    ask("home")
    script.fold(record)
    (record / "home.jsonl").unlink()
    # An answer the backend would never give: folding must leave it be.
    known = json.loads(cases.read_text(encoding="utf-8"))
    (home_key,) = known["cases"]
    known["cases"][home_key]["answer"] = {"kept": True}
    cases.write_text(json.dumps(known), encoding="utf-8")

    ask("home")
    ask("floor")
    script.fold(record)

    folded = json.loads(cases.read_text(encoding="utf-8"))
    assert sorted(case["scope"]["kind"] for case in folded["cases"].values()) == [
        "floor",
        "home",
    ]
    assert folded["cases"][home_key] == known["cases"][home_key]


# A hub hands on a network only where that network ends at it.


def _combo_home(
    *ends: str, own_way: bool = True
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a hub that ends the given networks, with its own Zigbee way or none.

    `thing` hangs off it and says nothing of its own.
    """
    overview = _home(
        _device("combo", kind="hub", integration="acme"),
        _device("thing", integration="acme", hub="combo"),
        *(_device(f"{end}_node", integration="acme") for end in ends),
    )
    links = _links([])
    links["links"] += [
        # Its own way in: a Zigbee device, like any other.
        *([_link("combo", "coordinator", to_home=True)] if own_way else []),
        *(
            _link(
                f"{end}_node",
                "combo",
                protocol=end,
                entry_id=f"{end}-entry",
                to_home=True,
            )
            for end in ends
        ),
    ]
    return overview, links


def test_a_hub_hands_on_only_a_network_that_ends_at_it() -> None:
    """Zigbee is its own way, Z-Wave ends at it: what hangs off it is Z-Wave."""
    reading = read(*_combo_home("zwave"))

    assert reading.devices["combo"]["way"] == "zigbee"
    assert reading.devices["thing"]["way"] == "zwave"


def test_a_hub_that_ends_two_other_networks_hands_on_neither() -> None:
    """Z-Wave and Thread end at it, Zigbee is its own: which one, nobody knows."""
    reading = read(*_combo_home("zwave", "thread"))

    assert reading.devices["thing"]["way"] == HUB
    assert reading.devices["thing"]["hub"] == "combo"


def test_a_hub_of_no_network_of_its_own_hands_on_neither() -> None:
    """Z-Wave and Thread end at it, and it says nothing of a way of its own.

    That both end at it says nothing of which one is its own.
    """
    reading = read(*_combo_home("zwave", "thread", own_way=False))

    assert reading.devices["thing"]["way"] == HUB
    assert reading.devices["thing"]["hub"] == "combo"


def test_a_hub_that_hears_bluetooth_hands_on_nothing() -> None:
    """A Bluetooth device ends at it: a proxy hears, it ends no network."""
    reading = read(*_combo_home("bluetooth", own_way=False))

    assert reading.devices["thing"]["way"] == HUB
    assert reading.devices["thing"]["hub"] == "combo"


def test_a_part_hangs_on_the_hub_of_its_device() -> None:
    """Test a socket of a double socket talks through the hub the device does.

    The way Lightwave Smart registers it: the device behind its link, each
    socket a part of the device.
    """
    overview = _home(
        _device("link", kind="hub", integration="lightwave_smart"),
        _device("sockets", integration="lightwave_smart", hub="link"),
        _device("socket", integration="lightwave_smart", part_of="sockets"),
    )

    reading = read(overview, _links([]))

    assert reading.devices["sockets"]["way"] == HUB
    assert reading.devices["sockets"]["hub"] == "link"
    assert reading.devices["socket"]["way"] == HUB
    assert reading.devices["socket"]["hub"] == "link"
    assert {
        source: line["to"]
        for line in reading.hub_lines()
        for source in line["behind"]
        if line["to"] == "link"
    } == {"sockets": "link", "socket": "link"}


# The floor walk. An attic upstairs, its devices coming down
# through the kitchen.


def _two_floors(*devices: dict[str, Any]) -> dict[str, Any]:
    overview = _home(*devices)
    overview["floors"].insert(
        0,
        {
            "id": "up",
            "name": "First floor",
            "level": 1,
            "icon": None,
            "areas": ["attic"],
        },
    )
    overview["areas"].append(
        {
            "id": "attic",
            "name": "Attic",
            "floor": "up",
            "icon": None,
            "devices": [device["id"] for device in devices],
        }
    )
    # `_home` puts every extra device in the hallway too: not these.
    hallway = next(area for area in overview["areas"] if area["id"] == "hallway")
    hallway["devices"] = ["bridge", "bulb"]
    return overview


def _attic() -> dict[str, Any]:
    return _two_floors(_device("far"), _device("attic_plug"))


def test_the_floor_follows_the_route_not_a_try() -> None:
    """Far goes home through the attic plug and the kitchen plug.

    The attic plug also once tried the sensor directly, and failed. The way
    in is the plug: a try that did not get there is no way in.
    """
    links = _links([])
    links["links"] += [
        _link("far", "attic_plug", behind=["far"]),
        _link("attic_plug", "plug", behind=["far", "attic_plug"]),
        _link(
            "attic_plug",
            "sensor",
            uses=False,
            known_from="tried",
            strength="none",
            behind=["far", "attic_plug"],
        ),
    ]

    floor = read_floor(read(_attic(), links), "down")

    assert floor is not None
    assert floor["above"]["through"] == [{"id": "plug", "count": 2}]


def test_a_loop_of_routes_still_comes_in_somewhere() -> None:
    """Far's route table says far to the attic plug and back: a loop.

    Every hop is led to by another, so no hop is the start: far still comes
    in through the kitchen plug, from its own node.
    """
    links = _links([])
    links["links"] += [
        _link("far", "attic_plug", behind=["far"]),
        _link("attic_plug", "far", behind=["far"]),
        _link("attic_plug", "plug", behind=["far", "attic_plug"]),
    ]

    floor = read_floor(read(_attic(), links), "down")

    assert floor is not None
    assert floor["above"]["devices"] == len(["far", "attic_plug"])
    assert floor["above"]["through"] == [{"id": "plug", "count": 2}]


def test_a_loop_still_comes_in_next_to_a_way_that_stays_upstairs() -> None:
    """Far's Z-Wave twin goes no further than the attic, its Zigbee loops.

    The Z-Wave hop is where a way starts, and it never comes down: the loop
    still does, through the kitchen plug.
    """
    links = _links([])
    links["links"] += [
        _link(
            "far",
            "attic_plug",
            protocol="zwave",
            entry_id="zwave-entry",
            from_node="far_z",
            to_node="attic_plug_z",
            behind=["far"],
        ),
        _link("far", "attic_plug", behind=["far"]),
        _link("attic_plug", "far", behind=["far"]),
        _link("attic_plug", "plug", behind=["far", "attic_plug"]),
    ]

    floor = read_floor(read(_attic(), links), "down")

    assert floor is not None
    assert floor["above"]["devices"] == len(["far", "attic_plug"])
    assert floor["above"]["through"] == [{"id": "plug", "count": 2}]


@pytest.mark.parametrize(
    ("levels", "above", "below"),
    [
        pytest.param((-1, 0, 1), "first", "basement", id="by level"),
        pytest.param((None, 0, 1), "basement", "first", id="a floor without a level"),
    ],
)
async def test_above_and_below_follow_the_levels(
    hass: HomeAssistant,
    levels: tuple[int | None, int, int],
    above: str,
    below: str,
) -> None:
    """Test floors listed from the ground up: above is the higher level.

    A plug on each floor, the other two going through the one on the ground
    floor. With a level missing, Home Assistant's order says what is above,
    the way the picture draws it.
    """
    floors: dict[str, str] = {}
    plugs: dict[str, str] = {}
    entry = MockConfigEntry(domain="zha")
    entry.add_to_hass(hass)
    for name, level in zip(("basement", "ground", "first"), levels, strict=True):
        floor = fr.async_get(hass).async_create(name, level=level)
        area = ar.async_get(hass).async_create(f"{name} hall", floor_id=floor.floor_id)
        plug = dr.async_get(hass).async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("zha", name)}, name=name
        )
        dr.async_get(hass).async_update_device(plug.id, area_id=area.id)
        floors[name] = floor.floor_id
        plugs[name] = plug.id
    links = _links([])
    links["links"] = [
        _link(plugs[name], plugs["ground"], behind=[plugs[name]])
        for name in ("basement", "first")
    ]

    reading = read(async_overview(hass, async_read_model(hass)), links)
    found = read_floor(reading, floors["ground"])

    assert found is not None
    assert found["above"]["places"] == [floors[above]]
    assert found["below"]["places"] == [floors[below]]


# The network Home Assistant is on itself: a router's client table, Wi-Fi
# and cable. It never reaches Home Assistant's own radio, so nothing in it
# is `to_home`: a way in ends at the top of what the router says.


def _client(device: str, to: str, protocol: str, **overrides: Any) -> dict[str, Any]:
    wifi = protocol == "wifi"
    return (
        _link(device, to)
        | {
            "protocol": protocol,
            "source": "unifi",
            "entry_id": "unifi-entry",
            "from_node": f"mac-{device}",
            "to_node": f"mac-{to}",
            "known_from": "client_table",
            "strength": "strong" if wifi else None,
            "value": -55 if wifi else None,
            "unit": "dBm" if wifi else None,
            "heard_by": "to" if wifi else None,
        }
        | overrides
    )


def _office() -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a laptop on Wi-Fi and a printer on a cable, up to the gateway.

    The laptop is on the access point, the printer on a port of the switch,
    the access point hangs on the switch by cable, the switch on the gateway.
    """
    overview = _home(
        _device("laptop", integration="unifi"),
        _device("printer", integration="ipp"),
        _device("ap", integration="unifi"),
        _device("switch", integration="unifi"),
        _device("gateway", integration="unifi"),
    )
    links = _links(
        [],
        _source(
            protocol="wifi",
            integration="unifi",
            entry_id="unifi-entry",
            title="UniFi Network",
        ),
    )
    links["links"] += [
        _client("laptop", "ap", "wifi"),
        _client("printer", "switch", "wired", port=7),
        _client("ap", "switch", "wired", port=1),
        _client("switch", "gateway", "wired", port=2),
    ]
    return overview, links


def test_a_network_that_ends_nowhere_gives_every_device_its_way() -> None:
    """Nothing on the router's network reaches Home Assistant's own radio.

    Each device still has its way: the laptop Wi-Fi, the rest a cable, and
    none of them is where a network reaches Home Assistant.
    """
    reading = read(*_office())

    assert {
        device: reading.devices[device]["way"]
        for device in ("laptop", "printer", "ap", "switch", "gateway")
    } == {
        "laptop": "wifi",
        "printer": "wired",
        "ap": "wired",
        "switch": "wired",
        "gateway": "wired",
    }
    assert reading.home_ends == ["coordinator"]
    assert not any(node["home"] for node in reading.nodes)


def test_the_backbone_of_the_network_ends_at_the_gateway() -> None:
    """The access point and the switch pass others on: their way in is drawn.

    The access point passes its clients on over Wi-Fi and hangs on the
    switch by cable: that cable is its way in all the same. The gateway
    has none: it is the top of what the router says.
    """
    reading = read(*_office())

    assert {
        (hop["protocol"], hop["from"], hop["to"])
        for hop in reading.backbones
        if hop["protocol"] in ("wifi", "wired")
    } == {("wired", "ap", "switch"), ("wired", "switch", "gateway")}
    assert reading.devices["ap"]["passes_on"]
    assert reading.devices["switch"]["passes_on"]


def test_a_floor_of_the_network_that_ends_nowhere() -> None:
    """The router's network on one floor: no way in comes from elsewhere."""
    floor = read_floor(read(*_office()), "down")

    assert floor is not None
    assert floor["above"] is None
    assert floor["below"] is None
    assert not any(end in ("ap", "switch", "gateway") for end in floor["home_ends"])


def test_a_matter_entry_draws_only_its_thread_way() -> None:
    """One Matter entry carries Thread links and Wi-Fi signals.

    The Thread router passes its child on, so its own Thread way is drawn.
    The Wi-Fi Matter device only says how well it hears its access point:
    no link, so no hop of a backbone.
    """
    overview = _home(
        _device("router", integration="matter"),
        _device("child", integration="matter", domain="binary_sensor"),
        _device("speaker", integration="matter"),
    )
    matter = {"source": "matter", "entry_id": "matter-entry"}
    links = _links(
        [
            _signal(
                "speaker",
                protocol="wifi",
                source="matter",
                entry_id="matter-entry",
                value=-60,
                unit="dBm",
            )
        ],
        _source(
            protocol="thread",
            integration="matter",
            entry_id="matter-entry",
            title="Matter",
        ),
    )
    links["links"] += [
        _link("child", "router", protocol="thread", known_from="child") | matter,
        _link(
            "router",
            None,
            protocol="thread",
            to_node="border",
            to_name="Living-Room",
            to_home=True,
        )
        | matter,
    ]

    reading = read(overview, links)

    assert [
        (hop["protocol"], hop["from"], hop["to"], hop["node"])
        for hop in reading.backbones
        if hop["protocol"] in ("thread", "wifi")
    ] == [("thread", "router", None, '["matter-entry","border"]')]
    assert reading.devices["speaker"]["way"] == "wifi"


def test_passing_on_in_one_network_draws_nothing_in_another() -> None:
    """Two UniFi sites: the access point passes clients on in one only.

    Its cable in the other site is no way in of a backbone: nobody there
    leans on it.
    """
    overview, links = _office()
    links["links"] = [
        link for link in links["links"] if link["protocol"] not in ("wifi", "wired")
    ] + [
        _client("laptop", "ap", "wifi"),
        _client("ap", "switch", "wired", entry_id="unifi-other"),
    ]

    reading = read(overview, links)

    assert reading.devices["ap"]["passes_on"]
    assert not [hop for hop in reading.backbones if hop["protocol"] == "wired"]


JUST_NOW = {"at": "2026-12-05T11:59:00Z", "exact": True}


def _laptop_heard_twice(*, matter: dict[str, Any], unifi: dict[str, Any]) -> Any:
    """Return the office with Matter saying how well the laptop hears Wi-Fi too."""
    overview, links = _office()
    links["links"] = [link for link in links["links"] if link["from"] != "laptop"] + [
        _client("laptop", "ap", "wifi", measured=unifi)
    ]
    links["signals"].append(
        _signal(
            "laptop",
            protocol="wifi",
            source="matter",
            entry_id="matter-entry",
            strength="weak",
            value=-88,
            unit="dBm",
            measured=matter,
        )
    )
    return read(overview, links)


def test_the_client_table_heard_last_says_how_well() -> None:
    """Matter and UniFi both hear the laptop: one way in, the latest strength.

    The way in is still the one to the access point, and the weak Matter
    reading of two hours ago is no weak way any more.
    """
    reading = _laptop_heard_twice(matter=TWO_HOURS_AGO, unifi=JUST_NOW)

    laptop = reading.devices["laptop"]
    assert (laptop["way"], laptop["strength"], laptop["strength_source"]) == (
        "wifi",
        "strong",
        "unifi",
    )
    assert laptop["measured"] == JUST_NOW
    assert not [way for way in reading.weak if way["device"] == "laptop"]


def test_matter_heard_last_says_how_well() -> None:
    """Matter heard the laptop after the controller: its word is the strength."""
    reading = _laptop_heard_twice(matter=JUST_NOW, unifi=TWO_HOURS_AGO)

    laptop = reading.devices["laptop"]
    assert (laptop["way"], laptop["strength"], laptop["strength_source"]) == (
        "wifi",
        "weak",
        "matter",
    )
    assert laptop["measured"] == JUST_NOW
    assert [way["device"] for way in reading.weak] == ["laptop"]


@pytest.mark.parametrize("area", [None, "hallway"])
def test_the_line_of_a_client_table_says_the_latest_wifi_reading(
    area: str | None,
) -> None:
    """Test the laptop's line says what its row says: Matter, heard last.

    The line still ends at the access point the table names. How strong and
    how old is the later reading's, in the whole home and in a room.
    """
    reading = _laptop_heard_twice(matter=JUST_NOW, unifi=TWO_HOURS_AGO)

    found = answer(reading) if area is None else answer(reading, area=area)

    (line,) = _lines_of(found, "laptop")
    assert line["to"]["id"] == "ap"
    assert (line["strength"], line["measured"]) == ("weak", JUST_NOW)


def test_of_one_moment_the_exact_reading_says_how_well() -> None:
    """Two readings of one moment: the one measured then wins.

    The other is that old at least, so maybe older: never the freshest.
    """
    reading = _laptop_heard_twice(matter=JUST_NOW, unifi={**JUST_NOW, "exact": False})

    laptop = reading.devices["laptop"]
    assert (laptop["strength"], laptop["strength_source"]) == ("weak", "matter")


def test_a_twin_on_the_client_table_is_drawn_once() -> None:
    """A Bluetooth proxy on Wi-Fi: UniFi's tracker and ESPHome's device.

    Drawn once, as the ESPHome device, its way in Wi-Fi. It still passes
    Bluetooth on: the tag it hears leans on it.
    """
    overview, links = _office()
    overview["devices"] += [
        _device("proxy", integration="esphome"),
        _device("proxy_tracker", integration="unifi", twin_of="proxy"),
        _device("tag", integration="bluetooth"),
    ]
    overview["areas"][1]["devices"] += ["proxy", "proxy_tracker", "tag"]
    links["links"] += [
        _client("proxy_tracker", "ap", "wifi"),
        _link("tag", "proxy")
        | {
            "protocol": "bluetooth",
            "source": "bluetooth",
            "entry_id": "bluetooth-entry",
            "known_from": "hearing",
            "to_home": True,
        },
    ]

    reading = read(overview, links)

    assert "proxy_tracker" not in reading.devices
    proxy = reading.devices["proxy"]
    assert (proxy["way"], proxy["passes_on"], proxy["on_network"]) == (
        "wifi",
        True,
        True,
    )
    assert not [hop for hop in reading.backbones if hop["from"] == "proxy"]


def test_a_cloud_vacuum_on_the_wifi() -> None:
    """A vacuum reached through its maker's cloud, that UniFi sees on the Wi-Fi.

    Three facts, all true: its way in is Wi-Fi, it is on this network, and
    Home Assistant reaches it through a cloud service.
    """
    overview, links = _office()
    overview["devices"] += [
        _device("vacuum", integration="ring"),
        _device("vacuum_tracker", integration="unifi", twin_of="vacuum"),
    ]
    overview["areas"][1]["devices"] += ["vacuum", "vacuum_tracker"]
    links["links"].append(_client("vacuum_tracker", "ap", "wifi"))
    # The router's device says nothing of how the vacuum is reached.
    links["reached_over"] = {"vacuum": "cloud"}
    links["on_network"] = ["vacuum", "vacuum_tracker"]

    vacuum = read(overview, links).devices["vacuum"]

    assert (vacuum["way"], vacuum["on_network"], vacuum["reached_over"]) == (
        "wifi",
        True,
        "cloud",
    )


def test_how_home_assistant_reaches_a_device() -> None:
    """Each from its own source: how it is reached, and if it is on this network.

    On Wi-Fi or a cable is on this network, whatever its integration does.
    One twin reached without a cloud service is a way without one. Local is
    no address: a stick on USB is local, and nothing says it is on this
    network. Nothing said is null, never false.
    """
    overview, links = _office()
    overview["devices"] += [
        _device("doorbell", integration="ring"),
        _device("heater", integration="ring"),
        _device("heater_plug", integration="shelly", twin_of="heater"),
        _device("stick", integration="rfxtrx"),
    ]
    overview["areas"][1]["devices"] += ["doorbell", "heater", "heater_plug", "stick"]
    links["reached_over"] = {
        "laptop": "local",
        "doorbell": "cloud",
        "heater": "cloud",
        "heater_plug": "local",
        "stick": "local",
    }
    links["on_network"] = ["heater_plug"]

    reading = read(overview, links)

    assert {
        device: (
            reading.devices[device]["reached_over"],
            reading.devices[device]["on_network"],
        )
        for device in ("laptop", "printer", "doorbell", "heater", "stick", "plug")
    } == {
        "laptop": ("local", True),
        "printer": (None, True),
        "doorbell": ("cloud", None),
        "heater": ("local", True),
        "stick": ("local", None),
        "plug": (None, None),
    }


def test_clients_without_a_device_are_a_count_on_their_access_point() -> None:
    """The phones on the access point: a number on its row, and nothing more."""
    overview, links = _office()
    links["unnamed"] = [
        {
            "protocol": "wifi",
            "entry_id": "unifi-entry",
            "node": "mac-ap",
            "device": "ap",
            "count": 2,
        },
        {
            "protocol": "wired",
            "entry_id": "unifi-entry",
            "node": "mac-switch",
            "device": "switch",
            "count": 1,
        },
        # A switch Home Assistant has no device for: nowhere to say it.
        {
            "protocol": "wired",
            "entry_id": "unifi-entry",
            "node": "mac-other",
            "device": None,
            "count": 4,
        },
    ]

    rows = {row["id"]: row for row in answer(read(overview, links))["devices"]}

    assert {
        device: rows[device]["clients_without_device"]
        for device in ("ap", "switch", "gateway", "laptop")
    } == {"ap": 2, "switch": 1, "gateway": 0, "laptop": 0}


def _mesh(first: str, second: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a laptop on a FRITZ!'s Wi-Fi and a printer on its cable.

    The mesh names the FRITZ! only by its name: a node without a device,
    one node for both. `first` and `second` say which link comes first.
    """
    overview = _home(
        _device("laptop", integration="fritz"),
        _device("printer", integration="fritz"),
    )
    links = _links(
        [],
        _source(
            protocol="wifi",
            integration="fritz",
            entry_id="fritz-entry",
            title="FRITZ!Box 7590",
        ),
    )
    by_protocol = {
        "wifi": _client("laptop", "box", "wifi", entry_id="fritz-entry", to_node="Box")
        | {"to": None},
        "wired": _client(
            "printer", "box", "wired", entry_id="fritz-entry", to_node="Box"
        )
        | {"to": None},
    }
    links["links"] += [by_protocol[first], by_protocol[second]]
    return overview, links


@pytest.mark.parametrize(("first", "second"), [("wifi", "wired"), ("wired", "wifi")])
def test_a_router_node_on_wifi_and_cable_is_one_node(first: str, second: str) -> None:
    """Test a FRITZ! with a client on Wi-Fi and one on cable is one node.

    Which network it goes under does not hang on which link came first:
    the first of the networks in X-ray's order, Wi-Fi before cable.
    """
    floor = read_floor(read(*_mesh(first, second)), "down")

    assert floor is not None
    assert floor["nodes"] == [
        {
            "key": '["fritz-entry","Box"]',
            "name": "Box",
            "protocol": "wifi",
            "home": False,
        }
    ]


@pytest.mark.parametrize(
    "scope", [{}, {"floor": "down"}, {"area": "hallway"}], ids=["home", "floor", "room"]
)
def test_a_networks_age_is_its_oldest_reading_that_says_when(
    scope: dict[str, str],
) -> None:
    """Test a reading of no known moment leaves the network's age alone.

    Like Mikrotik's Wi-Fi strength next to UniFi's: the network is as old
    as its oldest reading that says when, in the whole home, on a floor and
    in a room. Only a network none of whose readings says when is of no
    known age.
    """
    overview, links = _office()
    tablet = _device("tablet", integration="mikrotik")
    overview["devices"].append(tablet)
    overview["areas"][1]["devices"].append("tablet")
    links["links"].append(
        _client(
            "tablet",
            "router",
            "wifi",
            entry_id="mikrotik-entry",
            to_node="router",
            measured={"at": None, "exact": False},
        )
        | {"to": None}
    )

    found = answer(read(overview, links), **scope)

    (wifi,) = (
        network for network in found["networks"] if network["protocol"] == "wifi"
    )
    assert wifi["measured"] == TWO_HOURS_AGO


@pytest.mark.parametrize(("first", "second"), [("wifi", "wired"), ("wired", "wifi")])
def test_a_router_node_of_the_backbone_is_one_node(first: str, second: str) -> None:
    """Test the backbone keeps one network for a FRITZ! on Wi-Fi and cable.

    A repeater hangs on it over the air, an access point by cable: both
    pass clients on, so both ways in are drawn, to one node.
    """
    overview = _home(
        _device("repeater", integration="fritz"),
        _device("ap", integration="fritz"),
        _device("phone", integration="fritz"),
        _device("laptop", integration="fritz"),
    )
    links = _links(
        [],
        _source(
            protocol="wifi",
            integration="fritz",
            entry_id="fritz-entry",
            title="FRITZ!Box 7590",
        ),
    )
    fritz = {"entry_id": "fritz-entry"}
    ways_in = {
        "wifi": _client("repeater", "box", "wifi", to_node="Box", **fritz)
        | {"to": None},
        "wired": _client("ap", "box", "wired", to_node="Box", **fritz) | {"to": None},
    }
    links["links"] += [
        ways_in[first],
        ways_in[second],
        _client("phone", "repeater", "wifi", **fritz),
        _client("laptop", "ap", "wifi", **fritz),
    ]

    reading = read(overview, links)

    assert reading.nodes == [
        {
            "key": '["fritz-entry","Box"]',
            "protocol": "wifi",
            "name": "Box",
            "home": False,
        }
    ]


def _proxy_and_omada() -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the office with a Bluetooth proxy, and an Omada access point.

    The proxy is on the UniFi Wi-Fi and hears a tag. The Omada access point
    has a phone on its Wi-Fi, and Omada says nothing of what it hangs on.
    """
    overview, links = _office()
    overview["devices"] += [
        _device("proxy", integration="esphome"),
        _device("tag", integration="bluetooth"),
        _device("omada_ap", integration="tplink_omada"),
        _device("phone", integration="mobile_app"),
    ]
    overview["areas"][1]["devices"] += ["proxy", "tag", "omada_ap", "phone"]
    links["links"] += [
        _client("proxy", "ap", "wifi"),
        _link("tag", "proxy")
        | {
            "protocol": "bluetooth",
            "source": "bluetooth",
            "entry_id": "bluetooth-entry",
            "known_from": "hearing",
            "to_home": True,
        },
        _client("phone", "omada_ap", "wifi", source="tplink_omada", entry_id="omada"),
    ]
    return overview, links


def test_says_over_which_networks_a_device_passes_others_on() -> None:
    """The access point over Wi-Fi, the switch and gateway by cable.

    A Bluetooth proxy on the Wi-Fi passes on Bluetooth, never Wi-Fi. An
    access point with no uplink read still passes its Wi-Fi on.
    """
    rows = {row["id"]: row for row in answer(read(*_proxy_and_omada()))["devices"]}

    assert {
        device: rows[device]["passes_on_over"]
        for device in (
            "ap",
            "switch",
            "gateway",
            "proxy",
            "omada_ap",
            "laptop",
            "tag",
        )
    } == {
        "ap": ["wifi"],
        "switch": ["wired"],
        "gateway": ["wired"],
        "proxy": ["bluetooth"],
        "omada_ap": ["wifi"],
        "laptop": [],
        "tag": [],
    }


def test_clients_without_a_device_make_their_access_point_pass_on() -> None:
    """Only a count, no link: still a network it passes others on over."""
    overview, links = _office()
    links["links"] = [link for link in links["links"] if link["from"] != "laptop"]
    links["unnamed"] = [
        {
            "protocol": "wifi",
            "entry_id": "unifi-entry",
            "node": "mac-ap",
            "device": "ap",
            "count": 3,
        }
    ]

    device = read(overview, links).devices["ap"]

    assert device["passes_on_over"] == ["wifi"]
    assert device["passes_on"]


def test_passes_on_is_whether_it_passes_on_over_any_network() -> None:
    """One fact, two shapes: `passes_on` never says other than the list."""
    reading = read(*_proxy_and_omada())

    assert all(
        device["passes_on"] == bool(device["passes_on_over"])
        for device in reading.devices.values()
    )


@pytest.mark.parametrize("key", sorted(load_cases()["cases"]))
def test_every_recorded_device_has_its_networks_as_a_list(key: str) -> None:
    """Always a list, empty when nothing: never missing, never null."""
    found = load_cases()["cases"][key]["answer"]
    if found is None:
        return

    for device in found["devices"]:
        assert isinstance(device["passes_on_over"], list)
        assert device["passes_on"] == bool(device["passes_on_over"])


def test_a_device_passes_on_over_the_same_networks_in_every_scope() -> None:
    """The whole home, its floor and its room say the same of a device."""
    reading = read(*_proxy_and_omada())

    def networks(found: dict[str, Any]) -> dict[str, list[str]]:
        return {row["id"]: row["passes_on_over"] for row in found["devices"]}

    home = networks(answer(reading))
    floor = networks(answer(reading, floor="down"))
    room = networks(answer(reading, area="hallway"))

    for device in ("ap", "omada_ap", "proxy", "switch"):
        assert home[device] == floor[device] == room[device]


# Every line X-ray knows of the whole home: a device's own hop, and for one
# no network names a hop of, a line to the hub Home Assistant registers it
# behind.


_ZWAVE = {"protocol": "zwave", "source": "zwave_js", "entry_id": "zwave-entry"}

# Of the big home: a line for every device but six, and its answer of the
# whole home in bytes, measured at 152 KB: who says a line's word, and
# whether it is a bridge's word or its last, on every line.
_BIG_HOME_LINES = 203
_BIG_HOME_MOST_BYTES = 170_000


def _lines_of(found: dict[str, Any], device: str) -> list[dict[str, Any]]:
    """Return the lines of an answer that start at a device."""
    return [line for line in found["lines"] if line["from"].get("id") == device]


def _hue_home(status: str) -> dict[str, Any]:
    """Return the kitchen, and the bulb with what the Hue Bridge says of it."""
    return _links(
        [_hue("bulb", status)],
        _source(integration="hue", entry_id="hue-entry", title="Hue Bridge"),
    )


@pytest.mark.parametrize(
    ("status", "strength"),
    [("reached", None), ("issue", None), ("one_way", "weak"), ("unreachable", None)],
)
def test_a_hue_bulb_has_a_line_to_its_bridge_with_its_word(
    status: str, strength: str | None
) -> None:
    """Test the bridge's word goes on the line: weak only when it is one way."""
    found = answer(read(_home(), _hue_home(status)))

    (line,) = _lines_of(found, "bulb")
    assert line["to"] == {"kind": "device", "id": "bridge"}
    assert line["known_from"] == "through_hub"
    assert line["status"] == status
    assert line["strength"] == strength
    assert line["probably"] is False
    assert line["backbone"] is False


def test_a_box_rates_the_line_to_it_with_its_own_word() -> None:
    """Test an io-homecontrol box's word on a device rates its line, medium too."""
    overview = _home(_device("blinds", integration="overkiz", hub="bridge"))
    links = _links(
        [
            _signal(
                "blinds",
                protocol="io_homecontrol",
                source="overkiz",
                entry_id="tahoma",
                strength="medium",
                value=None,
                unit=None,
                measured={"at": None, "exact": False},
            )
        ],
        _source(
            protocol="io_homecontrol",
            integration="overkiz",
            entry_id="tahoma",
            title="TaHoma",
        ),
    )

    (line,) = _lines_of(answer(read(overview, links)), "blinds")

    assert (line["protocol"], line["strength"]) == ("io_homecontrol", "medium")
    assert line["known_from"] == "through_hub"


def test_a_route_wins_over_the_hub() -> None:
    """Test an end device its router lists as a child has that line, no hub line."""
    overview = _home()
    for device in overview["devices"]:
        if device["id"] == "sensor":
            device["hub"] = "coordinator"

    found = answer(read(overview, _links([])))

    (line,) = _lines_of(found, "sensor")
    assert line["to"] == {"kind": "device", "id": "plug"}
    assert line["known_from"] == "child"
    assert line["backbone"] is False


@pytest.mark.parametrize(("heard", "strength"), [("medium", None), ("weak", "weak")])
def test_an_end_device_in_no_table_hangs_on_its_coordinator(
    heard: str, strength: str | None
) -> None:
    """Test a device no table lists gets a line to its hub, rated only when weak.

    Its last hop is the hop into the coordinator, not its own: a strong one
    says nothing of the hops before. A weak one is weak all the same.
    """
    overview = _home(_device("button", hub="coordinator", domain="event"))
    links = _links([_signal("button", source="zha", entry_id="zha-entry")])
    links["signals"][0]["strength"] = heard

    (line,) = _lines_of(answer(read(overview, links)), "button")

    assert line["to"] == {"kind": "device", "id": "coordinator"}
    assert (line["protocol"], line["strength"]) == ("zigbee", strength)
    assert line["known_from"] == "through_hub"


def test_a_hub_nobody_reads_draws_its_line_as_a_hub() -> None:
    """Test a device behind a hub of no network X-ray reads: a `hub` line."""
    overview = _home(
        _device("lock_bridge", kind="hub", integration="nuki"),
        _device("lock", integration="nuki", hub="lock_bridge", domain="lock"),
    )

    found = answer(read(overview, _links([])))

    (line,) = _lines_of(found, "lock")
    assert (line["protocol"], line["to"]) == (
        "hub",
        {"kind": "device", "id": "lock_bridge"},
    )
    assert line["strength"] is None
    assert line["measured"] == {"at": None, "exact": False}
    # Still a hub X-ray cannot read into: the note says so.
    assert {"id": "lock_bridge", "devices": 1} in found["hidden"]


def test_a_hub_the_picture_does_not_draw_has_no_line() -> None:
    """Test a device behind a service, like a cloud account, has no hub line."""
    overview = _home(
        _device("account", kind="service", integration="nuki"),
        _device("lock", integration="nuki", hub="account", domain="lock"),
    )

    assert not _lines_of(answer(read(overview, _links([]))), "lock")


def test_a_try_that_did_not_arrive_is_a_line_that_does_not_reach() -> None:
    """Test a Z-Wave node that only tried says so on its line to the stick."""
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links([])
    links["links"].append(
        _link("radiator", "stick")
        | _ZWAVE
        | {
            "uses": False,
            "known_from": "tried",
            "strength": "none",
            "route_for": "radiator",
            "to_home": True,
        }
    )

    (line,) = _lines_of(answer(read(overview, links)), "radiator")

    assert line["known_from"] == "through_hub"
    assert line["status"] == "unreachable"
    assert line["strength"] == "none"
    assert line["measured"] == TWO_HOURS_AGO


def test_a_folded_not_reached_says_whose_only_when_all_say_it_alike() -> None:
    """Test a folded line says who does not reach only when all say it so."""

    def line(status: str | None, by: str | None, *, last: bool = False) -> dict:
        return {
            "strength": "none" if status == "unreachable" else None,
            "strength_by_word": False,
            "measured": {"at": None, "exact": False},
            "status": status,
            "unreachable_by": by,
            "status_last": last,
            "behind": {},
        }

    bridge = line("unreachable", "bridge", last=True)
    tried = line("unreachable", "tried")
    reached = line("reached", None)

    # Alike: the bridge's word, its last too.
    folded = _merged_hub_line(bridge, line("unreachable", "bridge", last=True))
    assert (folded["unreachable_by"], folded["status_last"]) == ("bridge", True)
    assert _merged_hub_line(tried, reached)["unreachable_by"] == "tried"
    assert _merged_hub_line(reached, bridge)["unreachable_by"] == "bridge"

    # Mixed: nobody can tell whose, and so no last word of the bridge.
    for one, other in ((bridge, tried), (tried, bridge)):
        mixed = _merged_hub_line(one, other)
        assert mixed["status"] == "unreachable"
        assert mixed["unreachable_by"] is None
        assert mixed["status_last"] is False

    # Not unreachable: nobody to name.
    assert _merged_hub_line(reached, line("issue", None))["unreachable_by"] is None


@pytest.mark.parametrize(
    ("at", "last"), [(None, True), ("2026-12-05T10:00:00Z", False)]
)
def test_a_hue_bulb_line_says_when_its_word_is_the_last(
    at: str | None, *, last: bool
) -> None:
    """Test a word of before Home Assistant lost the bridge says so on the line."""
    links = _hue_home("issue")
    links["signals"][0]["measured"] = {"at": at, "exact": at is not None}

    (line,) = _lines_of(answer(read(_home(), links)), "bulb")

    assert line["status"] == "issue"
    assert line["status_last"] is last


@pytest.mark.parametrize("earlier", ["reached", "unreachable"])
def test_a_try_that_did_not_arrive_is_never_a_last_word(earlier: str) -> None:
    """Test a failed try is said now, and by the try, whatever its bridge said.

    Also an earlier word of the bridge that it does not reach the device:
    the try says so now, never the bridge.
    """
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links(
        [
            _signal(
                "radiator",
                protocol="zwave",
                status=earlier,
                measured={"at": None, "exact": False},
            )
        ]
    )
    links["links"].append(
        _link("radiator", "stick")
        | _ZWAVE
        | {
            "uses": False,
            "known_from": "tried",
            "strength": "none",
            "route_for": "radiator",
            "to_home": True,
        }
    )
    reading = read(overview, links)
    assert reading.devices["radiator"]["says"]["last"] is True

    (line,) = _lines_of(answer(reading), "radiator")

    assert line["status"] == "unreachable"
    assert line["unreachable_by"] == "tried"
    assert line["status_last"] is False


def test_a_zwave_end_device_draws_its_own_first_hop() -> None:
    """Test a node nobody routes through has its own hop as a line."""
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links([])
    links["links"].append(
        _link("radiator", "stick") | _ZWAVE | {"route_for": "radiator", "to_home": True}
    )

    (line,) = _lines_of(answer(read(overview, links)), "radiator")

    assert (line["known_from"], line["backbone"]) == ("route_table", False)


def test_a_bluetooth_device_has_a_line_to_the_proxy_home_assistant_uses() -> None:
    """Test only the scanner Home Assistant picks: another that hears it is none."""
    overview = _home(
        _device("proxy", integration="esphome"),
        _device("other_proxy", integration="esphome"),
        _device("thermometer", integration="switchbot", domain="sensor"),
    )
    bluetooth = {
        "protocol": "bluetooth",
        "source": "bluetooth",
        "entry_id": "bluetooth-entry",
        "known_from": "hearing",
    }
    links = _links([])
    links["links"] += [
        _link("thermometer", "proxy") | bluetooth,
        _link("thermometer", "other_proxy") | bluetooth | {"uses": False},
    ]

    (line,) = _lines_of(answer(read(overview, links)), "thermometer")

    assert line["to"] == {"kind": "device", "id": "proxy"}
    assert (line["protocol"], line["backbone"]) == ("bluetooth", False)


def test_a_wifi_client_has_a_line_to_its_access_point() -> None:
    """Test a laptop on Wi-Fi is drawn to its access point, not as backbone."""
    found = answer(read(*_office()))

    (line,) = _lines_of(found, "laptop")
    assert line["to"] == {"kind": "device", "id": "ap"}
    assert (line["known_from"], line["backbone"]) == ("client_table", False)
    (cable,) = _lines_of(found, "ap")
    assert cable["backbone"] is True


def _twins(*, routed: bool) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return a Hue Bridge that is a UniFi client too: one thing, two hubs.

    As a Hue device it hangs on a hub of its own; as a UniFi client, on the
    access point. With `routed`, UniFi lists it as a client.
    """
    overview, links = _office()
    overview["devices"] += [
        _device("hue_box", kind="hub", integration="hue", hub="bulb"),
        _device(
            "hue_box_on_unifi",
            integration="unifi",
            hub="ap",
            twin_of="hue_box",
        ),
    ]
    hallway = next(area for area in overview["areas"] if area["id"] == "hallway")
    hallway["devices"] += ["hue_box", "hue_box_on_unifi"]
    if routed:
        links["links"].append(_client("hue_box_on_unifi", "ap", "wifi"))
    return overview, links


def test_a_twin_with_a_way_in_has_no_second_line_to_a_hub() -> None:
    """Test the reader that has a way in wins, for the thing both twins are."""
    found = answer(read(*_twins(routed=True)))

    (line,) = _lines_of(found, "hue_box")
    assert line["to"] == {"kind": "device", "id": "ap"}
    assert line["known_from"] == "client_table"


def test_twins_with_only_a_hub_have_one_line_to_the_drawn_ones_hub() -> None:
    """Test twins with only a hub each: one line, to the hub of the drawn twin."""
    found = answer(read(*_twins(routed=False)))

    (line,) = _lines_of(found, "hue_box")
    assert line["to"] == {"kind": "device", "id": "bulb"}
    assert line["known_from"] == "through_hub"


def test_a_device_that_is_a_hub_carries_the_ones_behind_it() -> None:
    """Test a hub behind a hub: its own line carries the devices behind it."""
    overview = _home(
        _device("lock_bridge", kind="hub", integration="nuki", hub="bridge"),
        _device("lock", integration="nuki", hub="lock_bridge", domain="lock"),
    )

    found = answer(read(overview, _links([])))

    (line,) = _lines_of(found, "lock_bridge")
    assert line["behind"] == ["lock_bridge", "lock"]


def test_a_hub_behind_a_hub_carries_the_devices_routed_to_it() -> None:
    """Test a coordinator behind a bridge carries what has a route to it.

    The sensor's hop to the coordinator is named, so it has no line to a
    hub. It still leans on the coordinator, and so on the bridge.
    """
    overview = _home()
    for device in overview["devices"]:
        if device["id"] == "coordinator":
            device["hub"] = "bridge"

    found = answer(read(overview, _links([])))

    (line,) = [
        line
        for line in _lines_of(found, "coordinator")
        if line["known_from"] == "through_hub"
    ]
    assert line["to"] == {"kind": "device", "id": "bridge"}
    assert {"coordinator", "plug", "sensor"} <= set(line["behind"])


def test_a_repeater_whose_own_route_failed_says_it_tried() -> None:
    """Test a hop on the route of another is no message of its own arriving.

    The radiator gets home over the repeater. The repeater's own last
    message did not: its row says it tried, like the weak list.
    """
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("repeater", integration="zwave_js", hub="stick"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links([])
    links["links"] += [
        _link("radiator", "repeater") | _ZWAVE | {"route_for": "radiator"},
        _link("repeater", "stick")
        | _ZWAVE
        | {"route_for": "radiator", "to_home": True},
        _link("repeater", "stick")
        | _ZWAVE
        | {
            "route_for": "repeater",
            "uses": False,
            "known_from": "tried",
            "strength": None,
            "to_home": True,
        },
    ]
    reading = read(overview, links)

    assert reading.devices["repeater"]["tried"] is True
    assert [way["kind"] for way in reading.weak if way["device"] == "repeater"] == [
        "tried"
    ]


def test_a_room_says_where_the_hub_it_is_behind_reaches_home() -> None:
    """Test a hub elsewhere, the end of a network, is a home end of the room.

    The button in the hallway has no hop, only its coordinator in the
    kitchen, which is where Zigbee reaches Home Assistant.
    """
    overview = _home(_device("button", hub="coordinator"))

    found = answer(read(overview, _links([])), area="hallway")

    assert "coordinator" in found["home_ends"]


def test_a_floor_draws_a_line_to_a_hub_upstairs() -> None:
    """Test a hub line to a device on another floor ends above, and says where."""
    overview = _two_floors(
        _device("lock_bridge", kind="hub", integration="nuki"),
    )
    overview["devices"].append(
        _device("lock", integration="nuki", hub="lock_bridge", domain="lock")
    )
    hallway = next(area for area in overview["areas"] if area["id"] == "hallway")
    hallway["devices"].append("lock")

    found = answer(read(overview, _links([])), floor="down")

    (line,) = _lines_of(found, "lock")
    assert line["to"] == {"kind": "above"}
    # The line needs a place upstairs to end at, but where the ways of a
    # floor cross is the hops', never a hub's: no device counts as one.
    assert found["above"] == {
        "places": ["up"],
        "no_room": False,
        "devices": 0,
        "through": [],
    }


def test_a_floor_draws_two_devices_behind_one_hub_upstairs_as_one_line() -> None:
    """Test two hub lines a floor collapses into one keep both devices.

    Upstairs, both locks downstairs are `below`: one line, carrying both,
    unreachable when either is, and never what the floor carries the most.
    """
    overview = _two_floors(
        _device("lock_bridge", kind="hub", integration="nuki"),
    )
    overview["devices"] += [
        _device("lock", integration="nuki", hub="lock_bridge", domain="lock"),
        _device("back_lock", integration="nuki", hub="lock_bridge", domain="lock"),
    ]
    hallway = next(area for area in overview["areas"] if area["id"] == "hallway")
    hallway["devices"] += ["lock", "back_lock"]

    found = answer(read(overview, _links([])), floor="up")

    (line,) = [line for line in found["lines"] if line["known_from"] == "through_hub"]
    assert line["from"] == {"kind": "below"}
    assert sorted(line["behind"]) == ["back_lock", "lock"]
    assert found["busiest"] != line["key"]
    assert found["below"] == {
        "places": ["down"],
        "no_room": False,
        "devices": 0,
        "through": [],
    }


@pytest.mark.parametrize("order", ["reached first", "issue first"])
def test_two_hue_devices_on_one_floor_line_say_the_worse_word(order: str) -> None:
    """Test a merged line to a hub says the bridge's worst word, in any order."""
    overview = _two_floors(_device("hue_bridge", kind="hub", integration="hue"))
    overview["devices"] += [
        _device("lamp", integration="hue", hub="hue_bridge"),
        _device("strip", integration="hue", hub="hue_bridge"),
    ]
    hallway = next(area for area in overview["areas"] if area["id"] == "hallway")
    hallway["devices"] += ["lamp", "strip"]
    words = [_hue("lamp", "reached"), _hue("strip", "issue")]
    links = _links(
        words if order == "reached first" else words[::-1],
        _source(integration="hue", entry_id="hue-entry", title="Hue Bridge"),
    )

    found = answer(read(overview, links), floor="up")

    (line,) = [line for line in found["lines"] if line["known_from"] == "through_hub"]
    assert line["status"] == "issue"


def test_the_whole_home_never_calls_a_line_to_a_hub_the_busiest() -> None:
    """Test a hub behind a hub carries its devices, and is still no hop."""
    overview = _home(
        _device("lock_bridge", kind="hub", integration="nuki", hub="bridge"),
        _device("lock", integration="nuki", hub="lock_bridge", domain="lock"),
    )

    found = answer(read(overview, _links([])))

    hub_keys = {
        line["key"] for line in found["lines"] if line["known_from"] == "through_hub"
    }
    assert found["busiest"] not in hub_keys


def test_a_bluetooth_scanner_is_no_end_of_the_home() -> None:
    """Test the node of a scanner the whole home draws is never `home`.

    The adapter in the Home Assistant machine has no device: a node. It
    hears the thermometer, it is no place a network ends.
    """
    overview = _home(
        _device("thermometer", integration="switchbot", domain="sensor"),
    )
    links = _links([])
    links["links"].append(
        _link("thermometer", None, to_node="hci0")
        | {
            "protocol": "bluetooth",
            "source": "bluetooth",
            "entry_id": "bluetooth-entry",
            "known_from": "hearing",
            "to_home": True,
        }
    )

    found = answer(read(overview, links))

    (node,) = [node for node in found["nodes"] if node["protocol"] == "bluetooth"]
    assert node["home"] is False


def test_a_repeater_known_only_from_routes_has_no_line_to_its_hub() -> None:
    """Test a hop a route names wins over the hub, for a repeater too.

    The repeater has no route of its own, only the hop in the route of the
    radiator behind it. That hop is its way in: no second line to the stick.
    """
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("repeater", integration="zwave_js", hub="stick"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links([])
    links["links"] += [
        _link("radiator", "repeater") | _ZWAVE | {"route_for": "radiator"},
        _link("repeater", "stick")
        | _ZWAVE
        | {"route_for": "radiator", "to_home": True},
    ]

    found = answer(read(overview, links))

    (line,) = _lines_of(found, "repeater")
    assert line["to"] == {"kind": "device", "id": "stick"}
    assert line["known_from"] == "route_table"
    assert len({line["key"] for line in found["lines"]}) == len(found["lines"])


def test_a_weak_repeater_known_only_from_routes_is_counted_weak() -> None:
    """Test the hop a route names from a repeater is its way in, weak too.

    Drawn weak is counted weak: in its row, the weak list and its network.
    """
    overview = _home(
        _device("stick", kind="hub", integration="zwave_js"),
        _device("repeater", integration="zwave_js", hub="stick"),
        _device("radiator", integration="zwave_js", hub="stick"),
    )
    links = _links([])
    links["links"] += [
        _link("radiator", "repeater") | _ZWAVE | {"route_for": "radiator"},
        _link("repeater", "stick", strength="weak")
        | _ZWAVE
        | {"route_for": "radiator", "to_home": True},
    ]
    reading = read(overview, links)

    found = answer(reading)

    (line,) = _lines_of(found, "repeater")
    assert line["strength"] == "weak"
    assert reading.devices["repeater"]["strength"] == "weak"
    (zwave,) = [net for net in found["networks"] if net["protocol"] == "zwave"]
    assert zwave["weak"] == 1
    assert _weak_agrees(reading) == []


def test_a_room_draws_a_line_to_its_hub_elsewhere() -> None:
    """Test a hub line out of a room ends at the hub, in the room it is in."""
    found = answer(read(_home(), _hue_home("reached")), area="hallway")

    assert [
        line["to"] for line in found["lines"] if line["known_from"] == "through_hub"
    ] == [{"kind": "device", "id": "bridge"}]

    found = answer(read(_home(), _hue_home("reached")), area="kitchen")

    assert not [line for line in found["lines"] if line["known_from"] == "through_hub"]


def _weak_agrees(reading: Any) -> list[str]:
    """Return where what is drawn weak and what is counted weak disagree.

    A line drawn weak is in its network's count, by the device it starts
    at, and in the weak list. A device counted weak that has a line of its
    own, its own hop or one to its hub, has it drawn weak.

    Three are weak with no line to draw it on. They are meant, not a gap
    to fix:

    - A device with no line at all.
    - A hop of a node without a device: listed by the first device that
      leans on it (with `via`), and the whole home draws no node's hops.
    - A try on a network the device draws no line on: a try is never a
      line.
    """
    found = answer(reading)
    devices = {device["id"]: device for device in found["devices"]}
    counted = {device for device, row in devices.items() if is_weak(row["strength"])}
    listed = {way["device"] for way in found["weak"] if way["via"] is None}
    starts = {
        line["from"]["id"]
        for line in found["lines"]
        if line["from"]["kind"] == "device"
    }
    drawn_weak = {
        line["from"]["id"]
        for line in found["lines"]
        if line["from"]["kind"] == "device" and is_weak(line["strength"])
    }
    wrong = [f"drawn weak, not counted: {device}" for device in drawn_weak - counted]
    wrong += [f"drawn weak, not listed: {device}" for device in drawn_weak - listed]
    drawn_over: dict[str, set[str]] = {}
    for line in found["lines"]:
        if line["from"]["kind"] == "device":
            drawn_over.setdefault(line["from"]["id"], set()).add(line["protocol"])
    elsewhere = {
        way["device"]
        for way in found["weak"]
        if way["kind"] == "tried"
        and way["protocol"] not in drawn_over.get(way["device"], set())
    }
    wrong += [
        f"counted weak, drawn not weak: {device}"
        for device in (counted & starts) - drawn_weak - elsewhere
    ]
    wrong += [
        f"listed weak, drawn not weak: {device}"
        for device in (listed & starts) - drawn_weak - elsewhere
    ]
    per_network: dict[str, int] = {}
    for device in counted:
        way = devices[device]["way"]
        per_network[way] = per_network.get(way, 0) + 1
    for network in found["networks"]:
        if network["weak"] != per_network.get(network["protocol"], 0):
            wrong.append(f"network {network['protocol']} counts {network['weak']}")
    return wrong


@pytest.mark.parametrize(
    "key",
    sorted(
        key
        for key, case in load_cases()["cases"].items()
        if case["scope"]["kind"] == "home"
    ),
)
def test_drawn_weak_is_counted_weak_in_every_recorded_home(key: str) -> None:
    """Test the picture and the weak count say the same, in every recorded home."""
    case = CASES["cases"][key]
    reading = read(CASES["overviews"][case["overview"]], CASES["links"][case["links"]])

    assert _weak_agrees(reading) == []


def test_drawn_weak_is_counted_weak_in_the_big_home() -> None:
    """Test the picture and the weak count say the same, lines to a hub too."""
    reading = read(*big_home())
    found = answer(reading)

    assert _weak_agrees(reading) == []
    assert any(
        is_weak(line["strength"])
        for line in found["lines"]
        if line["known_from"] == "through_hub"
    )


def test_the_big_home_draws_every_device_that_says_how_it_talks() -> None:
    """Test a line for every device of about two hundred, but the top of each.

    What the pull request measured: the size goes up with a line per
    device, and stays well under what a page asks once per change.
    """
    overview, links = big_home()
    found = answer(read(overview, links))

    starts = {line["from"]["id"] for line in found["lines"]}
    without = {device["id"] for device in overview["devices"]} - starts
    # The tops: the coordinator, the stick, the gateway, and three hubs
    # nobody hangs a line on: the Hue Bridge, the box and the lock bridge.
    assert without == {
        "zigbee_coordinator",
        "zwave_stick",
        "gateway",
        "hue_bridge",
        "tahoma",
        "lock_bridge",
    }
    assert len(found["lines"]) == _BIG_HOME_LINES
    size = len(json.dumps(found, separators=(",", ":")))
    assert size < _BIG_HOME_MOST_BYTES
