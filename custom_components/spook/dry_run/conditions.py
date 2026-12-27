"""Spook - Your homie. Checking conditions the way a run checks them.

Each condition is checked with Home Assistant's own condition code, in a
context of its own with a trace of its own, the way `spook__test_condition`
does. What the trace records is what the condition saw: the state, the
state it wanted, the entities a template read.

Home Assistant holds a list of conditions to all of them, in order, and
stops at the first that does not hold. A condition that fails with an error
does not hold either: the automation logs it and does not run, a `choose`
moves on to the next option, an `if` takes `else`. So one condition that
surely does not hold decides the list, whatever the others would have said.
"""

from __future__ import annotations

from contextvars import copy_context
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import CONF_CONDITION, CONF_ENABLED, CONF_FOR
from homeassistant.exceptions import HomeAssistantError, TemplateError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.condition import (
    async_extract_devices,
    async_extract_entities,
    async_from_config,
)
from homeassistant.helpers.condition.conditions import DisabledConditionChecker
from homeassistant.helpers.template import Template
from homeassistant.helpers.trace import (
    suppress_template_error_logging,
    trace_get,
    trace_path_stack_cv,
)

from .assume import (
    another_time,
    at_step,
    at_the_real_moment,
    for_the_editor,
    later_than_now,
    pretending,
    taking_notes,
)
from .plain import plain
from .reading import NotKnown, check_reads, entity_ids_in, render, uses_random
from .unknown import UnknownRead, noticing_unknown_reads
from .why import of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionChecker
    from homeassistant.helpers.trace import TraceElement

    from .taint import Taint
    from .why import Why

# The kinds of condition Spook knows what they read of the house: through
# the entities and devices Home Assistant extracts from them, the templates
# in them, or the clock. Another kind may read any entity, so after a step
# that changes something, it cannot be told.
_KNOWN_READS: Final = frozenset(
    {
        "and",
        "device",
        "not",
        "numeric_state",
        "or",
        "state",
        "sun",
        "template",
        "time",
        "trigger",
        "zone",
    }
)


# The kinds of condition that read the clock, which is not now anymore after
# a step that waits.
_READS_THE_CLOCK: Final = frozenset({"sun", "time"})

# The kinds of condition that draw at random. A template that does is read off
# the template.
_DRAWS: Final = frozenset({"spook.chance"})

# The kinds of condition that hold others. What they saw is what their parts
# saw, so their row shows each part rather than one part's values: a `not`
# with the values of the state it does not want reads like it wants it.
_HOLDS_OTHERS: Final = frozenset({"and", "not", "or"})


@dataclass(slots=True)
class Checked:
    """What a list of conditions says: held, did not, or cannot be told."""

    result: bool | None = True
    rows: list[dict[str, Any]] = field(default_factory=list)
    #: Why it cannot be told, when it cannot.
    why: Why | None = None


def _reads_per_entity(config: Any) -> bool:
    """Return whether a numeric_state here has a value template.

    Home Assistant renders it once per entity, with that entity as `state`,
    so what it reads of the house cannot be found without that entity.
    """
    if not isinstance(config, dict):
        return False
    if config.get(CONF_CONDITION) == "numeric_state" and "value_template" in config:
        return True
    return any(_reads_per_entity(inner) for inner in config.get("conditions", []))


def _kinds(config: Any) -> set[str]:
    """Return the kinds of condition in this one, nested ones too."""
    if not isinstance(config, dict):
        return {"template"}
    kinds = {str(config.get(CONF_CONDITION))}
    for inner in config.get("conditions", []):
        kinds |= _kinds(inner)
    return kinds


def _check_house_reads(
    hass: HomeAssistant, taint: Taint, config: dict[str, Any]
) -> None:
    """Raise `NotKnown` when a condition reads what an earlier step changes.

    An entity, or the clock after a step that waits.
    """
    if _kinds(config) & _READS_THE_CLOCK and (moved_on := taint.read_time()):
        raise NotKnown(moved_on)

    if not taint.entities and taint.everything is None:
        return

    if unknown_kinds := _kinds(config) - _KNOWN_READS:
        raise NotKnown(why("condition_reads_unknown", kind=min(unknown_kinds)))

    if _reads_per_entity(config):
        raise NotKnown(why("value_template_reads_unknown"))

    # And any other entity it names, like the input_number a numeric_state
    # holds a value above: Home Assistant does not count those as read.
    entity_registry = er.async_get(hass)
    entity_ids = set(async_extract_entities(config)) | entity_ids_in(config)
    for device_id in async_extract_devices(config):
        entity_ids.update(
            entry.entity_id
            for entry in er.async_entries_for_device(entity_registry, device_id)
        )
    if (changed := taint.read(entity_ids)) is not None:
        raise NotKnown(changed)


