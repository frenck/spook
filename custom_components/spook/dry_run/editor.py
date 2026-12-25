"""Spook - Your homie. A dry run for the editor: what it asks, and the answer.

The same walk an agent gets, told in facts, with what a screen needs next to
it: what the walk looked at, what the run opens or unlocks, which triggers
and fields there are, and what the saved version would do at the same moment.

Nothing in an answer is kept: not in a log, not in a file, not in memory.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import is_blueprint_instance_config
from homeassistant.components.script.const import CONF_FIELDS
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    ATTR_UNIT_OF_MEASUREMENT,
    CONF_ACTIONS,
    CONF_ALIAS,
    CONF_CONDITION,
    CONF_DEFAULT,
    CONF_ENABLED,
    CONF_ID,
    CONF_NAME,
    CONF_PLATFORM,
    CONF_SELECTOR,
    CONF_SEQUENCE,
    CONF_TRIGGERS,
)
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.validation_errors import (
    iter_validation_errors,
    validation_error_as_dict,
)
from homeassistant.util import dt as dt_util

from .assume import NotAssumable, assuming, assumptions
from .compare import Side, compared
from .devices import async_not_loaded
from .doors import Doors, door, steps_in
from .facts import codes_in, reason, value
from .run import BY_HAND, DryRunError, async_validated, async_walk
from .why import Why, not_said, of_home_assistant, why

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterable
    from datetime import datetime

    from homeassistant.core import HomeAssistant

    from .assume import Assumed
    from .walk import Walk

# How long the editor waits for an answer. It gives up on a request itself
# after half a minute, and then hears nothing of what went wrong.
ANSWERS_WITHIN: Final = 20

# How much an answer holds. More says nothing a person still reads. What
# opens or unlocks something is never left out.
_STEPS: Final = 500
_ENTITIES: Final = 100
_ERRORS: Final = 20

# The parts of a step's row that hold a value of the run.
_VALUES: Final = frozenset(
    {"conversation_response", "data", "items", "variables", "wait_for_trigger"}
)
# And of a condition's row, what is not something it saw.
_ABOUT_A_CONDITION: Final = frozenset(
    {
        "condition",
        "error",
        "parts",
        "path",
        "result",
        "skipped",
        "template_errors",
        "unknown",
    }
)
# What a walk notes on the last step of a nested sequence that ends early.
# And where in the run that step is.
_NOTED_ON_A_STEP: Final = frozenset({"background", "ends", "rounds"})

# What a walk says when knowing the trigger would have told it more.
_ASKS_FOR_THE_TRIGGER: Final = frozenset({"no_trigger_given", "set_by_a_trigger"})


@dataclass(frozen=True, slots=True, kw_only=True)
class Question:  # pylint: disable=too-many-instance-attributes
    """What the editor asks."""

    kind: str
    #: The configuration to walk, as it is written.
    config: dict[str, Any]
    #: The entity it runs as, None for one Home Assistant does not have yet.
    entity_id: str | None = None
    #: The saved version, to compare it with.
    saved: dict[str, Any] | None = None
    #: Which trigger starts it, as {index, data}, or {by_hand: True} for
    #: somebody who runs it.
    trigger: dict[str, Any] | None = None
    variables: dict[str, Any] = field(default_factory=dict)
    skip_conditions: bool = False
    #: The states to pretend by entity ID, and the time.
    assume: dict[str, Any] = field(default_factory=dict)
    at: datetime | None = None
    #: The integrations somebody said Home Assistant may install something for,
    #: to check a device of them. For any other one, the answer asks first.
    check_devices: frozenset[str] = frozenset()
    #: Says of a script this calls, by entity ID, whether its text may be in
    #: the answer. Home Assistant has the secrets filled in. None when all may.
    may_tell: Callable[[str], Awaitable[bool]] | None = None


def empty_answer(
    hass: HomeAssistant, kind: str, entity_id: str | None
) -> dict[str, Any]:
    """Return what every answer has, also one that has nothing to walk."""
    answer: dict[str, Any] = {
        "kind": kind,
        "asked_at": _exactly(dt_util.utcnow()),
        "time_zone": hass.config.time_zone,
        "entities": {},
    }
    if entity_id is not None:
        answer[ATTR_ENTITY_ID] = entity_id
        if (state := hass.states.get(entity_id)) is not None:
            answer[CONF_NAME] = state.name
    return answer


async def async_editor_dry_run(
    hass: HomeAssistant, question: Question
) -> dict[str, Any]:
    """Return what this automation or script would do right now, in facts."""
    answer = empty_answer(hass, question.kind, question.entity_id)
    try:
        async with asyncio.timeout(ANSWERS_WITHIN):
            answer |= await _async_answer(hass, question)
    except (DryRunError, NotAssumable) as err:
        answer["problem"] = _problem(err)
    except TimeoutError:
        answer["problem"] = reason(why("too_slow"))
    return answer


def _exactly(moment: datetime) -> str:
    """Return a moment to the microsecond, in the time of the home."""
    return dt_util.as_local(moment).isoformat()


def _problem(err: DryRunError | NotAssumable) -> dict[str, Any]:
    """Return why there is no walk, and where in the configuration it is wrong."""
    problem = reason(err.why)
    if (cause := err.__cause__) is None:
        return problem

    first = next(iter_validation_errors(cause), None)
    if first is None:
        return problem
    # The path on its own: the message has the path in it, in the words of
    # Home Assistant.
    told = validation_error_as_dict(first)
    problem["facts"] = {"because": reason(of_home_assistant(told["message"]))}
    problem["path"] = list(told["path"])
    return problem


async def _async_answer(hass: HomeAssistant, question: Question) -> dict[str, Any]:
    """Return the walk, and that of the saved version when it is asked for."""
    asks = await _async_asks(hass, question)
    if not question.check_devices.issuperset(needed["domain"] for needed in asks):
        names = [integration[CONF_NAME] for integration in asks]
        return {
            "problem": reason(why("devices_not_loaded", names=names)),
            "not_loaded": asks,
        }

    # Checking takes as long as it takes. The moment of both walks is the one
    # after it.
    validated = await async_validated(
        hass, question.kind, question.entity_id, question.config
    )
    saved, no_saved = await _async_saved(hass, question)

    assumed = assumptions(hass, question.assume, at=question.at, for_the_editor=True)
    draft, answer = await _async_one(assumed, question, validated, question.trigger)
    answer = {
        "asked_at": _exactly(assumed.asked_at),
        "run": answer,
        "triggers": _triggers(validated),
        "fields": _fields(validated, question.variables),
    }
    if assumed.another_time:
        answer["at"] = _exactly(assumed.now)
    if is_blueprint_instance_config(question.config):
        answer["blueprint"] = question.config["use_blueprint"]["path"]

    if saved is not None:
        trigger, no_saved = _same_trigger(question.trigger, validated, saved)
        if no_saved is None:
            again = assumed.again()
            other, answer["saved_run"] = await _async_one(
                again, question, saved, trigger
            )
            # Both walks are over, so nothing changes these any more. Matching
            # long ones takes a while, and the home does not wait for that.
            answer["compared"] = await hass.async_add_executor_job(
                compared, other, draft
            )
    if no_saved is not None:
        answer["compared"] = {"problem": no_saved}

    answer["entities"] = _entities(assumed, answer)
    return answer


async def _async_asks(hass: HomeAssistant, question: Question) -> list[dict[str, Any]]:
    """Return the integrations that checking these can set up or install.

    With the steps they are about, of the draft and of the saved version.
    """
    asks: dict[str, dict[str, Any]] = {}
    for key, config in (("steps", question.config), ("saved_steps", question.saved)):
        if config is None:
            continue
        for found in await async_not_loaded(hass, question.kind, config):
            asked = asks.setdefault(
                found.domain,
                {
                    "domain": found.domain,
                    CONF_NAME: found.name,
                    "steps": [],
                    "saved_steps": [],
                },
            )
            asked[key] = found.steps[:_ENTITIES]
    return list(asks.values())


async def _async_saved(
    hass: HomeAssistant, question: Question
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Return the saved version validated, or why there is nothing to walk."""
    if question.saved is None:
        return None, None
    try:
        return await async_validated(
            hass, question.kind, question.entity_id, question.saved
        ), None
    except DryRunError as err:
        return None, _problem(err)


