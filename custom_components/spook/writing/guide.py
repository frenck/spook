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

Next to the topics, a guide per popular custom card, in `guides/cards/`.
Home Assistant's documentation says nothing about those, so a card guide
is no list of advice with a page each: it is what an assistant needs to
write the card's configuration right. What the card is for, what Home
Assistant does without it, its repository and card types, the options that
matter, examples, and what goes wrong. Each says which version of the card
it was checked against, and when.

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

# The guides of custom cards, a file each in `guides/cards/`. The most used
# first: the order an assistant reads the list in.
CARDS_FOLDER: Final = "cards"
CARDS: Final = (
    "mushroom",
    "bubble_card",
    "button_card",
    "card_mod",
    "auto_entities",
    "mini_graph_card",
    "apexcharts_card",
    "layout_card",
    "stack_in_card",
    "decluttering_card",
    "swipe_card",
    "power_flow_card_plus",
    "sankey_chart",
    "media_player_cards",
    "vacuum_cards",
    "thermostat_cards",
    "entity_rows",
    "battery_state_card",
    "bar_card",
    "calendar_cards",
    "weather_cards",
    "kiosk_mode",
    "browser_mod",
    "ui_lovelace_minimalist",
)

# Said with every card guide: a custom card that is not there draws an
# error card, and installing one is the person's decision.
CARD_CHECK_FIRST: Final = (
    "Before writing this card's configuration, check it is there: "
    "spook__marketplace_installed lists what is installed from the "
    "Marketplace or HACS, spook__list_resources what the dashboards load. "
    "Not installed: say what Home Assistant does without it first. Install "
    "it with spook__marketplace_install only when the person asked for it."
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

# What an example of a card guide is. Next to a card and a view: a badge,
# a row of an entities card, a few cards in a row of a section, what goes at
# the root of a dashboard, and an automation that works with the card.
CARD_EXAMPLE_KINDS: Final = (
    "card",
    "cards",
    "badge",
    "row",
    "view",
    "dashboard",
    "automation",
)

_REPOSITORY: Final = probatio.All(
    str, probatio.Match(r"^https://github\.com/[\w.-]+/[\w.-]+$")
)

CARD_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("title"): str,
        probatio.Required("also_called"): [str],
        probatio.Required("summary"): str,
        probatio.Required("repositories"): probatio.All(
            [
                probatio.Schema(
                    {
                        probatio.Required("name"): str,
                        probatio.Required("url"): _REPOSITORY,
                        probatio.Required("types"): [str],
                        probatio.Required("install"): str,
                        probatio.Required("status"): str,
                        probatio.Required("checked"): str,
                    }
                )
            ],
            probatio.Length(min=1),
        ),
        probatio.Required("what_it_is_for"): str,
        probatio.Required("stock_first"): str,
        probatio.Required("templates"): str,
        probatio.Required("options"): [str],
        probatio.Optional("examples", default=list): [
            probatio.Schema(
                {
                    probatio.Required("about"): str,
                    probatio.Required("kind"): probatio.In(CARD_EXAMPLE_KINDS),
                    probatio.Required("yaml"): str,
                }
            )
        ],
        probatio.Required("gotchas"): [str],
        probatio.Optional("combines_with", default=list): [str],
        probatio.Optional("docs", default=list): [_DOCS],
        probatio.Optional("see_also", default=list): [probatio.In(CARDS)],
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
class CardGuide:
    """The guide of one custom card, or of a family of them."""

    id: str
    config: dict[str, Any]
    examples: tuple[Example, ...]

    @property
    def title(self) -> str:
        """Return the name of the card."""
        return str(self.config["title"])

    @property
    def also_called(self) -> tuple[str, ...]:
        """Return the names people give the card."""
        return tuple(self.config["also_called"])

    @property
    def summary(self) -> str:
        """Return what the guide covers, in a sentence."""
        return str(self.config["summary"])

    def as_dict(self) -> dict[str, Any]:
        """Return the guide the way a tool hands it out."""
        described: dict[str, Any] = {"card": self.id, **self.config}

        # The kind of an example is for the tests, the way it is for a topic.
        described["examples"] = [
            {"about": example["about"], "yaml": example["yaml"]}
            for example in self.config["examples"]
        ]
        described["check_first"] = CARD_CHECK_FIRST
        return {key: value for key, value in described.items() if value != []}


@dataclass(frozen=True, slots=True)
class Guide:
    """The whole guide: where to start, its topics, and its custom cards."""

    start: dict[str, Any]
    topics: dict[str, Topic]
    cards: dict[str, CardGuide]

    def overview(self) -> dict[str, Any]:
        """Return where to start, what each topic covers, and the cards.

        A card is listed by the names people give it, so an assistant asked
        for "the bubble card" finds `bubble_card`. What a card guide covers
        is in the guide itself: twenty more sentences would make the start
        long, and the start is read first.
        """
        return {
            "start": self.start,
            "topics": [
                {"topic": topic.id, "covers": topic.summary}
                for topic in self.topics.values()
            ],
            "cards": [
                {
                    "card": card.id,
                    "title": card.title,
                    "also_called": list(card.also_called),
                }
                for card in self.cards.values()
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


def _clean(value: Any) -> Any:
    """Return a part of a card guide with its texts the way a tool hands them out.

    Folded text ends in a line break the way YAML keeps it. Plain text, too:
    what the YAML loader hands back knows where in the file it came from.
    """
    if isinstance(value, str):
        return str(value).strip()
    if isinstance(value, dict):
        return {key: _clean(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_clean(item) for item in value]
    return value


def read_card(path: Path) -> CardGuide:
    """Return the guide of one custom card, from its file."""
    card_id = path.stem
    written = _read(path, CARD_SCHEMA)
    config = _clean(written)

    # An example is YAML itself: kept as written, with the one line break
    # at its end that a block of YAML has, not stripped like the prose.
    for example, as_written in zip(
        config["examples"], written["examples"], strict=True
    ):
        example["yaml"] = str(as_written["yaml"]).rstrip() + "\n"

    if card_id in config["see_also"]:
        message = f"{path.name}: a card guide cannot send a reader to itself"
        raise GuideFileError(message)

    return CardGuide(
        id=card_id,
        config=config,
        examples=tuple(
            Example(f"card:{card_id}", example["kind"], example["yaml"])
            for example in config["examples"]
        ),
    )


def _matching(path: Path, expected: tuple[str, ...], what: str) -> None:
    """Raise when the files in a folder are not the ones the guide expects."""
    files = {file.stem for file in path.glob("*.yaml")} - {Path(START_FILE).stem}
    if files != set(expected):
        odd = sorted(files ^ set(expected))
        message = f"{what} and files do not match: {', '.join(odd)}"
        raise GuideFileError(message)


def load_guide(path: Path = GUIDES_PATH) -> Guide:
    """Return the guide. Reads files, so not on the loop."""
    _matching(path, TOPICS, "Topics")
    _matching(path / CARDS_FOLDER, CARDS, "Cards")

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
        cards={card: read_card(path / CARDS_FOLDER / f"{card}.yaml") for card in CARDS},
    )


_DATA_GUIDE: HassKey[Guide] = HassKey("spook_guide")


async def async_guide(hass: HomeAssistant) -> Guide:
    """Return the guide, read once."""
    if (guide := hass.data.get(_DATA_GUIDE)) is None:
        guide = await hass.async_add_executor_job(load_guide)
        hass.data[_DATA_GUIDE] = guide
    return guide
