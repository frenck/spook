"""Tests for Spook's idea catalogue, and the build that makes it.

The catalogue is generated from research, so it is only worth something
while it is what the research says: a test fails when somebody changes the
research or the curation and forgets to build it again. Every idea in it
has to be one Spook can stand behind: valid, in a real category, naming
only what Spook really ships.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
import sys
from typing import TYPE_CHECKING, Any

import homeassistant.components
import pytest
import yaml

from custom_components.spook.ideas.finding import (
    CATALOGUE_PATH,
    CATEGORIES,
    KIND_FOLDERS,
    KINDS,
    MOVED_FILE,
    ROOMS,
    CatalogueFileError,
    CatalogueIdea,
    Narrow,
    how_to_build,
    load_catalogue,
    read_category,
    read_moved,
)

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[2]
REFERENCES = ROOT / "plugins" / "spook" / "skills" / "home-assistant" / "references"
ELEMENTS = ROOT / "frontend" / "dashboard" / "src" / "elements"

# The em dash and the en dash, by their code points.
_DASHES = {chr(0x2014), chr(0x2013)}

_ID = re.compile(r"^[a-z0-9]+(_[a-z0-9]+)*$")

# What an idea does that can let somebody in, or trap or hurt somebody:
# unlocking, disarming, opening a door, garage or gate, or closing one by
# itself. Said as what the automation does, not as what it notices.
_RISKY = re.compile(
    r"\b(unlock|unlocks|unlocking|unlocked for|disarm|disarms|disarming)\b"
    r"|\block opens\b"
    r"|\b(open|opens|opening|close|closes|closing)\s+(the\s+|a\s+|its\s+)?"
    r"([\w-]+\s+){0,2}(door|doors|garage|gate|gates)\b"
    r"|\b(closes|close)\s+(itself|again|automatically|on its own)\b"
    r"|\bauto[- ]?clos",
    re.IGNORECASE,
)

# Ideas the pattern above finds that only notice a door, or are told to
# close one by a person: nothing opens, unlocks or closes by itself.
_ONLY_NOTICES = {
    # Lights react to somebody opening the door.
    "garage_light_with_the_door",
    "garden_lights_when_back_door",
    "office_door_opens_desk_light",
    # A snapshot or a greeting for somebody opening the door.
    "entry_and_exit_photos",
    "spoken_greeting",
    # "No open door for unwanted devices": about Zigbee pairing.
    "close_zigbee_pairing_again",
    # Tells the person when to close the windows, closes nothing.
    "cool_with_outside_air",
    # Lights, a bidet or a camera react to a door somebody opens or closes.
    "bedroom_light_door_unless",
    "bidet_pre_wash_when_bathroom",
    "chicken_counter_coop_camera",
    "garden_lights_three_hours_when",
    # Tells people about a door, opens or closes none.
    "dismiss_once_cleared_every_phone",
    "escalating_alerts_long_night",
    "status_card_whole_house_area",
    "what_is_on_right_now_view",
    # Closes ventilation, not a door.
    "close_garage_vents_during_rush",
    # Safeguards: they keep a door or shutter from moving.
    "locked_controls_against",
    "shutter_never_closes_front_open",
    # Their sketch names a door somebody opens, or lists the open ones.
    "evening_house_check",
    "fridge_temperature_alarm",
    "home_overview_on_a_wall_tablet",
    "leaving_home_view_last_checks",
    "vacuum_after_bedtime",
    # An alarm or a lock that somebody else works: they only follow it.
    "max_security_mode_on_locking",
    "polite_intruder_voice",
}


def _builder() -> ModuleType:
    """Load the build, which lives in a script rather than a package."""
    path = ROOT / "script" / "build_ideas.py"
    spec = importlib.util.spec_from_file_location("build_ideas", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up by the name of their module.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _catalogue_files() -> list[Path]:
    """Return the files of the catalogue, by kind and category."""
    return sorted(CATALOGUE_PATH.glob("*/*.yaml"))


def _read(path: Path) -> list[CatalogueIdea]:
    """Return the ideas of a file of the catalogue, of the kind of its folder."""
    return read_category(path, KIND_FOLDERS[path.parent.name])


def _named(path: Path) -> str:
    """Return a file of the catalogue by its place in it."""
    return path.relative_to(CATALOGUE_PATH).as_posix()


def _shipped() -> set[str]:
    """Return every action, trigger, condition and helper Spook ships.

    With every card, badge and card feature of its dashboard bundle, by tag.
    """
    names: set[str] = set()
    for reference in ("actions.md", "conditions.md", "helpers.md", "triggers.md"):
        text = (REFERENCES / reference).read_text(encoding="utf-8")
        names.update(re.findall(r"^### `([a-z_.]+)`", text, re.MULTILINE))
    for element in ELEMENTS.glob("*.ts"):
        names.update(
            re.findall(
                r'"(spook-[a-z-]+-(?:card|badge|feature))"',
                element.read_text(encoding="utf-8"),
            )
        )
    return names


def test_catalogue_is_up_to_date(tmp_path: Path) -> None:
    """Building again changes nothing, so nobody forgot to run the build."""
    _builder().write(tmp_path)

    built = {
        path.relative_to(tmp_path).as_posix(): path.read_text(encoding="utf-8")
        for path in tmp_path.rglob("*.yaml")
    }
    committed = {
        _named(path): path.read_text(encoding="utf-8")
        for path in CATALOGUE_PATH.rglob("*.yaml")
    }

    assert set(built) == set(committed)
    stale = sorted(name for name in built if built[name] != committed[name])
    assert not stale, (
        f"out of date, run `python script/build_ideas.py`: {', '.join(stale)}"
    )


def test_building_twice_gives_the_same() -> None:
    """Test the build is the same every time, IDs included."""
    builder = _builder()

    assert builder.render(builder.build()) == builder.render(builder.build())


def test_ids_do_not_follow_a_fixed_title() -> None:
    """Test every ID is in the ledger, for research the curation or the research names.

    A title gets better over time; the ID a person or a model saved stays.
    """
    builder = _builder()
    curation = yaml.safe_load(builder.CURATION.read_text(encoding="utf-8"))
    research_ids = {builder.slug(piece.title) for piece in builder.read_research()}
    ledger = builder.read_ids()

    for path in _catalogue_files():
        for idea in _read(path):
            key = ledger[idea.id]
            assert key in curation["merge"] or key in research_ids, idea.id
            assert len(idea.id) <= 32, idea.id  # noqa: PLR2004


def test_a_short_id_keeps_the_words_that_say_something() -> None:
    """Test a long ID loses its small words first, then its last words."""
    short_id = _builder().short_id

    assert short_id("leak_alert") == "leak_alert"
    assert (
        short_id("garden_lights_when_the_back_door_opens_after_dark")
        == "garden_lights_when_back_door"
    )
    assert short_id("a_" * 20 + "x") == "x"
    assert len(short_id("_".join(["word"] * 20))) <= 32  # noqa: PLR2004


def test_an_id_stays_once_given() -> None:
    """Test an idea keeps the ID it had, and a new one never takes an old one.

    Somebody may have said they do not want an idea by its old ID.
    """
    assign_ids = _builder().assign_ids
    long_key = "a_reminder_when_the_washing_machine_is_done_and_nobody_emptied_it"

    first = assign_ids([long_key, "leak_alert"], {})
    assert first == {
        "leak_alert": "leak_alert",
        long_key: "reminder_when_washing_machine",
    }

    # The same research keeps its ID, even when the rule would give another.
    known = {"old_name_kept": long_key, "leak_alert": "leak_alert"}
    assert assign_ids([long_key], known) == {long_key: "old_name_kept"}

    # A new idea never gets an ID that was another's.
    known = {"leak_alert": "something_merged_away"}
    assert assign_ids(["leak_alert"], known) == {"leak_alert": "leak_alert_2"}


def test_an_id_that_is_no_more_has_to_be_moved() -> None:
    """Test the build refuses an ID that vanished without the curation saying where."""
    builder = _builder()
    known = {"leak_alert": "leak_alert", "leak_warning": "leak_warning"}
    ids = {"leak_alert": "leak_alert"}

    with pytest.raises(builder.ResearchError, match="leak_warning"):
        builder.moved_ids(known, ids, {})

    assert builder.moved_ids(known, ids, {"leak_warning": "leak_alert"}) == {
        "leak_warning": "leak_alert"
    }
    # Gone for good: nothing to follow.
    assert builder.moved_ids(known, ids, {"leak_warning": None}) == {}

    with pytest.raises(builder.ResearchError, match="still there"):
        builder.moved_ids(known, ids, {"leak_alert": "leak_warning"})
    with pytest.raises(builder.ResearchError, match="no idea there is"):
        builder.moved_ids(known, ids, {"leak_warning": "flood_alert"})


def test_a_moved_id_finds_the_idea_it_is_part_of_now() -> None:
    """Test an old ID leads to the idea it was merged into, also twice over."""
    catalogue = load_catalogue()

    # The long ID an idea had before IDs were short still finds it.
    assert catalogue.current_id("glucose_or_insulin_pump_readings_with_alerts") == (
        "glucose_insulin_pump_readings"
    )

    catalogue.moved |= {"old_leak": "older_leak", "older_leak": "leak_alert"}

    assert catalogue.find("old_leak") is catalogue.ideas["leak_alert"]
    assert catalogue.current_id("older_leak") == "leak_alert"
    assert catalogue.find("never_was") is None

    # Never in circles.
    catalogue.moved |= {"round": "and_round", "and_round": "round"}
    assert catalogue.find("round") is None


def test_popularity_is_a_rank_from_0_to_100() -> None:
    """Test popularity says how an idea ranks among all, the same score the same."""
    ranked = _builder().ranked_popularity({"a": 1.0, "b": 2.0, "c": 2.0, "d": 9.0})

    assert ranked == {"a": 12.5, "b": 50.0, "c": 50.0, "d": 87.5}

    catalogue = load_catalogue()
    popularity = [idea.popularity for idea in catalogue.ideas.values()]
    assert min(popularity) >= 0
    assert max(popularity) <= 100  # noqa: PLR2004
    # Spread over the scale, not bunched at one end.
    assert 40 <= sorted(popularity)[len(popularity) // 2] <= 60  # noqa: PLR2004


def test_aliases_are_how_others_said_it() -> None:
    """Test the titles of merged research become aliases, the curation's first."""
    builder = _builder()
    pieces = [
        builder.Research("x", 1, {"title": "Leak alert", "aliases": ["Water alarm"]}),
        builder.Research("x", 2, {"title": "Flood warning"}),
    ]

    assert builder.aliases_of("Leak alert", pieces, {"aliases": ["Wet floor"]}) == [
        "Wet floor",
        "Water alarm",
        "Flood warning",
    ]
    assert "Forgot to close the garage" in (
        load_catalogue().ideas["garage_door_left_open"].aliases
    )


