"""Spook - Your homie. The guide: how to write for Home Assistant, topic by topic.

An assistant that writes an automation knows the syntax of a few years ago,
and none of the reasons. The guide gives it both for the Home Assistant of
today: what to write, what not to, why, and the page of the documentation
that says so. One topic at a time, so it reads what it needs and no more.

A topic is a file in `guides/`, written by hand. Each of its lines is one
of two things. Advice, which no check can hold a draft to: when a script
fits better than an automation is a judgement. Or the ID of a rule of the
linter. A rule's sentences are never written here a second time, the guide
takes them from the rule. So where the guide says something a check can
hold, the guide and `spook__check_draft` say the same thing, because it is
one thing.

Read once, off the event loop, the first time an assistant asks.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import load_yaml_dict

from ..const import SPOOK_ROOT
from .lint_rules import RULES, RULES_BY_ID, Family, Rule

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant

# The tool that serves the guide, for the tools that send an assistant to it.
BEST_PRACTICES: Final = "spook__best_practices"

GUIDES_PATH: Final = SPOOK_ROOT / "guides"

# What an assistant gets when it asks for no topic: where to start.
START_FILE: Final = "start.yaml"

# The topics, in the order of the work: what an automation is and the first
# decision about it, its parts, what it is built from, what is around it
# (from setting the home up on), and how to change and test it. Every one is
# a file in `guides/`.
TOPICS: Final = (
    "automations",
    "idempotent",
    "triggers",
    "conditions",
    "actions",
    "waits",
    "modes",
    "templates",
    "scripts",
    "helpers",
    "targets",
    "notifications",
    "voice",
    "scenes",
    "lights",
    "dashboards",
    "template_entities",
    "blueprints",
    "setup",
    "naming",
    "organizing",
    "energy",
    "devices_and_networks",
    "maintenance",
    "style",
    "changing",
    "testing",
    "outdated",
)

# The topic that lists what Home Assistant no longer reads the old way. Its
# rows come from the rules of these families, wherever else they are told.
OUTDATED_TOPIC: Final = "outdated"
_OUTDATED_FAMILIES: Final = frozenset(
    {Family.REMOVED, Family.DEPRECATED, Family.RENAMED}
)

# What an example in the guide is, so a test knows what to hold it to.
EXAMPLE_KINDS: Final = (
    "automation",
    "script",
    "triggers",
    "conditions",
    "actions",
    "template_entities",
    "card",
    "view",
)

_DOCS: Final = probatio.All(str, probatio.Match(r"^https://[a-z.]+home-assistant\.io/"))

_LINE_SCHEMA: Final = probatio.Any(
    # A rule of the linter, told in the rule's own words.
    probatio.Schema({probatio.Required("rule"): probatio.In(RULES_BY_ID)}),
    # Advice no check can hold a draft to.
    probatio.Schema(
        {
            probatio.Required("write"): str,
            probatio.Optional("not"): str,
            probatio.Required("why"): str,
            probatio.Optional("since"): str,
            probatio.Optional("docs"): _DOCS,
            probatio.Inclusive("example", "example"): str,
            probatio.Inclusive("kind", "example"): probatio.In(EXAMPLE_KINDS),
        }
    ),
)

TOPIC_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("title"): str,
        probatio.Required("summary"): str,
        probatio.Optional("docs", default=list): [_DOCS],
        probatio.Optional("tools", default=list): [str],
        probatio.Optional("see_also", default=list): [probatio.In(TOPICS)],
        probatio.Required("lines"): probatio.All(
            [_LINE_SCHEMA], probatio.Length(min=1)
        ),
    }
)

START_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("first"): str,
        probatio.Required("how_automations_behave"): [str],
        probatio.Required("reach_for"): [str],
        probatio.Required("always"): [str],
        probatio.Required("ask_first"): [str],
        probatio.Required("never"): [str],
        probatio.Required("order_of_work"): [str],
    }
)


class GuideFileError(Exception):
    """A file of the guide Spook cannot use."""


@dataclass(frozen=True, slots=True)
class Example:
    """One example in the guide, and what it is an example of."""

    topic: str
    kind: str
    text: str


# What a topic hands out, and each part is asked for by name.
@dataclass(frozen=True, slots=True)
class Topic:  # pylint: disable=too-many-instance-attributes
    """One topic of the guide, the way a tool hands it out."""

    id: str
    title: str
    summary: str
    lines: tuple[dict[str, Any], ...]
    docs: tuple[str, ...]
    tools: tuple[str, ...]
    see_also: tuple[str, ...]
    examples: tuple[Example, ...]

    def as_dict(self) -> dict[str, Any]:
        """Return the topic the way a tool hands it out."""
        described: dict[str, Any] = {
            "topic": self.id,
            "title": self.title,
            "summary": self.summary,
            "guide": list(self.lines),
        }
        if self.docs:
            described["docs"] = list(self.docs)
        if self.tools:
            described["tools"] = list(self.tools)
        if self.see_also:
            described["see_also"] = list(self.see_also)
        return described


@dataclass(frozen=True, slots=True)
class Guide:
    """The whole guide: where to start, and its topics."""

    start: dict[str, Any]
    topics: dict[str, Topic]

    def overview(self) -> dict[str, Any]:
        """Return where to start, and what each topic covers."""
        return {
            "start": self.start,
            "topics": [
                {"topic": topic.id, "covers": topic.summary}
                for topic in self.topics.values()
            ],
        }


def best_practices_for(rules: Iterable[Rule]) -> str | None:
    """Return the sentence that sends an assistant to the topics of these rules.

    For the `next` of a tool that found something a rule is about. The topic
    is the rule's own, the one the guide tells it under: nobody keeps a list
    of which rule goes where.
    """
    rules_of: dict[str, list[str]] = {}
    for rule in rules:
        named = rules_of.setdefault(rule.topic, [])
        if rule.id not in named:
            named.append(rule.id)

    if not rules_of:
        return None

    # In the order of the guide, so the same findings read the same each time.
    topics = "; ".join(
        f"topic {topic} for {', '.join(rules_of[topic])}"
        for topic in TOPICS
        if topic in rules_of
    )
    return f"Read {BEST_PRACTICES} for how to write this today: {topics}."


def rule_line(rule: Rule) -> dict[str, Any]:
    """Return a rule of the linter as a line of the guide, in its own words.

    With its ID: the one `spook__check_draft` names when a draft breaks it.
    """
    line: dict[str, Any] = {
        "write": rule.instead,
        "not": rule.avoid,
        "why": rule.says,
        "rule": rule.id,
        "family": rule.family,
    }
    if rule.since:
        line["since"] = rule.since
    line["docs"] = rule.docs
    return line


def _advice_line(line: dict[str, Any]) -> dict[str, Any]:
    """Return a line of advice the way a tool hands it out.

    Folded text ends in a line break the way YAML keeps it. Not an example:
    that is YAML itself, kept as written.
    """
    return {
        key: value.strip() if key != "example" else value.rstrip() + "\n"
        for key, value in line.items()
        if key != "kind"
    }


def _read(path: Path, schema: probatio.Schema) -> dict[str, Any]:
    """Return what a file of the guide holds, or raise why it cannot be used."""
    try:
        return schema(load_yaml_dict(path))
    except (probatio.Invalid, FileNotFoundError) as err:
        message = f"{path.name}: {err}"
        raise GuideFileError(message) from err


def read_topic(path: Path) -> Topic:
    """Return the topic of one file, with the rules that belong in it.

    A rule the file places sits where the file says. One it does not place
    comes after the advice, so a new rule is in the guide the moment it is
    in the linter, without anybody remembering to add it here.
    """
    topic_id = path.stem
    config = _read(path, TOPIC_SCHEMA)

    lines: list[dict[str, Any]] = []
    examples: list[Example] = []
    placed: set[str] = set()

    for line in config["lines"]:
        if (rule_id := line.get("rule")) is None:
            lines.append(_advice_line(line))
            if "example" in line:
                # Plain text: what the YAML loader hands back knows where in
                # the file it came from, and a YAML parser refuses that.
                examples.append(Example(topic_id, line["kind"], str(line["example"])))
            continue

        rule = RULES_BY_ID[rule_id]
        if rule.topic != topic_id or rule_id in placed:
            message = f"{path.name}: rule {rule_id} belongs once, in {rule.topic}"
            raise GuideFileError(message)

        placed.add(rule_id)
        lines.append(rule_line(rule))

    lines.extend(
        rule_line(rule)
        for rule in RULES
        if rule.topic == topic_id and rule.id not in placed
    )

    # What is outdated is told with the thing it is about. Listed here once
    # more, together, for whoever wants to know what changed.
    if topic_id == OUTDATED_TOPIC:
        lines.extend(
            rule_line(rule) for rule in RULES if rule.family in _OUTDATED_FAMILIES
        )

    return Topic(
        id=topic_id,
        title=config["title"],
        summary=config["summary"].strip(),
        lines=tuple(lines),
        docs=tuple(config["docs"]),
        tools=tuple(config["tools"]),
        see_also=tuple(config["see_also"]),
        examples=tuple(examples),
    )


def load_guide(path: Path = GUIDES_PATH) -> Guide:
    """Return the guide. Reads files, so not on the loop."""
    files = {file.stem for file in path.glob("*.yaml")} - {Path(START_FILE).stem}
    if files != set(TOPICS):
        odd = sorted(files ^ set(TOPICS))
        message = f"Topics and files do not match: {', '.join(odd)}"
        raise GuideFileError(message)

    if homeless := sorted({rule.topic for rule in RULES} - set(TOPICS)):
        message = f"Rules in a topic the guide does not have: {', '.join(homeless)}"
        raise GuideFileError(message)

    start = _read(path / START_FILE, START_SCHEMA)
    return Guide(
        start={
            key: value.strip() if isinstance(value, str) else value
            for key, value in start.items()
        },
        topics={topic: read_topic(path / f"{topic}.yaml") for topic in TOPICS},
    )


_DATA_GUIDE: HassKey[Guide] = HassKey("spook_guide")


async def async_guide(hass: HomeAssistant) -> Guide:
    """Return the guide, read once."""
    if (guide := hass.data.get(_DATA_GUIDE)) is None:
        guide = await hass.async_add_executor_job(load_guide)
        hass.data[_DATA_GUIDE] = guide
    return guide
