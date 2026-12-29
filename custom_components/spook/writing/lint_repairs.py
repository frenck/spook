"""Spook - Your homie. The linter's checks that repairs carry, and how they read there.

Most of the linter is for whoever asks: an AI agent, the editor. A few of its
checks find something that never works, or a setting that does nothing, in
a way nobody notices without being told. Those go to the repairs, so the
people who never ask hear about them too.

Two repairs, so one can be switched off without the other:

- What can never work: a step that fails every time it runs, a trigger
  that never fires, a condition that never passes, a scene that does not
  set what it says.
- What does nothing: a setting Home Assistant never reads where it is.

Advice, and what is deprecated or renamed, stays with the linter. It works
today, and in a house of hundreds of automations it would bury the rest.

A finding reads as code only: where it is, and what is written there. What
it means is in the issue's own text, which can be translated. Words built
into a finding here would stay English in every language.
"""

from __future__ import annotations

from contextlib import suppress
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components import blueprint
from homeassistant.components.blueprint.const import CONF_INPUT
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.yaml import Input

from ..references.attribute_value_checking import as_yaml
from ..references.extraction import config_to_judge
from .lint_rules import RULES_BY_ID, Hit, LintKind, Rule, lint

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

CANNOT_WORK: Final = (
    "response_not_given",
    "response_required",
    "numeric_state_never",
    "light_mireds",
)
DOES_NOTHING: Final = ("mode_setting_unused", "wait_without_timeout")
# What the repairs carry, so what else hands the linter's findings out can
# leave them to the repairs.
CARRIED_BY_REPAIRS: Final = frozenset({*CANNOT_WORK, *DOES_NOTHING})

# One step of where a finding sits: a key, or the index of a list. A list
# can hold lists, like the branches of a `parallel`: `parallel[0][1]`.
_STEP: Final = re.compile(r"\[(\d+)\]|([^.\[\]]+)")


def rules_of(rule_ids: tuple[str, ...]) -> tuple[Rule, ...]:
    """Return the linter's rules by their IDs."""
    return tuple(RULES_BY_ID[rule_id] for rule_id in rule_ids)


