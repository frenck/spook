"""Tests for Spook's idea catalogue, and the build that makes it.

The catalogue is generated from research, so it is only worth something
while it is what the research says: a test fails when somebody changes the
research or the curation and forgets to build it again. Every idea in it
has to be one Spook can stand behind: valid, in a real category, naming
only what Spook really ships.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
import re
import sys
from typing import TYPE_CHECKING

import pytest
import yaml

from custom_components.spook.ideas.house_ideas import load_ideas
from custom_components.spook.ideas.finding import (
    CATALOGUE_PATH,
    CATEGORIES,
    DRAFTED_FILE,
    load_catalogue,
    read_category,
    read_drafted,
)

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[2]
REFERENCES = ROOT / "plugins" / "spook" / "skills" / "spook" / "references"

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
    "backyard_mood_lights_switch_to_work_light",
    "garage_light_with_the_door",
    "garden_lights_when_the_back_door_opens_after_dark",
    "office_door_opens_desk_light_flashes",
    # A snapshot or a greeting for somebody opening the door.
    "entry_and_exit_photos",
    "spoken_greeting",
    # "No open door for unwanted devices": about Zigbee pairing.
    "close_zigbee_pairing_again",
    # Tells the person when to close the windows, closes nothing.
    "cool_with_outside_air",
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
    """Return the files of the catalogue, by category."""
    return sorted(
        path for path in CATALOGUE_PATH.glob("*.yaml") if path.name != DRAFTED_FILE
    )


def _shipped() -> set[str]:
    """Return every action, trigger, condition and helper Spook ships."""
    names: set[str] = set()
    for reference in ("actions.md", "conditions.md", "helpers.md", "triggers.md"):
        text = (REFERENCES / reference).read_text(encoding="utf-8")
        names.update(re.findall(r"^### `([a-z_.]+)`", text, re.MULTILINE))
    return names


def test_catalogue_is_up_to_date(tmp_path: Path) -> None:
    """Building again changes nothing, so nobody forgot to run the build."""
    _builder().write(tmp_path)

    built = {path.name: path.read_text(encoding="utf-8") for path in tmp_path.iterdir()}
    committed = {
        path.name: path.read_text(encoding="utf-8")
        for path in CATALOGUE_PATH.glob("*.yaml")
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
    """Test an ID is set by the curation or the research, not by a fixed title.

    A title gets better over time; the ID a person or a model saved stays.
    """
    builder = _builder()
    curation = yaml.safe_load(builder.CURATION.read_text(encoding="utf-8"))
    research_ids = {builder.slug(piece.title) for piece in builder.read_research()}

    for path in _catalogue_files():
        for idea in read_category(path):
            assert idea.id in curation["merge"] or idea.id in research_ids, idea.id


def test_every_file_is_a_category() -> None:
    """Test there is one file per category, and nothing else."""
    assert {path.stem for path in _catalogue_files()} == set(CATEGORIES)
    assert tuple(_builder().CATEGORIES) == CATEGORIES


@pytest.mark.parametrize("path", _catalogue_files(), ids=lambda path: path.stem)
def test_every_idea_passes_the_schema(path: Path) -> None:
    """Test every idea of a category reads, with an ID that is a plain slug."""
    ideas = read_category(path)

    assert ideas, f"{path.name} has no ideas"
    for idea in ideas:
        assert _ID.match(idea.id), idea.id
        assert idea.category == path.stem
        assert idea.sources
        for need in idea.needs:
            assert need.what
            assert need.kinds
            for kind in need.kinds:
                assert kind.wanted.domain


def test_ids_are_unique() -> None:
    """Test no two ideas share an ID, drafted ideas included."""
    seen: dict[str, str] = {}
    for path in _catalogue_files():
        for idea in read_category(path):
            assert idea.id not in seen, f"{idea.id} in {path.name} and {seen[idea.id]}"
            seen[idea.id] = path.name

    drafted = {idea.id for idea in load_ideas()}
    assert not drafted & set(seen)


def test_drafted_ideas_carry_their_sources() -> None:
    """Test the research on a drafted idea goes to that idea, not a second entry."""
    drafted = {idea.id for idea in load_ideas()}
    seen = read_drafted(CATALOGUE_PATH / DRAFTED_FILE)

    assert set(seen) <= drafted
    assert len(seen) >= 10  # noqa: PLR2004
    for idea_id, found in seen.items():
        assert found["sources"], idea_id


def test_every_spook_feature_named_exists() -> None:
    """Test an idea only names actions, triggers, conditions and helpers Spook ships."""
    shipped = _shipped()

    for path in _catalogue_files():
        for idea in read_category(path):
            assert set(idea.spook) <= shipped, (idea.id, set(idea.spook) - shipped)
            # Home Assistant's building blocks hold no name of Spook's that
            # is not there: those went to `spook`, or were dropped.
            for block in idea.building_blocks:
                assert "spook" not in block.casefold(), (idea.id, block)


def test_no_dashes_in_what_people_read() -> None:
    """Test the ideas use no em or en dash, like everything Spook says."""
    for path in CATALOGUE_PATH.glob("*.yaml"):
        assert not set(path.read_text(encoding="utf-8")) & _DASHES, path.name

    for path in (ROOT / "script" / "ideas").rglob("*"):
        if path.is_file():
            assert not set(path.read_text(encoding="utf-8")) & _DASHES, path.name


def test_the_catalogue_loads_with_the_drafted_ideas() -> None:
    """Test everything loads as one, each drafted idea once, marked as drafted."""
    drafted = load_ideas()
    catalogue = load_catalogue(drafted)

    assert len(catalogue.ideas) > 300  # noqa: PLR2004
    for idea in drafted:
        assert catalogue.ideas[idea.id].drafted
    assert sum(idea.drafted for idea in catalogue.ideas.values()) == len(drafted)


def test_a_caution_goes_with_ideas_that_open_or_unlock() -> None:
    """Test every idea that unlocks, disarms, opens or closes says what to watch.

    Found by what the idea says it does, so a new idea like it cannot slip
    in without one.
    """
    catalogue = load_catalogue(load_ideas())

    risky = {
        idea.id
        for idea in catalogue.ideas.values()
        if _RISKY.search(f"{idea.title}. {idea.what} {idea.why}")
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
    catalogue = load_catalogue(load_ideas())

    for idea_id in (
        "glucose_or_insulin_pump_readings_with_alerts",
        "medication_double_dose_guard",
        "medication_reminder",
        "fever_alert",
    ):
        assert "Not a medical device" in (catalogue.ideas[idea_id].caution or "")


def test_unclear_needs_are_unverified() -> None:
    """Test a need Home Assistant cannot tell apart counts only after a check."""
    catalogue = load_catalogue(load_ideas())

    glucose = catalogue.ideas["glucose_or_insulin_pump_readings_with_alerts"]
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
    catalogue = load_catalogue(load_ideas())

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
        ("desktop_notifications_and_pc_control", "button, locking or sleeping the PC"),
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
    catalogue = load_catalogue(load_ideas())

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
