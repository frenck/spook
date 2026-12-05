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

from typing import TYPE_CHECKING, Any, Final, Literal

from .configuration_cache import per_configuration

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
        "delay",
        "device_id",
        "event",
        "scene",
        "set_conversation_response",
        "stop",
        "variables",
    }
)
# Steps that only look: they wait for something or test it, and do nothing.
_LOOKING_STEPS: Final = frozenset({"condition", "wait_template", "wait_for_trigger"})


@per_configuration
def automation_parts(raw_config: Any) -> dict[Role, dict[str, Any]]:
    """Return an automation by role: what starts it, what it checks, what it does.

    The checks are its conditions and what its actions only look at: the
    condition steps, the tests of an if, a choose or a repeat, and what a
    wait waits for. The rest of the actions is what it does.

    The same parts for the same configuration, so what the readers remember
    of a part is there the next time it is read, like that of the whole.
    """
    if not isinstance(raw_config, dict):
        return {}

    kept = _kept(raw_config)
    doing, looking = split_steps(_first(raw_config, "actions", "action"))
    return {
        "starts": {**kept, "triggers": _first(raw_config, "triggers", "trigger")},
        "checks": {
            **kept,
            "conditions": _first(raw_config, "conditions", "condition"),
            "actions": looking,
        },
        "does": {**kept, "actions": doing},
    }


@per_configuration
def script_parts(raw_config: Any) -> dict[Role, dict[str, Any]]:
    """Return a script by role: what it checks and what it does, see `automation_parts`."""
    if not isinstance(raw_config, dict):
        return {}

    kept = _kept(raw_config)
    doing, looking = split_steps(raw_config.get("sequence"))
    return {
        "checks": {**kept, "sequence": looking},
        "does": {**kept, "sequence": doing},
    }


def split_steps(steps: Any) -> tuple[list[Any], list[Any]]:
    """Return the steps without what they only look at, and only that.

    Both are steps again, so the readers of a sequence read either. A test
    that is not a step of its own, like the `if` of an if, becomes a
    condition step.
    """
    doing: list[Any] = []
    looking: list[Any] = []
    for step in steps if isinstance(steps, list) else [steps]:
        if isinstance(step, dict):
            _split_step(step, doing, looking)
    return doing, looking


def _split_step(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split one step, see `split_steps`."""
    if not _LOOKING_STEPS.isdisjoint(step):
        looking.append(step)
        return

    for key, split in _SPLITS.items():
        if key in step:
            split(step, doing, looking)
            return

    if not _PLAIN_STEPS.isdisjoint(step):
        doing.append(step)


def _split_if(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split an if: its test looks, its branches are split."""
    looking.append(_as_condition(step, step["if"]))
    _split_into(
        step, [step.get("then"), step.get("else")], doing, looking, "if", "then", "else"
    )


def _split_choose(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split a choose: the tests of its options look, their sequences are split."""
    sequences: list[Any] = []
    options = step["choose"]
    for option in options if isinstance(options, list) else [options]:
        if not isinstance(option, dict):
            continue
        if "conditions" in option:
            looking.append(_as_condition(step, option["conditions"]))
        sequences.append(option.get("sequence"))
    sequences.append(step.get("default"))
    _split_into(step, sequences, doing, looking, "choose", "default")


def _split_repeat(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split a repeat: its while and until look, what it counts or goes through does."""
    if not isinstance(repeat := step["repeat"], dict):
        return

    looking.extend(
        _as_condition(step, repeat[test])
        for test in ("while", "until")
        if test in repeat
    )
    inner, inner_looking = split_steps(repeat.get("sequence"))
    looking.extend(inner_looking)
    doing.append(
        {**step, "repeat": {**_without(repeat, "while", "until"), "sequence": inner}}
    )


def _split_parallel(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split a parallel, each branch on its own."""
    branches = step["parallel"]
    _split_into(
        step,
        branches if isinstance(branches, list) else [branches],
        doing,
        looking,
        "parallel",
    )


def _split_sequence(step: dict[str, Any], doing: list[Any], looking: list[Any]) -> None:
    """Split a sequence step."""
    _split_into(step, [step["sequence"]], doing, looking, "sequence")


# The steps that hold other steps, by the key that tells them apart.
_SPLITS: Final[dict[str, Callable[[dict[str, Any], list[Any], list[Any]], None]]] = {
    "if": _split_if,
    "choose": _split_choose,
    "repeat": _split_repeat,
    "parallel": _split_parallel,
    "sequence": _split_sequence,
}


def _split_into(
    step: dict[str, Any],
    sequences: list[Any],
    doing: list[Any],
    looking: list[Any],
    *replaced: str,
) -> None:
    """Split the sequences a step holds into one sequence step, see `split_steps`.

    A branch of a parallel can be a sequence step of its own, so each one is
    split as a step. What the step says about itself, like `enabled`, stays.
    """
    inner: list[Any] = []
    for sequence in sequences:
        if isinstance(sequence, dict) and "sequence" in sequence:
            sequence = [sequence]  # noqa: PLW2901
        sequence_doing, sequence_looking = split_steps(sequence)
        inner.extend(sequence_doing)
        looking.extend(sequence_looking)
    doing.append({**_without(step, *replaced), "sequence": inner})


def _as_condition(step: dict[str, Any], conditions: Any) -> dict[str, Any]:
    """Return a test as a condition step, as on or off as the step it is a test of."""
    condition: dict[str, Any] = {
        "condition": "and",
        "conditions": conditions if isinstance(conditions, list) else [conditions],
    }
    if "enabled" in step:
        condition["enabled"] = step["enabled"]
    return condition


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