async def _async_one(
    assumed: Assumed,
    question: Question,
    validated: dict[str, Any],
    trigger: dict[str, Any] | None,
) -> tuple[Side, dict[str, Any]]:
    """Walk one version in this house, and return it with its answer."""
    with assuming(assumed):
        said, walk = await async_walk(
            assumed.hass,
            question.kind,
            validated,
            entity_id=question.entity_id,
            trigger=trigger,
            variables=question.variables,
            skip_conditions=question.skip_conditions,
            limit=len(assumed.house.async_entity_ids()) or 1,
            may_tell=question.may_tell,
        )
        side = Side(validated, walk, said)
        return side, _run(assumed, side, question.kind)


def _run(assumed: Assumed, side: Side, kind: str) -> dict[str, Any]:
    """Return one walk, in facts."""
    walk, said = side.walk, side.answer
    first, path = (
        (CONF_ACTIONS, "action")
        if kind == AUTOMATION_DOMAIN
        else (CONF_SEQUENCE, "sequence")
    )
    doors = Doors(walk, [*steps_in(side.validated[first], path)])
    limits: set[str] = set()

    run: dict[str, Any] = {
        "steps": [_step(walk, row, limits) for row in walk.steps[:_STEPS]],
        "end": _end(said),
        "changes": _changes(walk, said),
        "unsure": _reasons([*walk.unsure, *walk.may_go_wrong]),
        "notes": _reasons(walk.notes),
        "doors": [
            {**found, "verdict": _verdict(found["verdict"])}
            for found in doors.reached()
        ],
        "may_reach": [
            {**found, "why": reason(found["why"])} for found in doors.may_reach()
        ],
        "asks_for_trigger": bool(codes_in([said, walk.unsure]) & _ASKS_FOR_THE_TRIGGER),
    }
    if len(walk.steps) > _STEPS:
        limits.add("steps_cut")

    if (conditions := said.get("conditions")) is not None:
        run["conditions"] = _conditions(conditions)
    if (variables := said.get("variables")) is not None:
        run["variables"] = value(variables)
    if (trigger := said.get("trigger")) is not None:
        not_given = trigger.pop("not_given", [])
        run["trigger"] = {"data": value(trigger), "not_given": not_given}

    run["looked_at"] = _looked_at(assumed, limits)
    run["assumed"] = assumed.report()
    run["limits"] = sorted(limits)
    return run


