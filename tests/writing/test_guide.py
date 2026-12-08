"""Tests for the guide: the topics an assistant reads before it writes.

A guide is only worth reading when it is right. So these hold it to the
things that can be checked without a person: every topic loads, every rule
of the linter is told in its own words, every link is one to the
documentation, every tool it names exists, and every example is one Home
Assistant itself reads, and Spook's own linter has nothing to say about.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from annotatedyaml.loader import parse_yaml
from pytest_homeassistant.common import async_mock_service

import homeassistant
from homeassistant.components.automation import config as automation_config
from homeassistant.components.script import config as script_config
from homeassistant.components.template import config as template_config
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.base.configuration_cache import read_once
from custom_components.spook.const import DOMAIN
from custom_components.spook.writing.guide import (
    EXAMPLE_KINDS,
    GUIDES_PATH,
    OUTDATED_TOPIC,
    START_FILE,
    TOPICS,
    Example,
    GuideFileError,
    best_practices_for,
    load_guide,
    read_topic,
    rule_line,
)
from custom_components.spook.writing.lint_rules import (
    RULES,
    RULES_BY_ID,
    Family,
    Rule,
    lint,
)
import pytest
import voluptuous as vol

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# A link to the documentation, down to the heading: one of Home Assistant's
# own sites, a path, and an anchor the way the website makes them.
_DOCS_LINK = re.compile(
    r"^https://(www|developers|companion)\.home-assistant\.io"
    r"/[a-z0-9_./-]*(#[a-z0-9_-]+)?$"
)

# A tool, as a sentence names it: its integration, two underscores, its name.
_TOOL_NAME = re.compile(r"\b[a-z][a-z0-9_]*__[A-Za-z0-9_]+\b")

# A tool's name, as Home Assistant's source gives it one.
_TOOL_NAME_IN_SOURCE = re.compile(r'name\s*=\s*"([a-z][a-z0-9_]*__[A-Za-z0-9_]+)"')

# What stays a dash in prose, and gives away who wrote it.
_DASHES = re.compile("[\u2013\u2014]")

# What Home Assistant needs to be running to validate an automation and a
# script. The integration a trigger or a condition is from is looked up when
# it is named, so the examples need nothing else set up.
_EXAMPLE_INTEGRATIONS = ("homeassistant", "automation", "script")

_OUTDATED = {Family.REMOVED, Family.DEPRECATED, Family.RENAMED}

GUIDE = load_guide()

EXAMPLES = [example for topic in GUIDE.topics.values() for example in topic.examples]


def _texts(value: Any) -> list[str]:
    """Return every text in a part of the guide, examples left out."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [
            text
            for key, item in value.items()
            if key != "example"
            for text in _texts(item)
        ]
    if isinstance(value, list | tuple):
        return [text for item in value for text in _texts(item)]
    return []


def _everything_said() -> list[str]:
    """Return every sentence the guide hands out."""
    said = _texts(GUIDE.start)
    for topic in GUIDE.topics.values():
        said += [topic.title, topic.summary, *_texts(list(topic.lines))]
    return said


def test_every_topic_loads() -> None:
    """Test each topic is a file that loads, in the order the guide has them."""
    assert tuple(GUIDE.topics) == TOPICS

    for topic_id, topic in GUIDE.topics.items():
        assert topic.id == topic_id
        assert topic.title
        assert topic.summary
        assert topic.lines


def test_the_overview_starts_with_the_first_decision() -> None:
    """Test asked for no topic, the guide opens with idempotent or event."""
    overview = GUIDE.overview()

    assert "idempotent" in overview["start"]["first"].lower()
    assert "event" in overview["start"]["first"].lower()
    assert [row["topic"] for row in overview["topics"]] == list(TOPICS)
    assert all(row["covers"] for row in overview["topics"])