def _decided_before_reading(
    taint: Taint, config: Any, row: dict[str, Any]
) -> tuple[bool | None, Why | None] | None:
    """Return what a condition says before what it reads counts, or None.

    A condition drawn at random is unknown: one draw is no prediction of
    the next, a real run can draw the other. A disabled one holds.
    """
    if uses_random(config):
        row["result"] = None
        row["unknown"] = why("template_draws")
        return None, row["unknown"]

    # An agent is still told what one draw said.
    if for_the_editor() and (draws := _kinds(config) & _DRAWS):
        row["result"] = None
        row["unknown"] = why("condition_draws", kind=min(draws))
        return None, row["unknown"]

    try:
        enabled = _enabled(taint, config)
    except NotKnown as err:
        row["result"] = None
        row["unknown"] = err.why
        return None, err.why
    except TemplateError as err:
        row["result"] = False
        row["error"] = of_home_assistant(err)
        return False, None

    if not enabled:
        row["skipped"] = "disabled"
        return True, None
    return None


def _enabled(taint: Taint, config: Any) -> bool:
    """Return whether a condition is enabled.

    Home Assistant renders a template for it before it looks at the rest of
    the condition, limited and without the variables of the run. A disabled
    condition holds, whatever the rest of it reads.
    """
    if not isinstance(config, dict):
        return True

    enabled = config.get(CONF_ENABLED, True)
    if isinstance(enabled, Template):
        enabled = render(taint, enabled, {}, limited=True)
    return bool(enabled)


def _kind(config: Any) -> str:
    """Return the kind of a condition. A bare string is a template."""
    if not isinstance(config, dict):
        return "template"
    return str(config.get(CONF_CONDITION, "template"))


def _seen(elements: list[TraceElement]) -> dict[str, Any]:
    """Return the values the trace elements of a condition saw.

    They can be on the condition, or on an element of each entity it looked
    at. The first of each is enough.
    """
    seen: dict[str, Any] = {}
    for element in elements:
        for key, value in element.as_dict().get("result", {}).items():
            seen.setdefault(key, value)
    seen.pop("result", None)
    return seen


def _parts(
    trace: dict[str, list[TraceElement]], config: dict[str, Any], path: str
) -> list[dict[str, Any]]:
    """Return what each condition a condition holds said, and what it saw.

    By their trace path: `conditions/<index>` below the one holding them.
    One the trace has nothing of was not needed: an `and` stops at the
    first that does not hold, an `or` and a `not` at the first that does.
    """
    parts: list[dict[str, Any]] = []
    for index, inner in enumerate(config.get("conditions", [])):
        inner_path = f"{path}/conditions/{index}" if path else f"conditions/{index}"
        part: dict[str, Any] = {"condition": _kind(inner)}
        parts.append(part)

        if not (own := trace.get(inner_path)):
            part["skipped"] = "not_needed"
            continue

        part["result"] = own[0].as_dict().get("result", {}).get("result")
        if part["condition"] in _HOLDS_OTHERS:
            part["parts"] = _parts(trace, inner, inner_path)
            continue

        part.update(
            _seen(
                [
                    element
                    for element_path, found in trace.items()
                    if element_path == inner_path
                    or element_path.startswith(f"{inner_path}/")
                    for element in found
                ]
            )
        )
    return parts


def _check(
    checker: ConditionChecker, config: Any, variables: Mapping[str, Any]
) -> tuple[bool, dict[str, Any]]:
    """Return what one condition says right now, and what it saw.

    In a context of its own: the trace is a context variable, and the
    conversation that asked may have a trace of its own. It reads the house
    and the clock as the dry run sees them.
    """

    def _in_own_context() -> tuple[bool, dict[str, Any]]:
        trace_path_stack_cv.set(None)
        trace = trace_get()
        with (
            suppress_template_error_logging(),
            noticing_unknown_reads() as touched,
            pretending(),
            taking_notes(),
        ):
            try:
                result = checker.async_check(variables=variables)
            except UnknownRead as err:
                raise NotKnown(err.unknown.reason) from None
            except HomeAssistantError as err:
                if touched:
                    raise NotKnown(touched[0].reason) from None
                # A condition that fails does not hold, wherever it is.
                return False, {"error": of_home_assistant(err)}
        if touched:
            raise NotKnown(touched[0].reason)

        # The first element is the condition itself, the ones after it
        # what it holds, like the conditions of an `and`.
        elements = [element for found in trace.values() for element in found]
        seen = (
            {"parts": _parts(trace, config, "")}
            if _kind(config) in _HOLDS_OTHERS
            else _seen(elements)
        )

        if template_errors := [
            of_home_assistant(template_error)
            for element in elements
            for template_error in element.template_errors
        ]:
            seen["template_errors"] = template_errors
        return result is not False, plain(seen)

    return copy_context().run(_in_own_context)