def test_every_file_is_a_category_of_a_kind() -> None:
    """Test the catalogue is a folder per kind with a file per category, and nothing else.

    Every category has automations; the other kinds only the categories
    they have ideas in.
    """
    assert {path.parent.name for path in _catalogue_files()} <= set(KIND_FOLDERS)
    assert {path.stem for path in _catalogue_files()} <= set(CATEGORIES)
    assert {
        path.stem for path in _catalogue_files() if path.parent.name == "automations"
    } == set(CATEGORIES)
    assert {path.name for path in CATALOGUE_PATH.glob("*.yaml")} == {MOVED_FILE}
    assert all(
        isinstance(to, str) for to in read_moved(CATALOGUE_PATH / MOVED_FILE).values()
    )

    builder = _builder()
    assert tuple(builder.CATEGORIES) == CATEGORIES
    assert tuple(builder.KINDS) == KINDS
    assert tuple(builder.ROOMS) == ROOMS
    assert {builder.folder_of(kind) for kind in KINDS} == set(KIND_FOLDERS)


@pytest.mark.parametrize("path", _catalogue_files(), ids=_named)
def test_every_idea_passes_the_schema(path: Path) -> None:
    """Test every idea of a category reads, with an ID that is a plain slug."""
    ideas = _read(path)

    assert ideas, f"{_named(path)} has no ideas"
    for idea in ideas:
        assert _ID.match(idea.id), idea.id
        assert idea.category == path.stem
        assert idea.kind == KIND_FOLDERS[path.parent.name]
        assert idea.sources
        for need in idea.needs:
            assert need.what
            assert need.kinds
            for kind in need.kinds:
                assert kind.wanted.domain