def test_idempotent_is_the_word() -> None:
    """Test the principle is called what its owner calls it, and explained."""
    topic = GUIDE.topics["idempotent"]

    assert topic.title == "Idempotent automations"
    assert any("any number of times" in line["why"] for line in topic.lines)


@pytest.mark.parametrize("rule", RULES, ids=lambda rule: rule.id)
def test_every_rule_is_told_once_in_its_topic_in_its_own_words(rule: Rule) -> None:
    """Test a rule of the linter is a line of the guide, never retyped."""
    told = [
        line for line in GUIDE.topics[rule.topic].lines if line.get("rule") == rule.id
    ]

    # The topic of what is outdated tells its own rules once more, in its
    # list of everything that changed.
    expected = 2 if rule.topic == OUTDATED_TOPIC and rule.family in _OUTDATED else 1
    assert told == [rule_line(rule)] * expected

    assert told[0]["write"] == rule.instead
    assert told[0]["not"] == rule.avoid
    assert told[0]["why"] == rule.says
    assert told[0]["docs"] == rule.docs


@pytest.mark.parametrize("rule", RULES, ids=lambda rule: rule.id)
def test_every_rule_is_of_a_topic_the_guide_has(rule: Rule) -> None:
    """Test a rule cannot be of a topic no tool could send an assistant to."""
    assert rule.topic in TOPICS


def test_what_was_found_says_which_topic_to_read() -> None:
    """Test the way to a topic comes from the rule, in the order of the guide."""
    mireds = RULES_BY_ID["light_mireds"]
    platform = RULES_BY_ID["trigger_platform"]

    assert best_practices_for([]) is None
    assert best_practices_for([mireds]) == (
        "Read spook__best_practices for how to write this today: "
        f"topic {mireds.topic} for light_mireds."
    )

    # Found twice is named once, and triggers come before lights in the guide.
    assert TOPICS.index(platform.topic) < TOPICS.index(mireds.topic)
    assert best_practices_for([mireds, platform, mireds]) == (
        "Read spook__best_practices for how to write this today: "
        f"topic {platform.topic} for trigger_platform; "
        f"topic {mireds.topic} for light_mireds."
    )

    # Two rules of one topic share it.
    dashboards = [rule for rule in RULES if rule.topic == "dashboards"][:2]
    assert best_practices_for(dashboards) == (
        "Read spook__best_practices for how to write this today: "
        f"topic dashboards for {dashboards[0].id}, {dashboards[1].id}."
    )


@pytest.mark.parametrize("rule", RULES, ids=lambda rule: rule.id)
def test_every_rule_sends_an_assistant_to_its_own_topic(rule: Rule) -> None:
    """Test no rule is left without a topic to read, or sent to another one."""
    assert best_practices_for([rule]) == (
        "Read spook__best_practices for how to write this today: "
        f"topic {rule.topic} for {rule.id}."
    )
    assert any(line.get("rule") == rule.id for line in GUIDE.topics[rule.topic].lines)


def test_what_is_outdated_is_listed_together() -> None:
    """Test the outdated topic has every removed, deprecated and renamed rule."""
    listed = {
        line["rule"] for line in GUIDE.topics[OUTDATED_TOPIC].lines if "rule" in line
    }

    assert listed == {rule.id for rule in RULES if rule.family in _OUTDATED}


def test_advice_is_not_listed_as_outdated() -> None:
    """Test advice stays with its topic: nothing about it is outdated."""
    advice = {rule.id for rule in RULES if rule.family is Family.ADVICE}
    assert advice

    listed = {line.get("rule") for line in GUIDE.topics[OUTDATED_TOPIC].lines}
    assert not advice & listed


def test_every_line_says_what_to_write_and_why() -> None:
    """Test no line is half a line."""
    for topic in GUIDE.topics.values():
        for line in topic.lines:
            assert line["write"], topic.id
            assert line["why"], topic.id
            assert "kind" not in line


