"""Spook - Your homie. Why, and why not, as facts for the editor.

The editor asks what an agent asks with `why` and `why_not`, and looks at the
same records in the same way. Only, it words the answer itself, in the
language of who reads it. So these hold no sentences: kinds, IDs, moments,
states and the place of a step in its automation or script.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    ATTR_UNIT_OF_MEASUREMENT,
    CONF_ENABLED,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.recorder import get_instance
from homeassistant.util import dt as dt_util

from ..recorder_database.questions import recorder_can_answer
from .automations_in_window import (
    AutomationsInWindow,
    configured_triggers,
    stored_traces,
)
from .calls import as_list
from .investigation import (
    FROM_TRACE,
    Change,
    WhyError,
    acted_on,
    calls_before,
    name_of,
    read_trace,
    sources,
    steps_of,
)
from .trace_errors import safe_error_message
from .why import SAME_ROW, Why
from .words import make_finding, missed_by_trigger, platform_of, seen_in, shown

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from .automations_in_window import RecordedRun
    from .investigation import Context, Event, Run

# How long the editor waits for an answer. It gives up on a request itself
# after half a minute, and then hears nothing of what went wrong.
ANSWERS_WITHIN: Final = 20

DEFAULT_HOURS: Final = 24

# How far around a moment is looked for what an automation did then.
_AROUND: Final = timedelta(minutes=30)

# How much an answer holds. More says nothing a person still reads.
_FINDINGS: Final = 100
_LINKS: Final = 50
_TRIGGERS: Final = 50

# How many traces are read before anything else gets its turn.
_TRACES_AT_ONCE: Final = 10

# What the answers for an agent say in words, and what they give of a record
# that the editor has no use for.
_LEFT_OUT: Final = frozenset(
    {
        "context_id",
        "deduction",
        "detail",
        "explanation",
        "name",
        "reason",
        "result",
        "waits_for",
    }
)


def _exactly(moment: datetime) -> str:
    """Return a moment to the microsecond, to ask about that one again."""
    return dt_util.as_local(moment).isoformat()


def _facts(answer: JsonObjectType) -> JsonObjectType:
    """Return the facts of an answer for an agent, without its words."""
    return {key: value for key, value in answer.items() if key not in _LEFT_OUT}


def _run_id(facts: JsonObjectType) -> JsonObjectType:
    """Return facts with the ID of the run by itself, without its domain."""
    if (trace_id := facts.pop("trace_id", None)) is not None:
        facts["run_id"] = str(trace_id).partition(":")[2]
    return facts


def _entities(hass: HomeAssistant, answer: Any) -> JsonObjectType:
    """Return the entities an answer names: what they are called, and are."""
    found: set[str] = set()
    pending = [answer]
    while pending:
        part = pending.pop()
        if isinstance(part, list):
            pending.extend(part)
        elif isinstance(part, dict):
            pending.extend(part.values())
            found.update(
                entity_id
                for entity_id in as_list(part.get(ATTR_ENTITY_ID))
                if isinstance(entity_id, str)
            )

    entities: JsonObjectType = {}
    for entity_id in sorted(found):
        entity: JsonObjectType = {"name": name_of(hass, entity_id)}
        if (state := hass.states.get(entity_id)) is not None:
            entity["state"] = state.state
            for key, attribute in (
                ("device_class", ATTR_DEVICE_CLASS),
                ("unit", ATTR_UNIT_OF_MEASUREMENT),
            ):
                if isinstance(value := state.attributes.get(attribute), str):
                    entity[key] = value
        entities[entity_id] = entity
    return entities


def _keep_days(hass: HomeAssistant) -> int | None:
    """Return how many days the recorder keeps, None without one."""
    return get_instance(hass).keep_days if recorder_can_answer(hass) else None


def _left_out(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether somebody told the recorder to leave an entity out."""
    if not recorder_can_answer(hass):
        return False
    keeps = get_instance(hass).entity_filter
    return keeps is not None and not keeps(entity_id)