def test_ids_are_unique() -> None:
    """Test no two ideas share an ID."""
    seen: dict[str, str] = {}
    for path in _catalogue_files():
        for idea in _read(path):
            assert idea.id not in seen, (
                f"{idea.id} in {_named(path)} and {seen[idea.id]}"
            )
            seen[idea.id] = _named(path)


def test_ideas_spook_once_drafted_are_ideas_of_the_catalogue() -> None:
    """Test the ideas Spook once drafted are ordinary ideas, with their sources."""
    catalogue = load_catalogue()

    for idea_id in (
        "appliance_done",
        "door_left_open",
        "everyone_left",
        "humid_room_fan",
        "leak_alert",
        "lights_off_when_empty",
        "low_battery_digest",
        "sensor_fell_silent",
        "vacuum_maintenance",
        "vacuum_when_away",
        "window_open_heating",
        "calibrate_temperature",
    ):
        idea = catalogue.ideas[idea_id]
        assert idea.sources, idea_id
        assert idea.why_spook, idea_id


def test_every_spook_feature_named_exists() -> None:
    """Test an idea only names actions, triggers, conditions, helpers and cards Spook ships."""
    shipped = _shipped()

    for path in _catalogue_files():
        for idea in _read(path):
            assert set(idea.spook) <= shipped, (idea.id, set(idea.spook) - shipped)
            # Home Assistant's building blocks hold no name of Spook's that
            # is not there: those went to `spook`, or were dropped.
            for block in idea.building_blocks:
                assert "spook" not in block.casefold(), (idea.id, block)


def _home_assistant_names(kind: str) -> set[str]:
    """Return the triggers or conditions named after a thing Home Assistant has.

    Read here on its own, rather than from the build: a test that asks the
    build what is right proves nothing about the build.
    """
    names: set[str] = set()
    for folder in homeassistant.components.__path__:
        for path in Path(folder).glob(f"*/{kind}s.yaml"):
            data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            names.update(f"{path.parent.name}.{key}" for key in data if key[0] != ".")
    return names


