"""Tests for the agent skill and the references generated for it.

The references are only worth something while they are complete. An agent
that does not find an action in them assumes it does not exist, and nobody
notices a reference falling behind by reading it.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

import pytest
import yaml

if TYPE_CHECKING:
    from collections.abc import Iterator
    from types import ModuleType

ROOT = Path(__file__).resolve().parents[1]
SPOOK = ROOT / "custom_components" / "spook"
PLUGIN = ROOT / "plugins" / "spook"
SKILL = PLUGIN / "skills" / "home-assistant"
REFERENCES = SKILL / "references"

# The Agent Skills specification caps the description at this many characters.
DESCRIPTION_LIMIT = 1024


def _generator() -> ModuleType:
    """Load the generator, which lives in a script rather than a package."""
    path = ROOT / "script" / "generate_skill.py"
    spec = importlib.util.spec_from_file_location("generate_skill", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _frontmatter() -> dict[str, str]:
    """Return the frontmatter of SKILL.md."""
    text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
    match = re.match(r"^---\n(.*?)\n---\n", text, re.DOTALL)
    assert match, "SKILL.md does not start with frontmatter"
    return yaml.safe_load(match[1])


def _headings(reference: str) -> set[str]:
    """Return the names a reference file has an entry for."""
    text = (REFERENCES / reference).read_text(encoding="utf-8")
    return set(re.findall(r"^### `([a-z_]+\.[a-z_]+)`", text, re.MULTILINE))


def test_references_are_up_to_date(tmp_path: Path) -> None:
    """Regenerating changes nothing, so nobody forgot to run the generator."""
    _generator().write(tmp_path)

    generated = {
        path.name: path.read_text(encoding="utf-8") for path in tmp_path.iterdir()
    }
    committed = {
        path.name: path.read_text(encoding="utf-8") for path in REFERENCES.iterdir()
    }

    assert set(generated) == set(committed)
    stale = sorted(name for name in generated if generated[name] != committed[name])
    assert not stale, (
        f"out of date, run `python script/generate_skill.py`: {', '.join(stale)}"
    )


def test_regenerating_clears_a_reference_no_longer_made(tmp_path: Path) -> None:
    """A reference that was renamed or dropped does not linger after a rerun."""
    generator = _generator()
    (tmp_path / "gone.md").write_text(
        f"{generator.GENERATED}\n\n# Gone", encoding="utf-8"
    )

    generator.write(tmp_path)

    assert not (tmp_path / "gone.md").exists()


def test_regenerating_leaves_files_it_did_not_write(tmp_path: Path) -> None:
    """Pointed at the wrong folder, the generator takes nobody's notes along."""
    (tmp_path / "notes.md").write_text("# Mine", encoding="utf-8")

    _generator().write(tmp_path)

    assert (tmp_path / "notes.md").read_text(encoding="utf-8") == "# Mine"


def test_actions_say_how_they_answer() -> None:
    """An action that only answers says so, or calling it the plain way fails."""
    text = (REFERENCES / "actions.md").read_text(encoding="utf-8")
    entry = text.split("### `repairs.list`", 1)[1].split("### ", 1)[0]

    assert "Response: always." in entry

    # Inherited: every create of a helper answers with its entity ID.
    entry = text.split("### `counter.create`", 1)[1].split("### ", 1)[0]
    assert "Response: on request." in entry


def test_skill_frontmatter() -> None:
    """The name matches the folder, and the description fits the spec."""
    frontmatter = _frontmatter()

    assert frontmatter["name"] == SKILL.name
    assert re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", frontmatter["name"])
    assert 0 < len(frontmatter["description"]) <= DESCRIPTION_LIMIT


def test_skill_navigation() -> None:
    """Every workflow and reference is reachable inside a standalone copy."""
    pending = {SKILL / "SKILL.md"}
    visited: set[Path] = set()
    while pending:
        page = pending.pop()
        visited.add(page)
        for link in re.findall(
            r"\]\(([^):#]+\.md)\)", page.read_text(encoding="utf-8")
        ):
            target = (page.parent / link).resolve()
            assert target.is_relative_to(SKILL), (page, link)
            assert target.is_file(), (page, link)
            if target not in visited:
                pending.add(target)

    assert visited == set(SKILL.rglob("*.md"))


def test_skill_workflows_use_known_tools() -> None:
    """A workflow cannot send the agent looking for a retired tool."""
    catalog = json.loads(
        (ROOT / "documentation/shared/data/ai-agent-tools.json").read_text(
            encoding="utf-8"
        )
    )
    available = {tool["name"] for tool in catalog["tools"]}
    for page in [SKILL / "SKILL.md", *(SKILL / "workflows").glob("*.md")]:
        mentioned = set(re.findall(r"\bspook__\w+", page.read_text(encoding="utf-8")))
        assert not mentioned - available, page