def _reasons(found: Iterable[Why]) -> list[dict[str, Any]]:
    """Return reasons as facts, each once."""
    return [reason(because) for because in dict.fromkeys(found)]


def _end(said: dict[str, Any]) -> dict[str, Any]:
    """Return how the run ends, where, and why."""
    end: dict[str, Any] = {"how": said["ends"]}
    for key in ("at", "rounds", "why", "error"):
        if key in said:
            end[key] = reason(said[key]) if isinstance(said[key], Why) else said[key]
    if (stop := said.get("stop")) is not None:
        # What the stop says is of who wrote it. A run that stops itself has
        # a reason instead.
        if isinstance(stop, Why):
            end["why"] = reason(stop)
        else:
            end["stop"] = value(stop)["value"]
    if "response" in said:
        end["response"] = value(said["response"])
    return end


def _changes(walk: Walk, said: dict[str, Any]) -> str:
    """Return whether the run changes anything: surely, surely not, or unknown."""
    if walk.changes:
        return "something"
    return "nothing" if said["changes_nothing"] else "unknown"


def _step(walk: Walk, row: dict[str, Any], limits: set[str]) -> dict[str, Any]:
    """Return one step of the run, by what kind it is."""
    step: dict[str, Any] = {
        "kind": cv.determine_script_action(walk.walked[row["path"]])
    }
    if CONF_CONDITION in row:
        # A condition is told the same way wherever it stands. What the walk
        # noted on it as a step is not about the condition.
        noted = {key: row[key] for key in row if key in _NOTED_ON_A_STEP}
        checked = {key: row[key] for key in row if key not in noted}
        step["checked"] = [_condition(checked)]
        row = {"path": row["path"], **noted}

    for key, found in row.items():
        step[key] = _part_of_a_step(key, found, limits)

    beside = walk.beside_row(row)
    if (listened := beside.get("listened")) is not None:
        step["listened"] = reason(listened)
    if (because := beside.get("because")) is not None:
        # The walk stopped before it had the call: what goes with it is not
        # nothing, it is not known.
        step["data"] = value(not_said(because))
        if beside["action"] is not None:
            step["call"] = beside["action"]
    return step