def test_every_trigger_and_condition_named_exists() -> None:
    """Test an idea names only triggers and conditions Home Assistant has.

    Like `door.opened trigger` in its building blocks, or in its sketch.
    And none builds on a device trigger, condition or action.
    """
    known = {
        "trigger": _home_assistant_names("trigger"),
        "condition": _home_assistant_names("condition"),
    }
    shipped = _shipped()
    named = re.compile(
        r"((?:[a-z_]+\.[a-z0-9_]+(?:, | and | or ))*[a-z_]+\.[a-z0-9_]+) "
        r"(trigger|condition)s?\b"
    )

    found = 0
    for path in _catalogue_files():
        for idea in _read(path):
            for text in (*idea.building_blocks, idea.how_to_build):
                assert not re.search(r"\bdevice[ _](trigger|condition|action)", text), (
                    idea.id,
                    text,
                )
                for names, kind in named.findall(text):
                    for name in re.findall(r"[a-z_]+\.[a-z0-9_]+", names):
                        found += 1
                        assert name in known[kind] | shipped, (idea.id, name)

    # Hundreds of ideas build with the triggers named after the thing.
    assert found > 400  # noqa: PLR2004


def test_every_idea_says_how_to_build_it() -> None:
    """Test no idea leaves the person on their own: each says how, today."""
    for path in _catalogue_files():
        for idea in _read(path):
            assert idea.how_to_build.strip(), idea.id


@pytest.mark.parametrize(
    ("spelled", "named"),
    [
        ("door opened trigger with for", "door.opened trigger with for"),
        ("motion detected trigger", "motion.detected trigger"),
        ("window open condition", "window.is_open condition"),
        ("calendar event started trigger", "calendar.event_started trigger"),
        ("zone enter trigger", "zone.entered trigger"),
        ("media player playing trigger", "media_player.started_playing trigger"),
        # Nothing is named after these: they stay as they are.
        ("state trigger on an attribute", "state trigger on an attribute"),
        ("tag scanned trigger", "tag scanned trigger"),
        ("light.turn_on", "light.turn_on"),
    ],
)
def test_a_trigger_spelled_out_is_written_as_its_name(spelled: str, named: str) -> None:
    """Test the build writes a trigger or condition the research spells out by name."""
    assert _builder().modern_block(spelled) == named


def test_what_a_build_is_made_of_is_a_building_block() -> None:
    """Test the triggers and conditions a how_to_build uses are found by name.

    The build lists them as building blocks, so an idea built on a battery
    stopped charging trigger does not say only "state trigger".
    """
    named = _builder().named_in_build(
        "A battery stopped charging trigger on the phone, with a sun is set "
        "condition and a state trigger as the fallback. Or door.opened and "
        "door.closed triggers."
    )

    assert named == [
        "door.opened trigger",
        "door.closed trigger",
        "battery.stopped_charging trigger",
        "sun.is_set condition",
    ]


def _checked(builder: ModuleType, **idea: Any) -> None:
    """Check the names of an idea, with what every idea has filled in."""
    builder.check_names(
        "an_idea",
        {"title": "An idea", "building_blocks": [], "spook": [], **idea},
        builder.spook_names(),
    )


def test_the_build_refuses_a_device_trigger() -> None:
    """Test no idea builds on a device trigger, condition or action."""
    builder = _builder()

    with pytest.raises(builder.ResearchError, match="device trigger"):
        _checked(builder, building_blocks=["button device trigger"])
    with pytest.raises(builder.ResearchError, match="device trigger"):
        _checked(builder, how_to_build="Use a device action to turn it on.")


def test_the_build_refuses_a_trigger_there_is_none_of() -> None:
    """Test a trigger or condition named after a thing has to be one there is."""
    builder = _builder()
    _checked(builder, building_blocks=["door.opened and door.closed triggers"])

    with pytest.raises(builder.ResearchError, match=r"door\.slammed"):
        _checked(builder, building_blocks=["door.opened and door.slammed triggers"])
    with pytest.raises(builder.ResearchError, match=r"window\.is_ajar"):
        _checked(builder, how_to_build="With a window.is_ajar condition.")


def test_the_build_refuses_a_feature_of_spook_there_is_none_of() -> None:
    """Test a sketch names only features Spook ships, and lists those it uses."""
    builder = _builder()
    _checked(
        builder,
        how_to_build="Spook's \"Once it settles\" trigger, then Spook's turn on for action.",
        spook=["spook.debounce", "switch.turn_on_for"],
    )

    with pytest.raises(builder.ResearchError, match="does not ship"):
        _checked(builder, how_to_build="Spook's teleport action moves the cat.")
    with pytest.raises(builder.ResearchError, match="does not list it"):
        _checked(builder, how_to_build="Spook's cron trigger at seven.")


def test_the_build_refuses_a_build_about_nothing() -> None:
    """Test builds.yaml only replaces what the research has."""
    builder = _builder()
    piece = builder.Research(
        "research.jsonl",
        1,
        {
            "building_blocks": ["state trigger"],
            "modern_sketch": "A state trigger on the door.",
            "cards": [],
        },
    )

    blocks, _, _ = builder.research_blocks(
        [piece], frozenset(), {"state trigger": "door.opened trigger"}
    )
    assert blocks == ["door.opened trigger"]
    with pytest.raises(builder.ResearchError, match="instead_of"):
        builder.research_blocks(
            [piece], frozenset(), {"numeric state trigger": "power.changed trigger"}
        )

    built = builder.build_of(
        [piece], {"in_sketch": {"A state trigger": "A door opened trigger"}}
    )
    assert built["how_to_build"] == "A door opened trigger on the door."
    with pytest.raises(builder.ResearchError, match="in_sketch"):
        builder.build_of([piece], {"in_sketch": {"a window": "a door"}})