def _has_device(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an entity is of a device, which can act by itself."""
    entry = er.async_get(hass).async_get(entity_id)
    return entry is not None and entry.device_id is not None


class _EditorWhy(Why):
    """Follows a change back, and tells it in facts."""

    @override
    def _change_link(self, change: Change) -> JsonObjectType:
        """Return a state change as a link in the chain."""
        link = _facts(super()._change_link(change))
        return {**link, "when": _exactly(change.when)}

    @override
    def _run_link(self, run: Run, change: Change) -> JsonObjectType:
        """Return a run as a link: where it acted, and what started it."""
        link: JsonObjectType = {
            "step": run.domain,
            "when": _exactly(run.when),
            ATTR_ENTITY_ID: run.entity_id,
            "rests_on": sources(run.found_in),
        }
        if run.entity_id is None:
            # Gone since it ran. What it was called then is all that is left.
            link["called"] = run.name
        elif entry := er.async_get(self.hass).async_get(run.entity_id):
            link["item_id"] = entry.unique_id
        if FROM_TRACE in run.found_in and run.run_id:
            link["run_id"] = run.run_id

        link.update(self._what_it_did(run, change))
        if run.domain == AUTOMATION_DOMAIN and (trigger := _trigger_of_run(run)):
            link["trigger"] = trigger
        return link

    def _what_it_did(self, run: Run, change: Change) -> JsonObjectType:
        """Return the action of a run that made a change, and where it is."""
        if (acted := acted_on(self.hass, run, change, self.traces)) is not None:
            action, path = acted
            # A script it started did it: then the step that started the
            # script is the one in this automation.
            return {"action": action, "at_step": path.partition(" > ")[0]}
        if (calls := len(calls_before(self.hass, run, change, self.traces))) > 1:
            return {"calls": calls}

        # Not on the entity itself, but on a group or a scene it is in.
        for state in self.hass.states.async_all():
            members = state.attributes.get(ATTR_ENTITY_ID)
            if (
                not isinstance(members, (list, tuple))
                or change.entity_id not in members
            ):
                continue
            through = replace(change, entity_id=state.entity_id)
            if (acted := acted_on(self.hass, run, through, self.traces)) is None:
                continue
            action, path = acted
            return {
                "action": action,
                "at_step": path.partition(" > ")[0],
                "through": {ATTR_ENTITY_ID: state.entity_id},
            }
        return {}

    @override
    def _cause_link(self, cause: Change | Event) -> JsonObjectType:
        """Return a cause as a link in the chain."""
        return {**super()._cause_link(cause), "when": _exactly(cause.when)}

    @staticmethod
    @override
    def _trigger_end(run: Run) -> JsonObjectType:
        """Return the end of a chain at an automation that started on its own."""
        return {
            "kind": "trigger",
            ATTR_ENTITY_ID: run.entity_id,
            "rests_on": sources(run.found_in),
        }

    @override
    async def _person_end(self, context: Context, user_id: str) -> JsonObjectType:
        """Return the end of a chain at the user who asked, by their name."""
        end = await super()._person_end(context, user_id)
        user, person = end["user"], end["person"]
        return {
            "kind": "person",
            "called": user["name"] if person is None else person["name"],
            "system": bool(user["system_generated"]),
            "rests_on": end["rests_on"],
        }


def _trigger_of_run(run: Run) -> JsonObjectType | None:
    """Return which trigger started a run, as far as its trace says."""
    trigger = run.trigger or {}
    path = next(
        (
            str(step["path"])
            for step in run.steps
            if str(step.get("path", "")).startswith("trigger/")
        ),
        None,
    )
    if path is None:
        return None
    facts: JsonObjectType = {"path": path, "platform": trigger.get("platform")}
    if isinstance(entity_id := trigger.get(ATTR_ENTITY_ID), str):
        facts[ATTR_ENTITY_ID] = entity_id
    return facts


async def async_editor_why(
    hass: HomeAssistant, entity_id: str, when: datetime | None
) -> JsonObjectType:
    """Return why an entity is what it is, or was at a moment, in facts."""
    why = _EditorWhy(hass)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "asked_at": _exactly(dt_util.utcnow()),
        "keep_days": _keep_days(hass),
        "left_out": _left_out(hass, entity_id),
    }
    try:
        async with asyncio.timeout(ANSWERS_WITHIN):
            await why.async_start()
            # A moment from an answer is rounded, and the change it is of can
            # be a hair later on record.
            change = await why.async_first_change(
                entity_id, None if when is None else when + SAME_ROW
            )
            chain, end = await why.async_follow(change)
    except WhyError as err:
        answer["problem"] = err.reason
    except TimeoutError:
        answer["problem"] = "too_slow"
    else:
        # The oldest links are the ones that tell where it came from.
        if len(chain) > _LINKS:
            chain = [chain[0], *chain[1 - _LINKS :]]
            why.limits.append("links_cut")
        answer["chain"] = chain
        answer["end"] = _facts(end)
        if end["kind"] == "device":
            answer["end"]["has_device"] = _has_device(hass, end[ATTR_ENTITY_ID])

    answer["limits"] = why.limits
    answer["entities"] = _entities(hass, answer)
    return answer


class _EditorWhyNot(AutomationsInWindow):
    """Looks at one automation for itself, whatever it acts on."""

    @override
    def triggers_of(self, automation: Any) -> list[dict[str, Any]]:
        """Return the triggers, counted the way Home Assistant counts them.

        It takes the triggers out of a group of them, one level deep.
        """
        return [
            trigger
            for written in configured_triggers(automation)
            for trigger in (
                as_list(written["triggers"])
                if set(written) == {"triggers"}
                else [written]
            )
            if isinstance(trigger, dict)
        ]

    @override
    def _from_trace(
        self, extended: dict[str, Any], *, not_triggered: bool
    ) -> JsonObjectType:
        """Return what one stored run says, with what it saw."""
        found = super()._from_trace(extended, not_triggered=not_triggered)
        steps = steps_of(extended)

        if found["finding"] == "condition_said_no":
            return {**found, **_condition_that_failed(extended, steps)}
        if found["finding"] == "error" and (error := extended.get("error")):
            return {**found, "error": safe_error_message(str(error))}
        return found

    @override
    def _ran(
        self,
        steps: list[dict[str, Any]],
        when: str,
        trace_id: str,
        execution: str | None,
        config: Any,
    ) -> JsonObjectType:
        """Return that it ran, and the condition its actions stopped at."""
        return make_finding(
            "ran",
            "It ran.",
            {FROM_TRACE},
            when=when,
            ended=execution,
            at_step=_stopped_at(steps) if execution == "aborted" else None,
            trace_id=trace_id,
        )

    @override
    def _ran_without_trace(self, runs: list[RecordedRun]) -> JsonObjectType:
        """Return the runs only the recorder saw, and the last of them."""
        return {
            **super()._ran_without_trace(runs),
            "runs": len(runs),
            "when": _exactly(runs[-1].when),
        }

    @override
    def _never_triggered(
        self, automation: Any, runs: list[RecordedRun] | None, *, covered: bool
    ) -> list[JsonObjectType]:
        """Return each trigger, where it is, and what it watched did."""
        [found] = super()._never_triggered(automation, runs, covered=covered)
        found.pop("watched", None)
        triggers = self.triggers_of(automation)
        found["triggers"] = [
            {
                **shown(trigger),
                "platform": platform_of(trigger),
                "path": f"trigger/{index}",
                "enabled": trigger.get(CONF_ENABLED) is not False,
                "watched": self._watched(trigger),
            }
            for index, trigger in enumerate(triggers[:_TRIGGERS])
        ]
        if len(triggers) > _TRIGGERS:
            self.limits.append("triggers_cut")
        return [found]

    @override
    def _watched(self, trigger: dict[str, Any]) -> list[JsonObjectType]:
        """Return what each watched entity did, and what it never did."""
        summaries: list[JsonObjectType] = []
        for summary in super()._watched(trigger):
            history = self.histories[summary[ATTR_ENTITY_ID]]
            # Without a state before it, the first one is where it started.
            if history.before is None and summary["changes"]:
                summary["changes"] -= 1

            missed = missed_by_trigger(
                trigger,
                history.before,
                [state for _when, state in history.distinct_changes()],
                complete=history.complete,
            )
            if missed is not None:
                summary["missed"] = missed
            summaries.append(_facts(summary))

        if platform_of(trigger) not in ("state", "numeric_state"):
            return summaries
        return [
            *summaries,
            *(
                {ATTR_ENTITY_ID: entity_id, "not_on_record": True}
                for entity_id in as_list(trigger.get(ATTR_ENTITY_ID))
                if entity_id not in self.histories
            ),
        ]


def _said_no(steps: list[dict[str, Any]]) -> set[str]:
    """Return where in a trace something said no."""
    return {
        str(step.get("path"))
        for step in steps
        if (step.get("result") or {}).get("result") is False
    }


def _stopped_at(steps: list[dict[str, Any]]) -> str | None:
    """Return the condition in the actions a run stopped at, if one did.

    It is the last thing a run does then. A condition leaves what it saw of
    each entity as steps below its own, so it is the first one down the path.
    """
    if not steps:
        return None
    said_no = _said_no(steps)
    parts = str(steps[-1].get("path", "")).split("/")
    return next(
        (
            path
            for length in range(2, len(parts) + 1)
            if (path := "/".join(parts[:length])) in said_no
        ),
        None,
    )


def _condition_that_failed(
    extended: dict[str, Any], steps: list[dict[str, Any]]
) -> JsonObjectType:
    """Return the condition that said no, the innermost one that can be told.

    An `and` says no because of one of its own conditions, and that is the
    one to look at. In an `or` they all said no, and in a `not` one said yes.
    """
    said_no = _said_no(steps)
    config = extended.get("config") or {}
    conditions = as_list(config.get("conditions", config.get("condition")))
    path, facts = "condition", None
    while (
        failed := next(
            (
                (index, condition)
                for index, condition in enumerate(conditions)
                if f"{path}/{index}" in said_no
            ),
            None,
        )
    ) is not None:
        index, condition = failed
        path = f"{path}/{index}"
        facts = {"at_step": path, "condition": shown(condition)}
        if (seen := seen_in(condition, steps, path)) is not None:
            facts["seen"] = seen
        if not isinstance(condition, dict) or condition.get("condition") != "and":
            break
        conditions = as_list(condition.get("conditions"))
        path = f"{path}/conditions"
    return facts or {}


def _moment_of(finding: JsonObjectType) -> float:
    """Return when a finding is about, to put the newest first."""
    moment = dt_util.parse_datetime(str(finding.get("when", finding.get("end"))))
    return 0 if moment is None else moment.timestamp()


def _loaded_automation(hass: HomeAssistant, entity_id: str) -> Any:
    """Return an automation Home Assistant has loaded, None when it has not."""
    if (component := hass.data.get(DATA_INSTANCES, {}).get(AUTOMATION_DOMAIN)) is None:
        return None
    return component.get_entity(entity_id)


def moment_argument(value: Any) -> datetime:
    """Return a moment the editor gave, in the time of the home without an offset."""
    if not isinstance(value, str) or (moment := dt_util.parse_datetime(value)) is None:
        msg = "expected a moment"
        raise vol.Invalid(msg)
    return dt_util.as_utc(moment)


def _window(hours: int, at: datetime | None) -> tuple[datetime, datetime]:
    """Return the window to look in: the last hours, or around a moment."""
    now = dt_util.utcnow()
    if at is None:
        return now - timedelta(hours=hours), now
    return at - _AROUND, min(at + _AROUND, now)


async def async_editor_why_not(
    hass: HomeAssistant,
    entity_id: str,
    *,
    hours: int = DEFAULT_HOURS,
    at: datetime | None = None,
) -> JsonObjectType:
    """Return why one automation did not run in a window, in facts."""
    start, end = _window(hours, at)
    why_not = _EditorWhyNot(hass, start, end)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "asked_at": _exactly(dt_util.utcnow()),
        "keep_days": _keep_days(hass),
        "left_out": _left_out(hass, entity_id),
    }
    try:
        async with asyncio.timeout(ANSWERS_WITHIN):
            answer.update(await _async_one_automation(why_not, entity_id))
    except WhyError as err:
        answer["problem"] = err.reason
    except TimeoutError:
        answer["problem"] = "too_slow"

    answer["window"] = {"start": _exactly(why_not.start), "end": _exactly(end)}
    answer["limits"] = why_not.limits
    answer["entities"] = _entities(hass, answer)
    return answer


async def _async_one_automation(
    why_not: _EditorWhyNot, entity_id: str
) -> JsonObjectType:
    """Return what one automation did in the window, the newest first."""
    if why_not.start >= why_not.end:
        msg = "The window has not begun yet."
        raise WhyError(msg, "no_window")
    if (automation := _loaded_automation(why_not.hass, entity_id)) is None:
        msg = "Home Assistant has not loaded this automation."
        raise WhyError(msg, "not_loaded")

    why_not.keep_to_what_is_kept()
    await why_not.async_read([automation])

    traces = []
    for index, trace in enumerate(why_not.traces_of(automation)):
        if index and index % _TRACES_AT_ONCE == 0:
            await asyncio.sleep(0)
        traces.append(read_trace(trace))

    row = why_not.analyze_traces(automation, traces)
    findings = sorted(
        (_run_id(_facts(found)) for found in row["findings"]),
        key=_moment_of,
        reverse=True,
    )
    if len(findings) > _FINDINGS:
        findings = findings[:_FINDINGS]
        why_not.limits.append("findings_cut")

    config = getattr(automation, "raw_config", None) or {}
    return {
        "item_id": automation.unique_id,
        "mode": config.get("mode", "single"),
        "stored_traces": stored_traces(automation),
        "runs": row["runs_in_window"],
        "runs_incomplete": "runs_incomplete" in row,
        "findings": findings,
    }
