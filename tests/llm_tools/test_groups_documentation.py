"""Tests for the list of Spook's tools on the website, `/ai-agent-tools`.

The group, kind, whether a tool asks first and what it needs come from the
code and the panel, through `script/generate_agent_tools.py`. What a tool
does comes from a sentence written by hand. Both fall behind without anybody
noticing by reading them.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

import yaml

from custom_components.spook.llm_tools.groups import ToolGroup

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[2]
SENTENCES = ROOT / "documentation" / "content" / "data" / "ai-agent-tools.yml"
TRANSLATIONS = ROOT / "custom_components" / "spook" / "translations" / "en.json"
SITE_STRINGS = ROOT / "documentation" / "locales" / "en.json"


def _generator() -> ModuleType:
    """Load the generator, which lives in a script rather than a package."""
    path = ROOT / "script" / "generate_agent_tools.py"
    spec = importlib.util.spec_from_file_location("generate_agent_tools", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sentences() -> dict[str, Any]:
    """Return the hand-written groups and sentences of the page."""
    return yaml.safe_load(SENTENCES.read_text(encoding="utf-8"))


def _tools() -> dict[str, dict[str, Any]]:
    """Return what the website knows of each tool, by name."""
    generated = json.loads(_generator().OUTPUT.read_text(encoding="utf-8"))
    return {tool["name"]: tool for tool in generated["tools"]}


def _without_other_languages(text: str) -> dict[str, Any]:
    """Return the generated file with only the English names of the panel.

    Weblate owns the other languages and cannot run the generator, so a new
    translation of a name must not fail its pull request. The website shows
    that name after the next time somebody runs the generator.
    """
    data = json.loads(text)
    data["panel"] = {"en": data["panel"]["en"]}
    return data


def test_generated_file_is_up_to_date() -> None:
    """Regenerating changes no more than translations, so nobody forgot to run it."""
    generator = _generator()
    committed = generator.OUTPUT.read_text(encoding="utf-8")

    assert _without_other_languages(committed) == _without_other_languages(
        generator.render()
    ), "out of date, run `python script/generate_agent_tools.py`"


def test_every_tool_has_a_sentence() -> None:
    """Every tool says what it does, and no sentence is of a tool that is gone."""
    tools = {tool.name for tool in _generator().tool_classes()}
    written = set(_sentences()["tools"])

    assert not sorted(tools - written), (
        f"{SENTENCES.name} has no sentence for: {', '.join(sorted(tools - written))}"
    )
    assert not sorted(written - tools), (
        f"{SENTENCES.name} names tools that do not exist: "
        f"{', '.join(sorted(written - tools))}"
    )


def test_every_sentence_has_a_description() -> None:
    """A tool listed without a sentence shows an empty row."""
    empty = [
        name
        for name, tool in _sentences()["tools"].items()
        if not (tool or {}).get("description", "").strip()
    ]

    assert not empty, f"no description: {', '.join(empty)}"


def test_the_panel_names_every_group_and_tool() -> None:
    """The page takes its names from the panel, so the panel has one for each."""
    generated = json.loads(_generator().OUTPUT.read_text(encoding="utf-8"))
    english = generated["panel"]["en"]

    assert list(english["groups"]) == [group.value for group in ToolGroup]
    assert sorted(english["tools"]) == sorted(_tools())


def test_names_are_the_panels() -> None:
    """A group or a tool is called on the page what the panel calls it."""
    translations = json.loads(TRANSLATIONS.read_text(encoding="utf-8"))
    panel = translations["config_panel"]["agents_page"]
    english = _generator().panel_words()["en"]

    assert english["groups"]["energy"] == {
        "title": panel["groups"]["energy"]["name"],
        "description": panel["groups"]["energy"]["description"],
    }
    assert english["tools"]["spook__delete_card"] == panel["tools"]["delete_card"]


def test_sentences_leave_the_names_to_the_panel() -> None:
    """Names written here as well would drift from the panel, and be translated apart."""
    sentences = _sentences()

    assert set(sentences) == {"tools"}
    assert all(set(tool) == {"description"} for tool in sentences["tools"].values())


def test_every_integration_is_decided() -> None:
    """A tool for a new integration says whether a home can be without it."""
    generator = _generator()
    undecided = sorted(
        {
            str(tool.domain)
            for tool in generator.tool_classes()
            if str(tool.domain) not in generator.NEEDS
            and str(tool.domain) not in generator.NEEDS_NOTHING
        }
    )

    assert not undecided, (
        f"add to NEEDS or NEEDS_NOTHING in {Path(generator.__file__).name}: "
        f"{', '.join(undecided)}"
    )


def test_badges_say_what_the_panel_says() -> None:
    """The badges on the page name the kinds the way the panel's badges do."""
    translations = json.loads(TRANSLATIONS.read_text(encoding="utf-8"))
    panel = translations["config_panel"]["agents_page"]["kinds"]
    site = json.loads(SITE_STRINGS.read_text(encoding="utf-8"))

    assert site["agentTools"]["kinds"] == panel


def test_kind_and_asking_first_come_from_the_code() -> None:
    """A tool that takes a confirm asks first, and the kind follows annotations."""
    tools = _tools()

    assert tools["spook__overview"] == {
        "name": "spook__overview",
        "group": "repairs_and_ideas",
        "kind": "looks",
        "asks_first": False,
        "needs": None,
    }
    assert tools["spook__delete_pipeline"]["asks_first"]
    assert tools["spook__delete_pipeline"]["kind"] == "removes"
    assert not tools["spook__delete_note"]["asks_first"]

    # Lists first, unless the agent turns its `dry_run` off.
    assert tools["spook__mqtt_clear_retained"]["asks_first"]


def test_needs_names_the_integration() -> None:
    """A tool for an integration a home can be without says which."""
    tools = _tools()

    assert tools["spook__zwave_ping"]["needs"] == "Z-Wave JS"
    assert tools["spook__app_install"]["needs"] == "Supervisor"
    assert tools["spook__marketplace_install"]["needs"] == "Marketplace"
    assert tools["spook__cloud_status"]["needs"] == "Home Assistant Cloud"
    assert tools["spook__list_dashboards"]["needs"] is None