def test_no_dashes_in_what_people_read() -> None:
    """Test the ideas use no em or en dash, like everything Spook says."""
    for path in CATALOGUE_PATH.rglob("*.yaml"):
        assert not set(path.read_text(encoding="utf-8")) & _DASHES, _named(path)

    for path in (ROOT / "script" / "ideas").rglob("*"):
        if path.is_file():
            assert not set(path.read_text(encoding="utf-8")) & _DASHES, path.name


def test_the_catalogue_loads() -> None:
    """Test everything loads as one, with no ID that leads nowhere."""
    catalogue = load_catalogue()

    assert len(catalogue.ideas) > 1000  # noqa: PLR2004
    for idea_id in catalogue.moved:
        assert catalogue.find(idea_id) is not None, idea_id


def test_a_caution_goes_with_ideas_that_open_or_unlock() -> None:
    """Test every idea that unlocks, disarms, opens or closes says what to watch.

    Found by what the idea says it does, and by how it is built: a sketch
    that disarms on a tag is as risky as a title that says so. A new idea
    like it cannot slip in without one.
    """
    catalogue = load_catalogue()

    risky = {
        idea.id
        for idea in catalogue.ideas.values()
        if _RISKY.search(f"{idea.title}. {idea.what} {idea.why} {idea.how_to_build}")
    }
    assert {"car_arrival_triggers_the_house", "garage_door_left_open"} <= risky
    assert risky >= _ONLY_NOTICES, "an exemption the pattern no longer finds"

    without = sorted(
        idea_id
        for idea_id in risky - _ONLY_NOTICES
        if not catalogue.ideas[idea_id].caution
    )
    assert not without, f"needs a caution: {', '.join(without)}"


def test_health_ideas_say_they_are_no_medical_device() -> None:
    """Test ideas about medication or medical readings say what they are not."""
    catalogue = load_catalogue()

    for idea_id in (
        "glucose_insulin_pump_readings",
        "medication_double_dose_guard",
        "medication_reminder",
        "fever_alert",
    ):
        assert "Not a medical device" in (catalogue.ideas[idea_id].caution or "")


def test_unclear_needs_are_unverified() -> None:
    """Test a need Home Assistant cannot tell apart counts only after a check."""
    catalogue = load_catalogue()

    glucose = catalogue.ideas["glucose_insulin_pump_readings"]
    assert [kind.unverified for kind in glucose.needs[0].kinds] == [True]

    # Alternatives are any of them, not all.
    garage = catalogue.ideas["garage_door_left_open"]
    assert len(garage.needs) == 1
    assert {kind.wanted.domain for kind in garage.needs[0].kinds} == {
        "cover",
        "binary_sensor",
    }


