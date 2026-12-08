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
from copy import deepcopy
from enum import IntFlag
import re
import sys
from typing import TYPE_CHECKING, Any, Final

import yaml

from homeassistant.helpers import (
    condition as condition_helper,
    config_validation as cv,
    selector as selector_helper,
    translation,
    trigger as trigger_helper,
)
from homeassistant.util.yaml import dump
from homeassistant.util.yaml.dumper import add_representer

from ..const import LOGGER
from .catalog_search import target_summary
from .catalog_search_words import ACTION, CONDITION, HELPER, TRIGGER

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
# What an example is checked with when its item wants a target: one the
# model fills in, never shown.
_STAND_IN_TARGET: Final = {"area_id": "example"}

_TARGET_NOTE: Final = (
    "# Add a target: entity_id, device_id, area_id, floor_id or label_id.\n"
)

# A time or a duration, like `00:05:00`. YAML 1.1 reads some of those as a
# number of seconds, so the style guide puts every one in quotes.
_TIME: Final = re.compile(r"\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?")


class _Time(str):
    """A time in an example, written in quotes."""

    __slots__ = ()


add_representer(
    _Time,
    lambda dumper, value: dumper.represent_scalar(
        "tag:yaml.org,2002:str", str(value), style='"'
    ),
)


def _quoted_times(value: Any) -> Any:
    """Return a value with every time in it marked to be written in quotes."""
    if isinstance(value, str) and _TIME.fullmatch(value):
        return _Time(value)
    if isinstance(value, Mapping):
        return {key: _quoted_times(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_quoted_times(item) for item in value]
    return value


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
    _spell_out(readable, domain, labels)
    return readable


def _spell_out(
    selector: dict[str, Any], domain: str, labels: Mapping[str, str]
) -> None:
    """Spell out the choices of a selector, and of the ones a choose holds."""
    for kind, config in selector.items():
        if not isinstance(config, dict):
            continue
        if kind == "select" and "options" in config:
            config["options"] = _choices(config, domain, labels)
            config.pop("translation_key", None)
        elif kind == "automation_behavior" and (
            allowed := _behaviors(config.get("mode"))
        ):
            config["options"] = allowed
        elif kind == "choose" and isinstance(choices := config.get("choices"), dict):
            for choice in choices.values():
                if isinstance(choice, dict) and isinstance(
                    nested := choice.get("selector"), dict
                ):
                    _spell_out(nested, domain, labels)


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
    # A default or an example is a value, kept as written: a key in it
    # like supported_features is data, not a filter to decode.
    for key in ("default", "example"):
        if key in config:
            row[key] = config[key]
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

    A description writes a list or a mapping as text: `"[255, 100, 100]"`,
    or a block of YAML. That is read as YAML. Text that reads as anything
    else stays the text it is: `00:05:00` is a duration, not a number.
    """
    if not isinstance(example, str):
        return example
    # Plain text: a description hands over its own kind of string.
    try:
        parsed = yaml.safe_load(str(example))
    except yaml.YAMLError:
        return example
    if isinstance(parsed, (dict, list)):
        return parsed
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


def _written(item: CatalogItem) -> dict[str, Any] | None:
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
    return written


async def _async_check(hass: HomeAssistant, kind: str, written: dict[str, Any]) -> None:
    """Check a written item the way Home Assistant does, or raise.

    An action as a step of a script, its data by the action's own schema.
    A trigger or condition by Home Assistant's own validators, which load
    the integration's platform when it is not loaded yet.
    """
    if kind == TRIGGER:
        await trigger_helper.async_validate_trigger_config(
            hass, cv.TRIGGER_SCHEMA([written])
        )
        return
    if kind == CONDITION:
        await condition_helper.async_validate_condition_config(
            hass, cv.CONDITION_SCHEMA(written)
        )
        return

    cv.script_action(written)
    domain, _, action = written["action"].partition(".")
    service = hass.services.async_services_for_domain(domain).get(action)
    if service is not None and service.schema is not None:
        service.schema(written.get("data", {}))


async def _async_passes(
    hass: HomeAssistant, item: CatalogItem, written: dict[str, Any]
) -> bool:
    """Return whether Home Assistant takes an example, as written.

    One that acts on a target may need one: the example leaves it to the
    model, so it is checked with a stand-in area too.
    """
    attempts = [written]
    if item.target is not None:
        if item.kind == ACTION:
            data = {**written.get("data", {}), **_STAND_IN_TARGET}
            attempts.append({**written, "data": data})
        else:
            attempts.append({**written, "target": _STAND_IN_TARGET})

    for attempt in attempts:
        try:
            # A schema may change what it checks in place, like the media
            # player turning `media` into its content ID and type.
            await _async_check(hass, item.kind, deepcopy(attempt))
        # Whatever the validator of an integration raises, the example is
        # wrong to show.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            LOGGER.debug(
                "Home Assistant turns down the example of %s: %s", item.id, err
            )
            continue
        return True
    return False


async def async_example(hass: HomeAssistant, item: CatalogItem) -> str | None:
    """Return an example in YAML, only when Home Assistant takes it.

    Built from the documented examples and defaults of the required fields.
    A description does not say which fields are needed together, or one of
    which: Home Assistant's own validators do. An example they turn down is
    not shown at all.
    """
    if (written := _written(item)) is None:
        return None
    if not await _async_passes(hass, item, written):
        return None

    text = _EXAMPLE_HEADER + dump(_quoted_times(written))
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


def detail(
    item: CatalogItem, labels: Mapping[str, str], example: str | None
) -> JsonObjectType:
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

    if example is not None:
        answer["example_yaml"] = example
    return answer