def test_every_link_is_one_to_the_documentation() -> None:
    """Test each link names a page of Home Assistant, with a well formed anchor."""
    links = [rule.docs for rule in RULES]

    for topic in GUIDE.topics.values():
        links += topic.docs
        links += [line["docs"] for line in topic.lines if "docs" in line]

    assert links
    for link in links:
        assert _DOCS_LINK.match(link), link


def test_every_line_of_advice_names_its_page() -> None:
    """Test advice says where it comes from, like a rule does."""
    for topic in GUIDE.topics.values():
        for line in topic.lines:
            assert "docs" in line, f"{topic.id}: {line['write'][:60]}"


def test_see_also_points_at_other_topics() -> None:
    """Test a topic sends a reader on to topics that exist, not to itself."""
    for topic in GUIDE.topics.values():
        assert topic.id not in topic.see_also
        assert set(topic.see_also) <= set(TOPICS)


def _home_assistant_tools() -> set[str]:
    """Return the names of the tools Home Assistant itself has.

    Read from its source, the way it names them, rather than from tools set
    up here: that would take every integration with one, set up and loaded.
    """
    source = Path(homeassistant.__file__).parent
    files = [*source.glob("components/*/llm.py"), source / "helpers" / "llm.py"]
    return {
        name
        for path in files
        for name in _TOOL_NAME_IN_SOURCE.findall(path.read_text(encoding="utf-8"))
    }


