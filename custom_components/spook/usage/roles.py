"""Spook - Your homie. What part of an automation or script names something.

X-ray tells where something is used. This tells how: whether it starts an
automation, is checked by one, or is what one does something with. Read
by the very readers that tell what a place names, one part of it at a
time, so a part never names more than the whole does.

The parts follow Home Assistant's script shapes: a sequence, choose, if,
repeat and parallel. What a step of another shape holds, like one Home
Assistant adds later, is in no part: its role is not told, which is not
the same as unused.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, Literal

from ..base.configuration_cache import per_configuration
from ..templates.reading import is_template_string

if TYPE_CHECKING:
    from collections.abc import Callable

Role = Literal["starts", "checks", "does", "shows"]

#: The roles, in the order an answer lists them.
ROLES: Final[tuple[Role, ...]] = ("starts", "checks", "does", "shows")

# What every part keeps of the whole: the names it gives its templates.
# Without them, a template in one part could not tell what a name stands for.
_KEPT: Final = ("variables", "trigger_variables", "fields")

# The step shapes Home Assistant runs, by the key that tells them apart,
# the way `cv.determine_script_action` does. A step without one of these
# keys is of a shape the split does not know.
_PLAIN_STEPS: Final = frozenset(
    {
        "action",
        "service",
        "service_template",
        "delay",
        "device_id",
        "event",
        "scene",
        "set_conversation_response",
        "stop",
    }
)
# What `_without_templates` says of a template.
_TEMPLATE: Final = object()

# Steps that only look: they wait for something or test it, and do nothing.
_LOOKING_STEPS: Final = frozenset({"condition", "wait_template", "wait_for_trigger"})


@dataclass(frozen=True, slots=True)
class Parts:
    """A configuration by role, see `automation_parts`.

    `bare` is each part without the templates in what binds names for its
    templates: the variables and the variables steps. Their plain values
    stay, so `{{ lamp }}` still knows its lamp. `bindings` is only those,
    None when it has none. A template in a binding names what it names in every part
    that keeps it, so a value only a binding names takes the role of no
    part: see `usage_finding._roles_of_parts`.
    """

    parts: dict[Role, dict[str, Any]]
    bare: dict[Role, dict[str, Any]]
    bindings: dict[str, Any] | None


@per_configuration
def automation_parts(raw_config: Any) -> Parts:
    """Return an automation by role: what starts it, what it checks, what it does.

    The checks are its conditions and what its actions only look at: the
    condition steps, the tests of an if, a choose or a repeat, and what a
    wait waits for. They keep what binds the names they use: the variables
    steps before them, and the repeat they are in. The rest of the actions
    is what it does.

    The same parts for the same configuration, so what the readers remember
    of a part is there the next time it is read, like that of the whole.
    """
    if not isinstance(raw_config, dict):
        return Parts({}, {}, None)

    actions = _first(raw_config, "actions", "action")
    split = _Split.of(actions, with_bindings=True)
    bare = _Split.of(actions, with_bindings=False)
    triggers = {"triggers": _first(raw_config, "triggers", "trigger")}
    conditions = _first(raw_config, "conditions", "condition")
    kept = _kept(raw_config)
    plain = _plain(kept)
    # What a trigger sets in its own variables, the conditions and actions
    # see, so they bind there too.
    given = _given_by_triggers(triggers["triggers"])
    split.bindings[:0] = given
    split.doing[:0] = given
    split.looking[:0] = given
    plain_given = [step for step in map(_plain_step, given) if step]
    bare.doing[:0] = plain_given
    bare.looking[:0] = plain_given
    return Parts(
        parts={
            "starts": {**kept, **triggers},
            "checks": {**kept, "conditions": conditions, "actions": split.looking},
            "does": {**kept, "actions": split.doing},
        },
        bare={
            "starts": {**plain, "triggers": _without_variables(triggers["triggers"])},
            "checks": {**plain, "conditions": conditions, "actions": bare.looking},
            "does": {**plain, "actions": bare.doing},
        },
        bindings=(
            {**kept, "actions": split.bindings} if kept or split.bindings else None
        ),
    )


@per_configuration
def script_parts(raw_config: Any) -> Parts:
    """Return a script by role: what it checks and what it does, see `automation_parts`."""
    if not isinstance(raw_config, dict):
        return Parts({}, {}, None)

    sequence = raw_config.get("sequence")
    split = _Split.of(sequence, with_bindings=True)
    bare = _Split.of(sequence, with_bindings=False)
    kept = _kept(raw_config)
    plain = _plain(kept)
    return Parts(
        parts={
            "checks": {**kept, "sequence": split.looking},
            "does": {**kept, "sequence": split.doing},
        },
        bare={
            "checks": {**plain, "sequence": bare.looking},
            "does": {**plain, "sequence": bare.doing},
        },
        bindings=(
            {**kept, "sequence": split.bindings} if kept or split.bindings else None
        ),
    )


def split_steps(steps: Any) -> tuple[list[Any], list[Any]]:
    """Return the steps without what they only look at, and only that.

    Both are steps again, so the readers of a sequence read either. A test
    that is not a step of its own, like the `if` of an if, becomes a
    condition step.
    """
    split = _Split.of(steps, with_bindings=True)
    return split.doing, split.looking


@dataclass(slots=True)
class _Split:
    """Steps split into what they do and what they only look at.

    With bindings, what looks keeps the variables steps and the repeats
    around it, so a template there knows what `room` or `repeat.item`
    stands for. Those bind only: a plain value in them counts where a
    template uses it, never by itself. Without, only their plain values
    stay, see `Parts`.
    """

    with_bindings: bool
    doing: list[Any] = field(default_factory=list)
    looking: list[Any] = field(default_factory=list)
    bindings: list[Any] = field(default_factory=list)

    @classmethod
    def of(cls, steps: Any, *, with_bindings: bool) -> _Split:
        """Return the steps split."""
        split = cls(with_bindings)
        split.add(steps)
        return split

    def inner(self, steps: Any) -> _Split:
        """Return steps held by a step split the same way, kept apart."""
        split = _Split.of(steps, with_bindings=self.with_bindings)
        self.bindings.extend(split.bindings)
        return split

    def add(self, steps: Any) -> None:
        """Split steps, a sequence or a single one."""
        for step in steps if isinstance(steps, list) else [steps]:
            if isinstance(step, dict):
                self._add_step(step)

    def _add_step(self, step: dict[str, Any]) -> None:
        """Split one step."""
        if not _LOOKING_STEPS.isdisjoint(step):
            self.looking.append(step)
            return

        for key, split in _SPLITS.items():
            if key in step:
                split(self, step)
                return

        if "variables" in step:
            self.bindings.append(step)
            kept = step if self.with_bindings else _plain_step(step)
            if kept:
                self.doing.append(kept)
                self.looking.append(kept)
            return

        if not _PLAIN_STEPS.isdisjoint(step):
            self.doing.append(step)


def _split_if(split: _Split, step: dict[str, Any]) -> None:
    """Split an if: its test looks, its branches are split."""
    split.looking.append(_as_condition(step, step["if"]))
    _split_into(split, step, [step.get("then"), step.get("else")], "if", "then", "else")


def _split_choose(split: _Split, step: dict[str, Any]) -> None:
    """Split a choose: the tests of its options look, their sequences are split."""
    sequences: list[Any] = []
    options = step["choose"]
    for option in options if isinstance(options, list) else [options]:
        if not isinstance(option, dict):
            continue
        if "conditions" in option:
            split.looking.append(_as_condition(step, option["conditions"]))
        sequences.append(option.get("sequence"))
    sequences.append(step.get("default"))
    _split_into(split, step, sequences, "choose", "default")


def _split_repeat(split: _Split, step: dict[str, Any]) -> None:
    """Split a repeat: its while and until look, what it counts or goes through does.

    What looks stays in a repeat of its own, going through the same, so a
    test of `repeat.item` knows what that is.
    """
    if not isinstance(repeat := step["repeat"], dict):
        return

    tests = [
        _as_condition(step, repeat[test])
        for test in ("while", "until")
        if test in repeat
    ]
    inner = _Split.of(repeat.get("sequence"), with_bindings=split.with_bindings)
    loop = _without(repeat, "while", "until", "sequence")
    # What it counts or goes through binds `repeat` for what is in it: a
    # template there names what it names wherever the loop is kept. What
    # binds in its sequence stays in the loop, so a repeat in a repeat
    # still knows the outer `repeat.item`.
    split.bindings.append({"repeat": {**loop, "sequence": inner.bindings}})
    split.doing.append({**step, "repeat": {**loop, "sequence": inner.doing}})
    if looking := [*tests, *inner.looking]:
        split.looking.append(
            {**step, "repeat": {**loop, "sequence": looking}}
            if split.with_bindings
            else {"sequence": looking}
        )


def _split_parallel(split: _Split, step: dict[str, Any]) -> None:
    """Split a parallel, each branch on its own."""
    branches = step["parallel"]
    _split_into(
        split, step, branches if isinstance(branches, list) else [branches], "parallel"
    )


def _split_sequence(split: _Split, step: dict[str, Any]) -> None:
    """Split a sequence step."""
    _split_into(split, step, [step["sequence"]], "sequence")


# The steps that hold other steps, by the key that tells them apart.
_SPLITS: Final[dict[str, Callable[[_Split, dict[str, Any]], None]]] = {
    "if": _split_if,
    "choose": _split_choose,
    "repeat": _split_repeat,
    "parallel": _split_parallel,
    "sequence": _split_sequence,
}


def _split_into(
    split: _Split, step: dict[str, Any], sequences: list[Any], *replaced: str
) -> None:
    """Split the sequences a step holds into one sequence step of each.

    A branch of a parallel can be a sequence step of its own, so each one is
    split as a step. What the step says about itself, like `enabled`, stays.
    """
    doing: list[Any] = []
    looking: list[Any] = []
    for sequence in sequences:
        inner = split.inner(
            [sequence]
            if isinstance(sequence, dict) and "sequence" in sequence
            else sequence
        )
        doing.extend(inner.doing)
        looking.extend(inner.looking)
    split.doing.append({**_without(step, *replaced), "sequence": doing})
    if looking:
        split.looking.append({"sequence": looking})


def _as_condition(step: dict[str, Any], conditions: Any) -> dict[str, Any]:
    """Return a test as a condition step, as on or off as the step it is a test of."""
    condition: dict[str, Any] = {
        "condition": "and",
        "conditions": conditions if isinstance(conditions, list) else [conditions],
    }
    if "enabled" in step:
        condition["enabled"] = step["enabled"]
    return condition


def _given_by_triggers(triggers: Any) -> list[dict[str, Any]]:
    """Return what the triggers set in their own variables, as variables steps."""
    return [
        {"variables": trigger["variables"]}
        for trigger in (triggers if isinstance(triggers, list) else [triggers])
        if isinstance(trigger, dict) and isinstance(trigger.get("variables"), dict)
    ]


def _without_variables(triggers: Any) -> Any:
    """Return the triggers without what they set in their own variables, see `Parts`."""
    if not isinstance(triggers, list):
        return _without_variables([triggers])[0]
    return [
        _without(trigger, "variables") if isinstance(trigger, dict) else trigger
        for trigger in triggers
    ]


def _plain(kept: dict[str, Any]) -> dict[str, Any]:
    """Return what every part keeps, with only the plain values of its variables.

    The fields only say which names there are, so they stay.
    """
    plain = {
        key: _plain_values(value) if key != "fields" else value
        for key, value in kept.items()
    }
    return {key: value for key, value in plain.items() if value}


def _plain_step(step: dict[str, Any]) -> dict[str, Any] | None:
    """Return a variables step with only its plain values, None when none are."""
    values = _plain_values(step.get("variables"))
    return {**step, "variables": values} if values else None


def _plain_values(variables: Any) -> dict[str, Any]:
    """Return the variables without their templates, see `_without_templates`."""
    if not isinstance(variables, dict):
        return {}
    plain = _without_templates(variables)
    return plain if isinstance(plain, dict) else {}


def _without_templates(value: Any) -> Any:
    """Return a value without the templates in it, _TEMPLATE for one that is one.

    A mapping keeps its plain members, so `devices.lamp` is still the lamp
    next to a templated `devices.mode`. A list keeps its plain items where
    they are, a template becomes None, so `items[1]` is still the same one.
    """
    if isinstance(value, str):
        return _TEMPLATE if is_template_string(value) else value
    if isinstance(value, dict):
        return {
            key: plain
            for key, member in value.items()
            if _without_templates(key) is not _TEMPLATE
            and (plain := _without_templates(member)) is not _TEMPLATE
        }
    if isinstance(value, list):
        return [
            None if (plain := _without_templates(item)) is _TEMPLATE else plain
            for item in value
        ]
    return value


def _kept(raw_config: dict[str, Any]) -> dict[str, Any]:
    """Return what every part keeps of the whole, see `_KEPT`."""
    return {key: raw_config[key] for key in _KEPT if key in raw_config}


def _first(raw_config: dict[str, Any], *keys: str) -> Any:
    """Return the first of the keys a configuration has, like `triggers` before `trigger`."""
    for key in keys:
        if key in raw_config:
            return raw_config[key]
    return []


def _without(config: dict[str, Any], *keys: str) -> dict[str, Any]:
    """Return a mapping without some of its keys."""
    return {key: value for key, value in config.items() if key not in keys}