def _check_the_clock_can_be_pretended(checker: ConditionChecker, config: Any) -> None:
    """Raise `NotKnown` when a condition may read a clock Spook does not know of.

    At another time than now. The kinds Spook knows read it where Spook can
    hand them another one. Of any other, Home Assistant asks whether it can
    change while no state does: then it reads something else, like the clock,
    or what the recorder has kept.
    """
    if not another_time() or not checker.needs_polling:
        return
    if other_kinds := _kinds(config) - _KNOWN_READS:
        raise NotKnown(why("condition_at_another_time", kind=min(other_kinds)))


async def _async_long_enough_already(
    hass: HomeAssistant, variables: Mapping[str, Any], config: Any
) -> Any:
    """Return a condition without the `for` that holds already.

    At a moment still to come, how long a state has been so is not known.
    But one that has been so for long enough now, has been for longer then:
    the house stays as it is.
    """
    if not isinstance(config, dict):
        return config
    if inner := config.get("conditions"):
        return {
            **config,
            "conditions": [
                await _async_long_enough_already(hass, variables, condition)
                for condition in inner
            ],
        }
    if _kind(config) != "state" or CONF_FOR not in config:
        return config

    with at_the_real_moment():
        checker = await async_from_config(hass, config)
        try:
            held, _seen_now = _check(checker, config, variables)
        except NotKnown:
            held = False
        finally:
            checker.async_unload()
    if not held:
        return config
    return {key: value for key, value in config.items() if key != CONF_FOR}


async def async_check_conditions(
    hass: HomeAssistant,
    taint: Taint,
    variables: Mapping[str, Any],
    configs: list[dict[str, Any]],
    path: str,
) -> Checked:
    """Check a list of conditions, each at `path`/its index, as a run would."""
    checked = Checked()
    for index, config in enumerate(configs):
        row, held, not_known = await async_check_condition(
            hass, taint, variables, config, f"{path}/{index}"
        )
        checked.rows.append(row)
        if held is False:
            # One that does not hold decides it, unknown ones before it too.
            checked.result = False
            checked.why = None
            return checked
        if held is None and checked.why is None:
            checked.result = None
            checked.why = not_known

    return checked


async def async_check_condition(
    hass: HomeAssistant,
    taint: Taint,
    variables: Mapping[str, Any],
    config: Any,
    path: str,
) -> tuple[dict[str, Any], bool | None, Why | None]:
    """Check one condition, and return its row, what it says, and why not."""
    row: dict[str, Any] = {"path": path, "condition": _kind(config)}
    with at_step(path):
        held, not_known = await _async_check_one(hass, taint, variables, config, row)
    return row, held, not_known


async def _async_check_one(
    hass: HomeAssistant,
    taint: Taint,
    variables: Mapping[str, Any],
    config: dict[str, Any],
    row: dict[str, Any],
) -> tuple[bool | None, Why | None]:
    """Check one condition, fill in its row, and return what it says, and why."""
    if (decided := _decided_before_reading(taint, config, row)) is not None:
        return decided

    try:
        check_reads(taint, config, variables, structural=True)
        _check_house_reads(hass, taint, config)
    except NotKnown as err:
        row["result"] = None
        row["unknown"] = err.why
        return None, err.why

    try:
        if later_than_now():
            config = await _async_long_enough_already(hass, variables, config)
        checker = await async_from_config(hass, config)
    except HomeAssistantError as err:
        row["result"] = False
        row["error"] = of_home_assistant(err)
        return False, None

    try:
        if isinstance(checker, DisabledConditionChecker):
            row["skipped"] = "disabled"
            return True, None
        _check_the_clock_can_be_pretended(checker, config)
        held, seen = _check(checker, config, variables)
    except NotKnown as err:
        row["result"] = None
        row["unknown"] = err.why
        return None, err.why
    finally:
        checker.async_unload()

    row["result"] = held
    row.update(seen)
    return held, None