def test_the_build_refuses_a_need_that_takes_anything(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a bare sensor that would count any sensor as found stops the build."""
    builder = _builder()
    curation = tmp_path / "curation.yaml"
    curation.write_text(
        builder.CURATION.read_text(encoding="utf-8").replace(
            "fix:\n",
            "fix:\n  plants_need_water:\n    needs: [{what: sensor, domain: sensor}]\n",
            1,
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(builder, "CURATION", curation)

    with pytest.raises(builder.ResearchError, match="counts any sensor as found"):
        builder.build()

    builder.check_needs("on_purpose", [{"what": "any sensor", "domain": "sensor"}])
    builder.check_needs(
        "unverified", [{"what": "sensor", "domain": "sensor", "unverified": True}]
    )


def test_a_need_of_one_particular_thing_is_unverified() -> None:
    """Test a device class that cannot prove what the idea is about is checked.

    A temperature sensor is no proof of a body temperature, nor a power
    sensor of the washing machine: the person has to say it is that one.
    """
    catalogue = load_catalogue()

    for idea_id, what in (
        ("fever_alert", "sensor (temperature), body temperature"),
        ("camping_fridge_monitor", "sensor (temperature), in the camping fridge"),
        ("water_when_the_soil_is_dry", "sensor (moisture), soil moisture"),
        ("ventilate_on_high_co2", "sensor (carbon_dioxide), in a bedroom or office"),
        # A role the domain cannot prove: any opening sensor, lock or valve
        # would otherwise count as the one the idea is about.
        ("medication_double_dose_guard", "binary_sensor (opening), on the pill box"),
        ("car_left_unlocked", "lock, of the car"),
        ("car_left_unlocked", "device_tracker, the car"),
        ("shut_off_water_on_leak", "valve, the main water shutoff"),
        ("standing_desk_presets", "number, the desk height"),
        ("standing_desk_presets", "cover, the desk"),
        ("desktop_notifications_pc_control", "button, locking or sleeping the PC"),
        ("leave_now", "sensor (timestamp), the next departure"),
        ("traffic_warning", "sensor (duration), the travel time"),
    ):
        need = next(
            need for need in catalogue.ideas[idea_id].needs if need.what == what
        )
        assert all(kind.unverified for kind in need.kinds), idea_id


def test_the_build_refuses_a_narrowed_need_that_fits_fully(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a need that says what it is about cannot be counted as found unasked."""
    builder = _builder()
    curation = tmp_path / "curation.yaml"
    curation.write_text(
        builder.CURATION.read_text(encoding="utf-8").replace(
            "fix:\n",
            "fix:\n  plants_need_water:\n    needs:\n"
            "      - what: sensor (moisture), soil moisture\n"
            "        domain: sensor\n"
            "        device_class: [moisture]\n",
            1,
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(builder, "CURATION", curation)

    with pytest.raises(builder.ResearchError, match="device class cannot prove"):
        builder.build()

    # A colon lists the kinds a need takes, and narrows nothing.
    builder.check_needs(
        "kinds",
        [{"what": "garage door: a cover or a sensor", "domain": "cover"}],
    )
    builder.check_needs(
        "unverified",
        [
            {
                "what": "sensor (temperature), body temperature",
                "domain": "sensor",
                "device_class": ["temperature"],
                "unverified": True,
            }
        ],
    )


def test_the_build_refuses_a_role_its_domain_cannot_prove() -> None:
    """Test a number, valve or departure time counted as found unasked stops the build.

    Each is always one in a particular role: the irrigation valve is no main
    shutoff to close on a leak.
    """
    builder = _builder()

    for need in (
        {"what": "valve", "domain": "valve"},
        {"what": "number", "domain": "number"},
        {
            "what": "sensor (timestamp)",
            "domain": "sensor",
            "device_class": ["timestamp"],
        },
    ):
        with pytest.raises(builder.ResearchError, match="particular role"):
            builder.check_needs("role", [need])

    builder.check_needs(
        "narrowed",
        [
            {
                "what": "valve, the main water shutoff",
                "domain": "valve",
                "unverified": True,
            }
        ],
    )
    builder.check_needs("on_purpose", [{"what": "any number", "domain": "number"}])


def test_spook_triggers_say_what_the_idea_means() -> None:
    """Test a Spook name that means something else is not offered for an idea.

    Spook's stale trigger is about a device that stopped reporting: a motion
    sensor that keeps reporting "off" is no sign of life, so it is no check
    for nobody moving.
    """
    catalogue = load_catalogue()

    assert "spook.stale" not in catalogue.ideas["no_activity_check_in"].spook
    assert "spook.stale" in catalogue.ideas["tracker_that_stopped_reporting"].spook
    assert "spook_time_in_state" not in catalogue.ideas["filter_change_reminder"].spook


def test_the_build_refuses_a_homepage_as_a_source(tmp_path: Path) -> None:
    """Test a source that is only a homepage stops the build: it shows nothing."""
    builder = _builder()
    research = tmp_path / "research.jsonl"
    line = builder.RESEARCH.joinpath("blogs.jsonl").read_text(encoding="utf-8")
    line = line.splitlines()[0].replace(
        '"sources": [', '"sources": [{"url": "https://example.com/", "kind": "blog"}, '
    )
    research.write_text(line + "\n", encoding="utf-8")

    with pytest.raises(builder.ResearchError, match="homepage"):
        builder.read_research(tmp_path)


def test_the_build_refuses_a_curation_about_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a title in the curation that no research has stops the build.

    A typo would otherwise quietly leave two ideas apart.
    """
    builder = _builder()
    curation = tmp_path / "curation.yaml"
    curation.write_text("merge:\n  nothing:\n    - No such idea\n", encoding="utf-8")
    monkeypatch.setattr(builder, "CURATION", curation)

    with pytest.raises(builder.ResearchError, match="no such idea"):
        builder.build()


def test_building_blocks_split_into_spook_and_home_assistant() -> None:
    """Test Spook's names are kept apart, and one Spook does not ship is dropped."""
    builder = _builder()
    names = frozenset({"spook.cooldown", "light.turn_on_for", "spook_time_in_state"})

    home_assistant, spook, dropped = builder.split_building_blocks(
        [
            "state trigger with for",
            "spook.cooldown condition",
            "light.turn_on_for (Spook)",
            "Spook time in state helper",
            "spook.teleport trigger",
        ],
        names,
    )

    assert home_assistant == ["state trigger with for"]
    assert spook == ["spook.cooldown", "light.turn_on_for", "spook_time_in_state"]
    assert dropped == ["spook.teleport trigger"]


def test_spook_cards_are_known_by_what_people_call_them() -> None:
    """Test a card of Spook's dashboard bundle counts, by its name or its tag.

    "Batteries" alone is no card of Spook's: only one said to be Spook's is.
    """
    builder = _builder()
    elements = {
        "spook-batteries-card": "batteries",
        "spook-batteries-badge": "batteries",
    }

    home_assistant, spook, dropped = builder.split_building_blocks(
        [
            "Spook batteries card",
            "custom:spook-batteries-badge (Spook)",
            "batteries card from HACS",
            "Spook teleport card",
        ],
        frozenset(elements),
        elements,
    )

    assert home_assistant == ["batteries card from HACS"]
    assert spook == ["spook-batteries-card", "spook-batteries-badge"]
    assert dropped == ["Spook teleport card"]


def test_no_idea_tells_a_person_to_use_a_blueprint() -> None:
    """Test a blueprint is only ever a source, never what an idea says to do."""
    builder = _builder()
    idea = {"title": "Lights", "what": "Import the motion blueprint.", "keywords": []}

    with pytest.raises(builder.ResearchError, match="blueprint"):
        # pylint: disable-next=protected-access
        builder._refuse_blueprints("lights", idea)  # noqa: SLF001

    catalogue = load_catalogue()
    for found in catalogue.ideas.values():
        said = f"{found.title} {found.what} {found.why} {found.how_to_build or ''}"
        assert "blueprint" not in said.casefold(), found.id


def test_research_of_the_first_round_is_an_automation() -> None:
    """Test a line without the newer fields reads as it always did."""
    builder = _builder()
    line = builder.RESEARCH.joinpath("blogs.jsonl").read_text(encoding="utf-8")
    data = builder.read_line(json.loads(line.splitlines()[0]), "blogs.jsonl:1")

    assert data["kind"] == "automation"
    assert data["rooms"] == []
    assert data["cards"] == []
    assert "custom" not in data
    assert "modern_sketch" not in data


def test_a_dashboard_about_no_one_topic_goes_in_other() -> None:
    """Test the category dashboards is a dashboard of the whole house, in other."""
    catalogue = load_catalogue()

    tablet = catalogue.ideas["home_overview_on_a_wall_tablet"]
    assert tablet.kind == "dashboard"
    assert tablet.category == "other"
    assert tablet.rooms == ("hallway",)
    assert tablet.how_to_build
    assert "tile card" in tablet.cards
    assert tablet.custom == ()

    # Only a dashboard has no topic.
    builder = _builder()
    with pytest.raises(builder.ResearchError, match="only a dashboard"):
        builder.read_line({"category": "dashboards", "sources": []}, "here")


def test_a_build_with_home_assistant_alone_wins() -> None:
    """Test one idea is told with one build, and the one without HACS first.

    The research saw the temperatures of every room drawn with a custom
    card and with the history graph of Home Assistant itself.
    """
    catalogue = load_catalogue()

    history = catalogue.ideas["temperature_history_every_room"]
    assert history.custom == ()
    assert history.cards == ("history graph card",)
    assert "history graph" in (history.how_to_build or "")
    assert len(history.sources) == 2  # noqa: PLR2004


def test_an_idea_that_needs_hacs_says_so() -> None:
    """Test a dashboard with a custom card says what it needs, and that it is no stock."""
    catalogue = load_catalogue()

    popups = how_to_build(catalogue.ideas["room_pop_ups_phone_dashboard"])
    assert popups["stock"] is False
    assert popups["from_hacs"] == ["Clooos/Bubble-Card"]
    assert "ask the person before installing" in popups["hacs_note"]

    stock = how_to_build(catalogue.ideas["home_overview_on_a_wall_tablet"])
    assert stock["stock"] is True
    assert "from_hacs" not in stock
    assert "hacs_cards" not in stock
    assert "hacs_note" not in stock

    # Nothing said about HACS, nothing claimed: an idea of the first round.
    first_round = how_to_build(catalogue.ideas["air_freshener_with_use"])
    assert set(first_round) == {"how_to_build"}


def test_a_stock_idea_says_the_hacs_cards_it_names() -> None:
    """Test a stock way that names a custom card as the other way says so.

    The research gives a way with Home Assistant's own cards, and names
    ApexCharts next to it. Without the note, an agent reads stock for every
    card listed, and writes one that is not there.
    """
    rain = how_to_build(load_catalogue().ideas["rain_in_the_next_two_hours_graph"])

    assert rain["stock"] is True
    assert rain["hacs_cards"] == ["neerslag-card", "apexcharts-card"]
    assert rain["hacs_note"].startswith(
        "neerslag-card, apexcharts-card are from HACS, not Home Assistant's own."
    )
    assert "from_hacs" not in rain


@pytest.mark.parametrize(
    ("cards", "expected"),
    [
        (["tile", "entity-filter", "history graph card"], []),
        (["tile (bar-gauge)", "sections view", "visibility condition (user)"], []),
        (["auto-entities", "tile", "card-mod"], ["auto-entities", "card-mod"]),
        (
            ["mushroom-template-card", "custom:state-switch"],
            ["mushroom-template-card", "custom:state-switch"],
        ),
        # No -card in its name, and from HACS all the same.
        (["solar-panel-visualizer", "grid"], ["solar-panel-visualizer"]),
        # Spook's own, and apps of their own: neither.
        (["Spook batteries card", "TileBoard", "ESPHome display"], []),
    ],
)
def test_hacs_cards(cards: list[str], expected: list[str]) -> None:
    """Test the build tells custom cards from Home Assistant's own."""
    assert _builder().hacs_cards_of(cards) == expected


def test_a_card_nobody_knows_is_from_hacs() -> None:
    """Test a card the build does not know as Home Assistant's own is custom.

    A suffix or a short list misses one, and then an agent takes a HACS card
    for Home Assistant's own. Every card of the catalogue is one or the other.
    """
    solar = load_catalogue().ideas["solar_panel_array_view_per_panel"]

    assert solar.hacs_cards == ("solar-panel-visualizer",)
    assert how_to_build(solar)["hacs_cards"] == ["solar-panel-visualizer"]


def test_the_build_refuses_what_it_does_not_know() -> None:
    """Test a kind, room or repository the build does not know stops it."""
    builder = _builder()
    line = {"category": "lighting", "sources": []}

    with pytest.raises(builder.ResearchError, match="no kind"):
        builder.read_line(line | {"kind": "widget"}, "here")
    with pytest.raises(builder.ResearchError, match="no room ballroom"):
        builder.read_line(line | {"rooms": ["ballroom"]}, "here")
    with pytest.raises(builder.ResearchError, match="no repository"):
        builder.read_line(line | {"custom": ["mushroom"]}, "here")

    # A link to the repository, or a room as people write it, is fine.
    read = builder.read_line(
        line
        | {
            "custom": ["https://github.com/piitaya/lovelace-mushroom/"],
            "rooms": ["Living room"],
        },
        "here",
    )
    assert read["custom"] == ["piitaya/lovelace-mushroom"]
    assert read["rooms"] == ["living_room"]


def test_the_build_refuses_research_that_disagrees_on_the_kind() -> None:
    """Test an automation and a dashboard of one title are not quietly one idea."""
    builder = _builder()
    pieces = [
        builder.Research("a.jsonl", 1, {"title": "Doors", "kind": "automation"}),
        builder.Research("b.jsonl", 1, {"title": "Doors", "kind": "dashboard"}),
    ]

    with pytest.raises(builder.ResearchError, match="automation and dashboard"):
        builder.kind_of("Doors", pieces, {})
    assert builder.kind_of("Doors", pieces, {"kind": "dashboard"}) == "dashboard"


def test_ideas_narrow_by_kind_and_room() -> None:
    """Test a search for the tablet on the wall finds the dashboard, and narrows."""
    catalogue = load_catalogue()

    # The search finds; the tool sorts what it found. Ideas other research
    # was merged into are found by those titles too, so it is a top ten.
    found = sorted(catalogue.search(["tablet on the wall"]), key=lambda hit: -hit[1])
    assert {
        "home_overview_on_a_wall_tablet",
        "wall_tablet_without_sidebar",
    } <= {idea.id for idea, _ in found[:10]}

    dashboards = catalogue.search(["temperature"], Narrow(kind="dashboard"))
    assert dashboards
    assert {idea.kind for idea, _ in dashboards} == {"dashboard"}

    hallway = catalogue.search(["tablet"], Narrow(room="hallway"))
    assert {
        "home_overview_on_a_wall_tablet",
        "wall_tablet_without_sidebar",
    } <= {idea.id for idea, _ in hallway}
    assert all("hallway" in idea.rooms for idea, _ in hallway)


def test_a_folder_of_no_kind_is_refused(tmp_path: Path) -> None:
    """Test the catalogue holds no folder of a kind Spook does not know."""
    (tmp_path / "widgets").mkdir()

    with pytest.raises(CatalogueFileError, match="no kind"):
        load_catalogue(tmp_path)


def test_a_sketch_with_a_stock_way_needs_nothing_from_hacs() -> None:
    """Test an idea whose sketch gives the stock way is not said to need HACS.

    The research lists the repository of the other way it tells. Taken for a
    need, the answer says nobody showed it with Home Assistant alone, right
    above a sketch that starts with how.
    """
    way = _builder().with_hacs_said(
        {
            "how_to_build": "Stock: a logbook card. Home Feed card adds more.",
            "cards": ["logbook", "home-feed-card"],
            "custom": ["gadgetchnnel/lovelace-home-feed-card"],
        }
    )

    assert way["custom"] == []
    assert way["hacs_cards"] == ["home-feed-card"]

    # No stock way in the sketch: the repository is what it needs.
    needs = _builder().with_hacs_said(
        {
            "how_to_build": "Home Feed card combines notifications.",
            "cards": ["home-feed-card"],
            "custom": ["gadgetchnnel/lovelace-home-feed-card"],
        }
    )
    assert needs["custom"] == ["gadgetchnnel/lovelace-home-feed-card"]

    feed = how_to_build(load_catalogue().ideas["home_feed_events_notifications"])
    assert feed["stock"] is True
    assert feed["hacs_cards"] == ["home-feed-card"]