# One return per kind of value.
# pylint: disable-next=too-many-return-statements
def _part_of_a_step(key: str, found: Any, limits: set[str]) -> Any:  # noqa: PLR0911
    """Return one thing the row of a step says, in facts."""
    if isinstance(found, Why):
        return reason(found)
    if key in _VALUES:
        return value(found)
    if key == "checked":
        return [_condition(checked) for checked in found]
    if key == "template_errors":
        return _reasons(found[:_ERRORS])
    if key == "verdict":
        return _verdict(found)
    if key == "entities":
        return _reached(found, limits)
    if key == "runs":
        return [_script_run(run) for run in found]
    return value(found)["value"]


def _script_run(run: dict[str, Any]) -> dict[str, Any]:
    """Return what came of a script that a step calls."""
    script = {ATTR_ENTITY_ID: run[ATTR_ENTITY_ID]}
    if (not_started := run.get("not_started")) is not None:
        return {**script, "not_started": reason(not_started)}
    if run.get("waits"):
        script["waits"] = True
    return {**script, "end": _end(run)}


def _reached(verdicts: dict[str, Any], limits: set[str]) -> list[dict[str, Any]]:
    """Return what a call does to each entity it reaches, as many as fit."""
    if len(verdicts) > _ENTITIES:
        limits.add("entities_cut")
    return [
        {ATTR_ENTITY_ID: entity_id, **_verdict(verdict)}
        for entity_id, verdict in list(verdicts.items())[:_ENTITIES]
    ]


def _verdict(verdict: Any) -> dict[str, Any]:
    """Return what a call does, by what it is, with what changes or why not known."""
    if isinstance(verdict, str):
        return {"is": verdict}
    if "unknown" in verdict:
        return {"is": "unknown", "why": reason(_reason_of(verdict["unknown"]))}
    return {
        "is": "changes",
        "changes": [
            {
                "what": what,
                "from": value(before)["value"],
                "to": value(after)["value"],
            }
            for what, (before, after) in verdict["changes"].items()
        ],
    }


def _reason_of(found: Any) -> Why:
    """Return the reason in a verdict."""
    return found if isinstance(found, Why) else found.why


def _conditions(conditions: dict[str, Any]) -> dict[str, Any]:
    """Return what the conditions at the top say."""
    if conditions.get("skipped"):
        return {"skipped": True}
    return {
        "result": conditions["result"],
        "checked": [_condition(row) for row in conditions["checked"]],
    }


def _condition(row: dict[str, Any], path: str | None = None) -> dict[str, Any]:
    """Return one condition: what it says, and what it saw."""
    path = row.get("path", path)
    condition: dict[str, Any] = {"path": path, "condition": row["condition"]}
    for key in ("result", "skipped"):
        if key in row:
            condition[key] = row[key]
    for key in ("unknown", "error"):
        if key in row:
            condition[key] = reason(row[key])
    if errors := row.get("template_errors"):
        condition["template_errors"] = _reasons(errors[:_ERRORS])
    if parts := row.get("parts"):
        condition["parts"] = [
            _condition(part, f"{path}/conditions/{index}")
            for index, part in enumerate(parts)
        ]
    if saw := {key: row[key] for key in row if key not in _ABOUT_A_CONDITION}:
        condition["saw"] = value(saw)
    return condition


def _looked_at(assumed: Assumed, limits: set[str]) -> list[dict[str, Any]]:
    """Return what the walk read, with what it really is where that is pretended."""
    reads = assumed.reads
    if reads is None:
        return []
    if reads.more:
        limits.add("looked_at_cut")

    looked_at = []
    for read in reads.found.values():
        seen = dict(read)
        if "clock" in seen:
            seen["clock"] = _exactly(seen["clock"])
            if assumed.another_time:
                seen["now"] = _exactly(assumed.asked_at)
        if "since" in seen:
            seen["since"] = _exactly(seen["since"])
        if "value" in seen:
            seen |= value(seen["value"])
        if "entity_id" in seen and seen["entity_id"] in assumed.states:
            seen["pretended"] = True
            seen |= _of_now(assumed, seen)
        looked_at.append(seen)
    return looked_at