def test_marketplace_points_at_the_plugin() -> None:
    """The install id is the entry name, and it has to match the plugin's."""
    marketplace = json.loads(
        (ROOT / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8")
    )
    plugin = json.loads(
        (PLUGIN / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8")
    )

    (entry,) = marketplace["plugins"]
    assert entry["name"] == plugin["name"]
    assert (ROOT / entry["source"]).resolve() == PLUGIN.resolve()


def test_every_action_is_in_the_references() -> None:
    """Every action in services.yaml has an entry, under its real name."""
    generator = _generator()
    domains = generator.action_domains()
    services = yaml.safe_load((SPOOK / "services.yaml").read_text(encoding="utf-8"))

    actions = {generator.action_name(key, domains) for key in services}
    assert len(actions) == len(services)
    assert actions == _headings("actions.md")


def test_every_agent_tool_is_in_the_references() -> None:
    """Every tool Spook hands AI agents has a line, and none is of a tool gone.

    Read from the tools themselves, the way Spook finds them, not from the
    file the references are made of: that one can fall behind too.
    """
    path = ROOT / "script" / "generate_agent_tools.py"
    spec = importlib.util.spec_from_file_location("generate_agent_tools", path)
    assert spec is not None
    assert spec.loader is not None
    agent_tools = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(agent_tools)

    tools = {tool.name for tool in agent_tools.tool_classes()}
    text = (REFERENCES / "tools.md").read_text(encoding="utf-8")
    listed = set(re.findall(r"^- `(spook__[a-z_]+)`: \S", text, re.MULTILINE))

    assert tools
    assert tools == listed


@pytest.mark.parametrize("kind", ["triggers", "conditions"])
def test_every_trigger_and_condition_is_in_the_references(kind: str) -> None:
    """Every trigger and condition Spook describes has an entry."""
    described = yaml.safe_load((SPOOK / f"{kind}.yaml").read_text(encoding="utf-8"))

    assert {f"spook.{key}" for key in described} == _headings(f"{kind}.md")


def test_every_helper_is_in_the_references() -> None:
    """Every helper Spook ships has an entry, with its documentation."""
    helpers = {
        path.parent.name
        for path in (SPOOK / "integrations").glob("*/manifest.json")
        if json.loads(path.read_text(encoding="utf-8")).get("integration_type")
        == "helper"
    }
    text = (REFERENCES / "helpers.md").read_text(encoding="utf-8")

    assert helpers
    assert helpers == set(re.findall(r"^### `([a-z_]+)`", text, re.MULTILINE))
    assert text.count("Documentation: https://spook.boo/") == len(helpers)


def test_every_repair_is_in_the_references() -> None:
    """Every repair Spook has a translation for has a line."""
    issues = json.loads(
        (SPOOK / "translations" / "en.json").read_text(encoding="utf-8")
    )["issues"]
    text = (REFERENCES / "repairs.md").read_text(encoding="utf-8")

    listed = set(re.findall(r"^- `([a-z_]+)`:", text, re.MULTILINE))
    assert listed == set(issues)


def _written_cards() -> dict[str, dict[str, Any]]:
    """Return what is written by hand about Spook's cards, by type."""
    return yaml.safe_load(
        (ROOT / "script" / "skill" / "cards.yaml").read_text(encoding="utf-8")
    )


def _blocks(node: object) -> Iterator[dict[str, Any]]:
    """Yield every block of an example that is an element of Spook."""
    if isinstance(node, dict):
        if str(node.get("type", "")).startswith("custom:spook"):
            yield node
        node = list(node.values())
    if isinstance(node, list):
        for item in node:
            yield from _blocks(item)


def test_every_dashboard_element_is_in_the_references() -> None:
    """Every card, badge, feature and strategy has an entry, and none is gone.

    Counted from the files, as each holds one: an element the generator reads
    wrong would be missing from both sides otherwise.
    """
    source = ROOT / "frontend" / "dashboard" / "src"
    files = [*source.glob("elements/*.ts"), *source.glob("strategies/*.ts")]
    text = (REFERENCES / "spook-cards.md").read_text(encoding="utf-8")
    listed = re.findall(r"^### `(custom:spook[a-z-]*)`: \S", text, re.MULTILINE)

    assert files
    assert len(listed) == len(files)
    assert set(listed) == set(_generator().dashboard_elements())


def test_the_source_of_an_element_gives_its_options() -> None:
    """The options come from the configuration the element itself reads."""
    elements = _generator().dashboard_elements()

    assert elements["custom:spook-badges-card"].options == {
        "badges": set(),
        "alignment": set(),
    }
    assert "above" in elements["custom:spook-state-badge"].options["rules"]
    assert "group_by" in elements["custom:spook-camera-wall"].options
    assert elements["custom:spook-happiness-badge"].options == {}
    assert elements["custom:spook"].options == {}


def test_an_element_can_write_its_tag_out(tmp_path: Path) -> None:
    """A tag is read from the definition too, the way frontend/README.md has it."""
    (tmp_path / "elements").mkdir()
    (tmp_path / "elements" / "timer-adjust-feature.ts").write_text(
        "export default defineCardFeature({\n"
        '  tag: "spook-timer-adjust-feature",\n'
        "  element: SpookTimerAdjustFeature,\n"
        '  name: "Adjust timer (Spook)",\n'
        "});\n",
        encoding="utf-8",
    )
    generator = _generator()
    generator.DASHBOARD_SOURCE = tmp_path

    assert set(generator.dashboard_elements()) == {"custom:spook-timer-adjust-feature"}


@pytest.mark.parametrize(
    ("before", "after", "problem"),
    [
        ("custom:spook-count-badge:", "custom:spook-tally-badge:", "is missing"),
        ("custom:spook-count-badge:", "custom:spook-tally-badge:", "is gone"),
        ("    show_zero:", "    show_none:", "the options of"),
        ("        above:", "        over:", "the options of"),
    ],
)
def test_a_card_that_does_not_match_its_source_stops_the_generator(
    tmp_path: Path, before: str, after: str, problem: str
) -> None:
    """An element or option added, renamed or dropped does not slip through."""
    generator = _generator()
    written = generator.CARDS.read_text(encoding="utf-8")
    assert before in written
    generator.CARDS = tmp_path / "cards.yaml"
    generator.CARDS.write_text(written.replace(before, after), encoding="utf-8")

    with pytest.raises(ValueError, match=problem):
        generator.written_cards()


@pytest.mark.parametrize("card", sorted(_written_cards()))
def test_a_card_example_only_has_options_that_exist(card: str) -> None:
    """An example shows the element, with nothing on it that does nothing."""
    elements = _generator().dashboard_elements()
    blocks = list(_blocks(yaml.safe_load(_written_cards()[card]["example"])))

    assert card in [block["type"] for block in blocks]
    for block in blocks:
        options = elements[block["type"]].options
        assert block.keys() - {"type"} <= options.keys()

        for option, fields in options.items():
            if fields:
                assert all(item.keys() <= fields for item in block.get(option, []))


def test_every_topic_of_the_guide_is_in_the_references() -> None:
    """Every topic spook__best_practices serves is a page, linked from the start."""
    generator = _generator()
    topics = sorted(path.stem for path in (SPOOK / "guides").glob("*.yaml"))
    topics.remove("start")
    start = (REFERENCES / "guide.md").read_text(encoding="utf-8")

    assert topics
    assert {generator.guide_file(topic) for topic in topics} == {
        path.name for path in REFERENCES.glob("guide-*.md")
    }
    for topic in topics:
        assert f"]({generator.guide_file(topic)})" in start


def test_every_card_guide_is_in_the_references() -> None:
    """Every card guide spook__best_practices serves is a page, linked from the start."""
    generator = _generator()
    cards = sorted(path.stem for path in (SPOOK / "guides" / "cards").glob("*.yaml"))
    start = (REFERENCES / "guide.md").read_text(encoding="utf-8")

    assert cards
    assert {generator.card_guide_file(card) for card in cards} == {
        path.name for path in REFERENCES.glob("card-*.md")
    }
    for card in cards:
        assert f"]({generator.card_guide_file(card)})" in start


def test_a_card_guide_keeps_its_examples_as_yaml() -> None:
    """A card example stays YAML an agent can copy, quotes and all."""
    text = (REFERENCES / "card-bubble_card.md").read_text(encoding="utf-8")

    assert "```yaml\ntype: custom:bubble-card\ncard_type: pop-up\n" in text
    assert 'hash: "#bedroom"' in text
    assert "spook__marketplace_installed" in text


def test_the_guide_starts_with_idempotent_or_an_event() -> None:
    """The first thing the start says is the first decision for an automation."""
    start = (REFERENCES / "guide.md").read_text(encoding="utf-8")
    first = start.split("## The first decision", 1)[1].split("## ", 1)[0]

    assert "idempotent" in first.lower()
    assert "event automation" in first


def test_a_rule_of_the_linter_is_in_the_guide_under_its_name() -> None:
    """A line a draft can be checked for says which rule checks it."""
    text = (REFERENCES / "guide-lights.md").read_text(encoding="utf-8")

    assert "Rule `light_mireds` (removed): `spook__check_draft` finds it." in text


def test_an_example_in_the_guide_is_a_block_of_yaml() -> None:
    """An example stays YAML an agent can copy: fenced, and closed again."""
    text = (REFERENCES / "guide-idempotent.md").read_text(encoding="utf-8")

    assert text.count("  ```yaml\n") == 1
    assert text.count("\n  ```\n") == 1
    assert '\n  alias: "Hallway light"\n' in text


def test_action_names_follow_the_domain_they_are_on() -> None:
    """The services.yaml key is split on the domain, not the first underscore."""
    generator = _generator()
    domains = generator.action_domains()

    assert generator.action_name("boo", domains) == "spook.boo"
    assert (
        generator.action_name("input_select_random", domains) == "input_select.random"
    )
    assert (
        generator.action_name("homeassistant_add_label_to_entity", domains)
        == "homeassistant.add_label_to_entity"
    )
