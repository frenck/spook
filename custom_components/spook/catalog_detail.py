"""Spook - Your homie. All there is to know of one item of the catalog.

The search finds an action, trigger or condition, and names its fields.
To write one, a model wants more: what each field takes, its range, its
choices, its default and an example. That is in what Home Assistant
describes of it, which the search already read: the same items, in the
house's language. Only the labels of a choice are not: those live in the
translations of selectors, read for one integration when asked.

A classic trigger or condition, or a building block of a script, is only
known by the list kept by hand: its keys, and which of those it needs.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import IntFlag
import json
import sys
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers import selector as selector_helper, translation
from homeassistant.util.yaml import dump

from .catalog_search import target_summary
from .catalog_search_words import ACTION, HELPER

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .catalog_search import CatalogItem, Field

_ENGLISH = "en"

# What a target takes, whatever filters it has on top.
_TARGET_KEYS: Final = ("entity_id", "device_id", "area_id", "floor_id", "label_id")

# Whether an action answers, the way Home Assistant names it.
_RESPONSE: Final = {None: "none", "optional": "optional", "always": "only"}

# A float this big is a "no limit" in a description, not a number to round.
_EXACT_FLOAT: Final = 2**53

_EXAMPLE_HEADER: Final = (
    "# An example, from the examples and defaults Home Assistant documents.\n"
)
_TARGET_NOTE: Final = (
    "# Add a target: entity_id, device_id, area_id, floor_id or label_id.\n"
)


def _as_list(value: Any) -> list[Any]:
    """Return a value of a description that may be one or a list, as a list."""
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def _feature_enums(domains: Iterable[str]) -> Iterable[tuple[str, type[IntFlag]]]:
    """Yield the supported features of each domain, by their integration.

    Home Assistant turns the names of features into numbers as it loads a
    description, from the integration's module. That module is loaded
    then, so it is looked up, never imported here.
    """
    for domain in dict.fromkeys(domains):
        if (module := sys.modules.get(f"homeassistant.components.{domain}")) is None:
            continue
        for name, value in vars(module).items():
            if (
                name.endswith("EntityFeature")
                and isinstance(value, type)
                and issubclass(value, IntFlag)
            ):
                yield domain, value


def _feature_names(mask: int, domains: Sequence[str]) -> str | int:
    """Return the names of the features of a number, the way a description has them.

    Like `light.LightEntityFeature.TRANSITION`. More than one, all of them
    are needed. A number no enum of these domains adds up to stays one.
    """
    for domain, enum in _feature_enums(domains):
        members = [member for member in enum if member.value & mask == member.value]
        covered = 0
        for member in members:
            covered |= member.value
        if members and covered == mask:
            return " and ".join(
                f"{domain}.{enum.__name__}.{member.name}" for member in members
            )
    return mask


def _readable(value: Any, domains: Sequence[str]) -> Any:
    """Return a part of a description, readable: features by name, 1.0 as 1.

    A filter of an entity names its own domains, which its features are of.
    """
    if isinstance(value, Mapping):
        own = [str(domain) for domain in _as_list(value.get("domain"))] or domains
        return {
            key: (
                [
                    _feature_names(mask, own)
                    if isinstance(mask, int) and not isinstance(mask, bool)
                    else mask
                    for mask in _as_list(item)
                ]
                if key == "supported_features"
                else _readable(item, own)
            )
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_readable(item, domains) for item in value]
    if isinstance(value, float) and value.is_integer() and abs(value) < _EXACT_FLOAT:
        return int(value)
    return value


def _choices(
    config: Mapping[str, Any], domain: str, labels: Mapping[str, str]
) -> list[Any]:
    """Return the options of a select, with their labels where they say more.

    A label comes from the translations of the integration's selectors,
    or from the description, or is the value itself.
    """
    translation_key = config.get("translation_key")
    choices: list[tuple[Any, Any]] = []
    for option in _as_list(config.get("options")):
        if isinstance(option, Mapping):
            value = option.get("value")
            label = option.get("label", value)
        else:
            value = label = option
        if translation_key:
            label = labels.get(
                f"component.{domain}.selector.{translation_key}.options.{value}",
                label,
            )
        choices.append((value, label))

    if all(str(value) == str(label) for value, label in choices):
        return [value for value, _ in choices]
    return [{"value": value, "label": label} for value, label in choices]


def _behaviors(mode: Any) -> list[str]:
    """Return what the behavior of a trigger or condition can be.

    Home Assistant checks it against a table it keeps to itself, and does
    not describe it. Read from there, and left out when that is gone.
    """
    table = getattr(selector_helper, "_AUTOMATION_BEHAVIOR_MODES", {})
    for table_mode, allowed in table.items():
        if table_mode == mode:
            return [str(behavior) for behavior in allowed]
    return []


def _selector(
    selector: Mapping[str, Any],
    domain: str,
    labels: Mapping[str, str],
    domains: Sequence[str],
) -> dict[str, Any]:
    """Return a selector the way Home Assistant writes it, with its choices spelled out."""
    readable: dict[str, Any] = _readable(selector, domains)
    for kind, config in readable.items():
        if not isinstance(config, dict):
            continue
        if kind == "select" and "options" in config:
            config["options"] = _choices(config, domain, labels)
            config.pop("translation_key", None)
        elif kind == "automation_behavior" and (
            allowed := _behaviors(config.get("mode"))
        ):
            config["options"] = allowed
    return readable


def _field(
    field: Field, item: CatalogItem, labels: Mapping[str, str], domains: Sequence[str]
) -> JsonObjectType:
    """Return a field, or an option, with all Home Assistant says of it."""
    row: JsonObjectType = {"key": field.key}
    if field.names:
        row["name"] = field.names[0]
    if field.descriptions:
        row["description"] = field.descriptions[0]
    row["required"] = field.required

    config = field.config
    if isinstance(selector := config.get("selector"), Mapping):
        row["selector"] = _selector(selector, item.domain, labels, domains)
    for key in ("default", "example"):
        if key in config:
            row[key] = _readable(config[key], domains)
    if config.get("advanced"):
        row["advanced"] = True
    if field.section is not None:
        row["section"] = field.section
    if isinstance(only_for := config.get("filter"), Mapping):
        row["filter"] = _readable(only_for, domains)
    return row


def _target(target: Mapping[str, Any], domains: Sequence[str]) -> JsonObjectType:
    """Return what a target takes: the keys to write, and its filters."""
    return {"keys": list(_TARGET_KEYS), **_readable(target, domains)}


def _value(example: Any) -> Any:
    """Return an example as the value it shows.

    A description writes a list or a mapping as text, like
    `"[255, 100, 100]"`. Other text stays text: `00:05:00` is a duration.
    """
    if isinstance(example, str) and example.strip()[:1] in ("[", "{"):
        try:
            return json.loads(example)
        except ValueError:
            return example
    return example


def _required_values(item: CatalogItem) -> dict[str, Any] | None:
    """Return each required field with its example, or else its default.

    None when a required field has neither: a made-up value is worse than
    no example at all.
    """
    values: dict[str, Any] = {}
    for field in item.fields:
        if not field.required:
            continue
        if "example" in field.config:
            values[field.key] = _value(field.config["example"])
        elif "default" in field.config:
            values[field.key] = field.config["default"]
        else:
            return None
    return values


def _example(item: CatalogItem) -> str | None:
    """Return how to write an item, from documented values only.

    A building block is a step of its own shape, and a helper is not
    written at all, so neither has one.
    """
    if item.kind == HELPER or item.building_block:
        return None

    if (values := _required_values(item)) is None:
        return None

    written: dict[str, Any]
    if item.kind == ACTION:
        written = {"action": item.id}
        if values:
            written["data"] = values
        # An action that only answers fails when nobody asks for the answer.
        if item.response == "always":
            written["response_variable"] = "response"
    else:
        written = {item.kind: item.id}
        if item.described and values:
            written["options"] = values
        else:
            written.update(values)

    text = _EXAMPLE_HEADER + dump(written)
    if item.target is not None:
        text += _TARGET_NOTE
    return text


async def async_selector_labels(hass: HomeAssistant, domain: str) -> dict[str, str]:
    """Return the labels of an integration's choices, in the house's language.

    English under it, for what is not translated. Home Assistant keeps
    what it loaded, so asking again is quick.
    """
    labels = await translation.async_get_translations(
        hass, _ENGLISH, "selector", {domain}
    )
    if (language := hass.config.language) == _ENGLISH:
        return labels
    translated = await translation.async_get_translations(
        hass, language, "selector", {domain}
    )
    return {**labels, **translated}


def detail(item: CatalogItem, labels: Mapping[str, str]) -> JsonObjectType:
    """Return all there is to know of an item, to write it right."""
    domains = [item.domain]
    if item.target is not None:
        domains = [*target_summary(item.target).get("domains", []), item.domain]

    answer: JsonObjectType = {"kind": item.kind, "id": item.id, "name": item.name}
    if item.description:
        answer["description"] = item.description
    answer["integration"] = item.integration
    if item.building_block:
        answer["building_block"] = True
    if item.makes:
        answer["makes"] = list(item.makes)

    if item.target is not None:
        answer["target"] = _target(item.target, domains)
    if item.kind == ACTION and not item.building_block:
        answer["response"] = _RESPONSE[item.response]

    if item.fields:
        answer["fields" if item.kind == ACTION else "options"] = [
            _field(field, item, labels, domains) for field in item.fields
        ]
    if item.sections:
        answer["sections"] = [
            {"key": section.key, "name": section.name, "collapsed": section.collapsed}
            for section in item.sections
        ]

    if (example := _example(item)) is not None:
        answer["example_yaml"] = example
    return answer