def _of_now(assumed: Assumed, seen: dict[str, Any]) -> dict[str, Any]:
    """Return what the home says of something that is pretended."""
    real = assumed.real(seen["entity_id"])
    if "attribute" not in seen:
        return {"now": real.state} if "value" in seen else {}
    if seen["attribute"] not in real.attributes:
        return {}
    return {"now": value(real.attributes[seen["attribute"]])["value"]}


def _triggers(validated: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the triggers there are to choose from."""
    triggers = []
    for index, trigger in enumerate(validated.get(CONF_TRIGGERS, [])[:_ENTITIES]):
        enabled = trigger.get(CONF_ENABLED, True)
        watched = trigger.get(ATTR_ENTITY_ID) or []
        triggers.append(
            {
                "index": index,
                "path": f"trigger/{index}",
                "platform": trigger.get(CONF_PLATFORM),
                "id": trigger.get(CONF_ID),
                "alias": trigger.get(CONF_ALIAS),
                # Null for a template: only setting it up tells.
                "enabled": enabled if isinstance(enabled, bool) else None,
                "watches": [watched]
                if isinstance(watched, str)
                else watched[:_ENTITIES],
            }
        )
    return triggers


def _fields(validated: dict[str, Any], given: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the fields a script takes, and which of them were filled in."""
    return [
        {
            "field": name,
            CONF_NAME: about.get(CONF_NAME),
            "required": about.get("required") is True,
            "given": name in given,
            "default": value(about.get(CONF_DEFAULT)),
            "selector": value(about.get(CONF_SELECTOR)),
        }
        for name, about in list((validated.get(CONF_FIELDS) or {}).items())[:_ENTITIES]
    ]


def _same_trigger(
    asked: dict[str, Any] | None, draft: dict[str, Any], saved: dict[str, Any]
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Return the trigger asked for as the saved version has it, or why not.

    One added above it gives it another number. So it is looked for as it is
    written, then by its ID, then by its number when it is of the same kind.
    """
    if asked is None or BY_HAND in asked:
        return asked, None

    wanted = draft[CONF_TRIGGERS][asked["index"]]
    there = saved.get(CONF_TRIGGERS, [])
    by_number = there[asked["index"] : asked["index"] + 1]
    for index in (
        *(index for index, trigger in enumerate(there) if trigger == wanted),
        *(
            index
            for index, trigger in enumerate(there)
            if CONF_ID in wanted and trigger.get(CONF_ID) == wanted[CONF_ID]
        ),
        *(
            asked["index"]
            for trigger in by_number
            if trigger.get(CONF_PLATFORM) == wanted.get(CONF_PLATFORM)
        ),
    ):
        return {**asked, "index": index}, None
    return None, reason(why("no_such_trigger_saved"))


def _entities(assumed: Assumed, answer: dict[str, Any]) -> dict[str, Any]:
    """Return the entities an answer names: what they are called, and are."""
    found: set[str] = set(assumed.states)
    # Only here: anywhere else it can be a name in the data of somebody.
    for trigger in answer["triggers"]:
        found.update(trigger["watches"])
    pending: list[Any] = [answer]
    while pending:
        part = pending.pop()
        if isinstance(part, list):
            pending.extend(part)
        elif isinstance(part, dict):
            pending.extend(part.values())
            named = [part.get(ATTR_ENTITY_ID), part.get("through")]
            found.update(entity_id for entity_id in named if isinstance(entity_id, str))

    entities: dict[str, Any] = {}
    for entity_id in sorted(found):
        if (state := assumed.real(entity_id)) is None:
            continue
        entity: dict[str, Any] = {CONF_NAME: state.name, "state": state.state}
        for key, attribute in (
            ("device_class", ATTR_DEVICE_CLASS),
            ("unit", ATTR_UNIT_OF_MEASUREMENT),
        ):
            if isinstance(said := state.attributes.get(attribute), str):
                entity[key] = said
        if (what := door(state)) is not None:
            entity["door"] = what
        entities[entity_id] = entity
    return entities