@dataclass(slots=True)
class LintFindings:
    """What the checks found in one automation, script or scene, as issue lines.

    For one made from a blueprint, each finding is either the blueprint's,
    as it is written in the blueprint whatever was filled in, or comes from
    what was filled in. Only the second is for its owner to change.
    """

    own: list[str] = field(default_factory=list)
    blueprint: list[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        """Return whether anything was found."""
        return bool(self.own or self.blueprint)


def _node_at(config: Any, where: str) -> Any:
    """Return what sits at a place in a configuration, None if nothing does.

    Read the way the linter writes a place: `actions[0].then[1]`. A part
    written as one item instead of a list sits at the path without an index.
    """
    node = config
    for index, key in _STEP.findall(where):
        if key:
            if not isinstance(node, dict):
                return None
            node = node.get(key)
            continue

        if not isinstance(node, list) or int(index) >= len(node):
            return None
        node = node[int(index)]
    return node


def _written(key: str, value: Any) -> str:
    """Return one key and its value, as code."""
    return f"`{key}: {as_yaml(value)}`"


def finding_line(rule: Rule, hit: Hit, config: dict[str, Any]) -> str:
    """Return how one finding reads in an issue, as code only.

    An action that gives a response named on its own needs a
    `response_variable`, and one named with it gives none: that the line
    shows `response_variable` or not is what tells the two apart.
    """
    if rule.id == "response_not_given":
        return f"- `{hit.where}`: `{hit.found}`, `response_variable`"

    if rule.id == "numeric_state_never":
        node = _node_at(config, hit.where) or {}
        return (
            f"- `{hit.where}`: {_written('above', node.get('above'))}, "
            f"{_written('below', node.get('below'))}"
        )

    if rule.id == "light_mireds" and hit.where.startswith("entities."):
        return f"- `{hit.where.removeprefix('entities.')}`: `{hit.found}`"

    if rule.id == "mode_setting_unused":
        return f"- {_written(hit.where, config.get(hit.where))}"

    if rule.id == "wait_without_timeout":
        return f"- `{hit.where}`: `continue_on_timeout`"

    # What the rest found is the action or the key, as written.
    return f"- `{hit.where}`: `{hit.found}`"


def _lines(found: list[tuple[Rule, Hit]], config: dict[str, Any]) -> list[str]:
    """Return the issue lines of what was found, each once, in order."""
    return list(dict.fromkeys(finding_line(rule, hit, config) for rule, hit in found))


async def _async_blueprint_body(
    hass: HomeAssistant, domain: str, path: str
) -> dict[str, Any] | None:
    """Return a blueprint as written, with its inputs not filled in.

    What is written as `!input` stays an input, which no check reads as a
    value. None when the blueprint cannot be read: then nothing can be told
    apart, and all of it counts as the owner's.
    """
    blueprints: dict[str, blueprint.DomainBlueprints] = hass.data.get(
        blueprint.DOMAIN, {}
    )
    if (domain_blueprints := blueprints.get(domain)) is None:
        return None

    with suppress(HomeAssistantError):
        found = await domain_blueprints.async_get_blueprint(path)
        return found.data if isinstance(found.data, dict) else None
    return None


async def async_lint_findings(
    hass: HomeAssistant,
    kind: LintKind,
    entity: Any,
    rules: tuple[Rule, ...],
) -> LintFindings:
    """Return what the checks find in an automation or script, as issue lines.

    Read from the configuration Home Assistant keeps of it, the way the
    other repairs read it: for one made from a blueprint, with its inputs
    filled in, and without what the blueprint switches off with a template.
    """
    if not isinstance(raw_config := getattr(entity, "raw_config", None), dict):
        return LintFindings()

    config = config_to_judge(entity, raw_config)
    if not (found := lint(hass, kind, config, rules)):
        return LintFindings()

    if (path := getattr(entity, "referenced_blueprint", None)) is None or (
        body := await _async_blueprint_body(hass, kind, path)
    ) is None:
        return LintFindings(own=_lines(found, config))

    # What the blueprint has as it is written is the blueprint's, whatever
    # was filled in. What only shows once it is filled in comes from that.
    in_blueprint = {
        (rule.id, hit.where, hit.found) for rule, hit in lint(hass, kind, body, rules)
    }
    overridden = _overridden_keys(entity)
    found = [
        (rule, hit)
        for rule, hit in found
        if not _is_for_another_mode(rule, hit, body, overridden, entity)
    ]
    blueprints = [
        (rule, hit)
        for rule, hit in found
        if (rule.id, hit.where, hit.found) in in_blueprint
        and not _keys_of(rule, hit) & overridden
    ]
    return LintFindings(
        own=_lines([finding for finding in found if finding not in blueprints], config),
        blueprint=_lines(blueprints, config),
    )


def _overridden_keys(entity: Any) -> set[str]:
    """Return the top-level keys an automation or script sets over its blueprint.

    Home Assistant lets one made from a blueprint set its own `mode`, or
    even its own `actions`, over the blueprint's (`BlueprintInputs.
    async_substitute`). What is found there is the owner's, even where the
    blueprint has the same.
    """
    inputs = getattr(entity, "raw_blueprint_inputs", None)
    if not isinstance(inputs, dict):
        return set()
    return set(inputs) - {blueprint.CONF_USE_BLUEPRINT}


def _keys_of(rule: Rule, hit: Hit) -> set[str]:
    """Return the top-level keys a finding depends on."""
    first = _STEP.match(hit.where)
    keys = {first.group(2)} if first and first.group(2) else set()
    # Whether `max` does anything depends on the mode next to it.
    if rule.id == "mode_setting_unused":
        keys.add("mode")
    return keys


def _is_for_another_mode(
    rule: Rule, hit: Hit, body: dict[str, Any], overridden: set[str], entity: Any
) -> bool:
    """Return whether a blueprint has a setting for a mode that was not picked.

    A blueprint that leaves its `mode` to an input writes `max` for the modes
    that read it. With another mode picked it does nothing, and nobody can
    act on that: the owner did not write it, and a blueprint cannot leave it
    out for some modes only. A setting the owner filled in is their own.
    """
    return (
        rule.id == "mode_setting_unused"
        and hit.where in body
        and isinstance(body.get("mode"), Input)
        and not _keys_of(rule, hit) & overridden
        and not _is_filled_in(body[hit.where], entity)
    )


def _is_filled_in(value: Any, entity: Any) -> bool:
    """Return whether a blueprint's value is an input the owner filled in."""
    if not isinstance(value, Input):
        return False
    inputs = getattr(entity, "raw_blueprint_inputs", None)
    if not isinstance(inputs, dict):
        return False
    return value.name in inputs[blueprint.CONF_USE_BLUEPRINT].get(CONF_INPUT, {})


class LintRepairMixin:  # pylint: disable=too-few-public-methods
    """For a repair over automations or scripts that carries some of the linter's checks.

    Put in front of the repair it is mixed into, which says which checks in
    `checks`. What is found in an automation or script is filed in one issue
    for its owner to fix. For one made from a blueprint, what is the
    blueprint's is filed in an issue of its own, saying so: its owner can
    only fix it by changing or updating the blueprint, or asking its author.
    """

    hass: HomeAssistant
    domain: LintKind
    repair: str
    checks: tuple[str, ...]
    _found: dict[str, LintFindings]

    async def _async_setup_inspection(self) -> None:
        """Start the round with nothing found yet."""
        self._found = {}
        await super()._async_setup_inspection()  # type: ignore[misc]

    async def _async_compute_unknown_references(self, entity: Any) -> set[str]:
        """Return the lines of what the checks find in ``entity``."""
        found = await async_lint_findings(
            self.hass, self.domain, entity, rules_of(self.checks)
        )
        if not found:
            return set()

        # The lines in their order, and which ones are the blueprint's, for
        # filing them once the round is done.
        self._found[entity.entity_id] = found
        return {*found.own, *found.blueprint}

    def _async_create_issues_for(
        self,
        entity: Any,
        references: list[str],  # noqa: ARG002 # pylint: disable=unused-argument
        *,
        only_renamed: bool = False,  # noqa: ARG002 # pylint: disable=unused-argument
    ) -> None:
        """File what is the owner's, and what is the blueprint's, apart."""
        found = self._found.pop(entity.entity_id)
        placeholders = {
            self.domain: entity.name,
            "edit": self._edit_url(entity),  # type: ignore[attr-defined]
            "entity_id": entity.entity_id,
        }

        if found.own:
            self.async_create_issue(  # type: ignore[attr-defined]
                issue_id=entity.entity_id,
                references=found.own,
                translation_placeholders={
                    **placeholders,
                    "found": "\n".join(found.own),
                },
            )

        if found.blueprint:
            self.async_create_issue(  # type: ignore[attr-defined]
                issue_id=entity.entity_id,
                references=found.blueprint,
                translation_key=f"{self.repair}_blueprint",
                translation_placeholders={
                    **placeholders,
                    "blueprint": entity.referenced_blueprint,
                    "found": "\n".join(found.blueprint),
                },
            )