async def test_every_tool_the_guide_names_exists(hass: HomeAssistant) -> None:
    """Test a tool a topic lists, or a sentence names, is one there is.

    Spook's own, registered the way setting Spook up registers them, or one
    of Home Assistant's. A renamed or removed tool otherwise lives on in the
    guide, and an assistant asks for a tool nobody has.

    Only names: the guide names no parameter in a way that ties it to a tool.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    await llm_tools.async_setup_spook_tools(hass)
    spook_tools = {tool.name for tool in hass.data[llm_tools.DATA_TOOLS]}
    home_assistant_tools = _home_assistant_tools()
    assert "config__configure_flow" in home_assistant_tools

    named = {f"{topic.id}: tools": set(topic.tools) for topic in GUIDE.topics.values()}
    for said in _everything_said():
        named.setdefault(said[:60], set()).update(_TOOL_NAME.findall(said))

    for where, names in named.items():
        for name in names:
            if name.startswith(f"{DOMAIN}__"):
                assert name in spook_tools, f"{where}: {name}"
            else:
                assert name in home_assistant_tools, f"{where}: {name}"


def test_the_guide_is_written_the_way_spook_writes() -> None:
    """Test the house rules hold for every sentence handed out."""
    for said in _everything_said():
        assert not _DASHES.search(said), said
        assert "e.g." not in said, said
        assert "i.e." not in said, said
        assert not re.search(r"\b(HA|HASS)\b", said), said


def test_a_topic_that_is_no_file_is_refused(tmp_path: Path) -> None:
    """Test the topics and the files have to match, both ways."""
    for file in GUIDES_PATH.glob("*.yaml"):
        (tmp_path / file.name).write_text(file.read_text(encoding="utf-8"))

    (tmp_path / "ghosts.yaml").write_text("title: Ghosts\n")
    with pytest.raises(GuideFileError, match="ghosts"):
        load_guide(tmp_path)

    (tmp_path / "ghosts.yaml").unlink()
    (tmp_path / "lights.yaml").unlink()
    with pytest.raises(GuideFileError, match="lights"):
        load_guide(tmp_path)


def test_a_rule_is_only_placed_in_its_own_topic(tmp_path: Path) -> None:
    """Test a file cannot tell a rule of another topic, or one that is not there."""
    wrong_topic = tmp_path / "scenes.yaml"
    wrong_topic.write_text(
        "title: Scenes\nsummary: Scenes.\nlines:\n  - rule: light_mireds\n"
    )
    with pytest.raises(GuideFileError, match="light_mireds"):
        read_topic(wrong_topic)

    unknown = tmp_path / "lights.yaml"
    unknown.write_text("title: Lights\nsummary: Lights.\nlines:\n  - rule: ghost\n")
    with pytest.raises(GuideFileError):
        read_topic(unknown)


def test_a_rule_a_file_places_sits_where_the_file_says(tmp_path: Path) -> None:
    """Test a placed rule keeps its place, and is not told a second time."""
    placed = tmp_path / "lights.yaml"
    placed.write_text(
        "title: Lights\n"
        "summary: Lights.\n"
        "lines:\n"
        "  - rule: light_mireds\n"
        "  - write: Something.\n"
        "    why: Because.\n"
    )
    lines = read_topic(placed).lines

    assert [line.get("rule") for line in lines] == ["light_mireds", None]


def test_an_example_says_what_it_is(tmp_path: Path) -> None:
    """Test an example without its kind is refused: no test could hold it."""
    half = tmp_path / "lights.yaml"
    half.write_text(
        "title: Lights\n"
        "summary: Lights.\n"
        "lines:\n"
        "  - write: Something.\n"
        "    why: Because.\n"
        "    example: |\n"
        "      type: tile\n"
    )
    with pytest.raises(GuideFileError):
        read_topic(half)


def test_the_start_card_is_a_file_of_its_own() -> None:
    """Test where to start is not a topic, and says all it has to."""
    assert Path(START_FILE).stem not in TOPICS
    assert set(GUIDE.start) == {
        "first",
        "how_automations_behave",
        "reach_for",
        "always",
        "ask_first",
        "never",
        "order_of_work",
    }


def test_there_are_examples_of_every_kind() -> None:
    """Test no kind of example is on the list without being used."""
    assert {example.kind for example in EXAMPLES} == set(EXAMPLE_KINDS)


def _as_automation(example: Example, parsed: Any) -> dict[str, Any]:
    """Return an example as the automation Home Assistant would validate."""
    if example.kind == "automation":
        return parsed

    automation: dict[str, Any] = {
        "alias": "Example",
        "description": "An example of the guide.",
        "triggers": [],
        "actions": [],
    }
    automation[example.kind] = parsed
    return automation


def _lint_kind_and_config(example: Example, parsed: Any) -> tuple[str, dict[str, Any]]:
    """Return an example the way Spook's linter takes it."""
    if example.kind in ("automation", "triggers", "conditions", "actions"):
        return "automation", _as_automation(example, parsed)
    if example.kind == "script":
        return "script", parsed
    if example.kind == "view":
        return "dashboard", {"views": [parsed]}
    return "dashboard", parsed


@pytest.fixture
async def integrations(hass: HomeAssistant) -> None:
    """Set up what Home Assistant validates an automation and a script with."""
    for domain in _EXAMPLE_INTEGRATIONS:
        assert await async_setup_component(hass, domain, {})
    await hass.async_block_till_done()


async def _async_hold(hass: HomeAssistant, example: Example) -> None:
    """Hold an example to Spook's linter and to Home Assistant's own schema."""
    # Linted before it is validated: validating rewrites old names in place.
    kind, config = _lint_kind_and_config(example, parse_yaml(example.text))
    with read_once():
        found = lint(hass, kind, config)
    assert not found, [(rule.id, hit.where) for rule, hit in found]

    parsed = parse_yaml(example.text)

    if kind == "automation":
        # pylint: disable-next=protected-access
        await automation_config._async_validate_config_item(  # noqa: SLF001
            hass,
            _as_automation(example, parsed),
            raise_on_errors=True,
            warn_on_errors=False,
        )
    elif kind == "script":
        # pylint: disable-next=protected-access
        await script_config._async_validate_config_item(  # noqa: SLF001
            hass, "example", parsed, raise_on_errors=True, warn_on_errors=False
        )
    else:
        # A dashboard has no schema in Home Assistant: the frontend reads it.
        # What can be held here is that it is a card or a view at all.
        assert parsed["type"]


@pytest.mark.usefixtures("integrations")
@pytest.mark.parametrize(
    "example",
    [example for example in EXAMPLES if example.kind != "template_entities"],
    ids=lambda example: f"{example.topic}-{example.kind}",
)
async def test_an_example_is_one_home_assistant_reads_and_the_linter_passes(
    hass: HomeAssistant, example: Example
) -> None:
    """Test an example validates as Home Assistant validates it, and lints clean.

    Advice included: an example in the guide is how to write it well.
    """
    await _async_hold(hass, example)


@pytest.mark.usefixtures("integrations")
@pytest.mark.parametrize(
    ("kind", "text"),
    [
        # A trigger that does not exist, of an integration that does.
        ("triggers", "- trigger: door.swung_open\n  target:\n    floor_id: ground\n"),
        # An option the trigger does not have.
        (
            "triggers",
            (
                "- trigger: door.opened\n"
                "  target:\n"
                "    floor_id: ground\n"
                "  options:\n"
                "    patience: 5\n"
            ),
        ),
        # A condition that does not exist.
        ("conditions", "- condition: sun.is_asleep\n"),
        # A key an action does not take.
        ("actions", "- action: light.turn_on\n  entity: light.hallway\n"),
        # A script without the steps it is made of.
        ("script", "alias: Nothing to do\n"),
    ],
)
async def test_an_example_home_assistant_refuses_would_not_pass(
    hass: HomeAssistant, kind: str, text: str
) -> None:
    """Test the hold on examples is one: what is wrong does not get through."""
    with pytest.raises(vol.Invalid):
        await _async_hold(hass, Example("made_up", kind, text))


@pytest.mark.usefixtures("integrations")
async def test_an_example_the_linter_has_words_for_would_not_pass(
    hass: HomeAssistant,
) -> None:
    """Test an example that breaks a rule of the linter is caught as well."""
    outdated = Example(
        "made_up",
        "automation",
        "alias: Old\ntrigger:\n  - platform: state\n    entity_id: light.x\naction: []\n",
    )

    with pytest.raises(AssertionError):
        await _async_hold(hass, outdated)


@pytest.mark.parametrize(
    "example",
    [example for example in EXAMPLES if example.kind == "template_entities"],
    ids=lambda example: example.topic,
)
async def test_a_template_entity_example_is_one_home_assistant_reads(
    hass: HomeAssistant, example: Example
) -> None:
    """Test template entities in the guide validate as a `template:` section."""
    for section in parse_yaml(example.text):
        await template_config.async_validate_config_section(hass, section)


async def test_the_leak_notification_stays_while_a_sensor_is_missing(
    hass: HomeAssistant,
) -> None:
    """Test the notification example clears only once every sensor reads dry.

    A sensor that dropped off the network is no dry one: the leak it saw may
    still be there.
    """
    (example,) = (
        example
        for example in GUIDE.topics["notifications"].examples
        if "water_leak" in example.text
    )
    calls = async_mock_service(hass, "notify", "mobile_app_pixel")
    assert await async_setup_component(
        hass,
        "script",
        {"script": {"leak": {"sequence": parse_yaml(example.text)}}},
    )
    moisture = {"device_class": "moisture"}

    async def _run() -> list[str]:
        calls.clear()
        await hass.services.async_call("script", "leak", blocking=True)
        return [call.data["message"] for call in calls]

    hass.states.async_set("binary_sensor.sink_leak", "on", moisture)
    hass.states.async_set("binary_sensor.boiler_leak", "off", moisture)
    assert await _run() == ["Water detected by sink leak."]

    hass.states.async_set("binary_sensor.sink_leak", "unavailable", moisture)
    assert await _run() == []

    hass.states.async_set("binary_sensor.sink_leak", "off", moisture)
    assert await _run() == ["clear_notification"]
