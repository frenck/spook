"""Spook - Your homie. Why something happened.

The logbook reads one step of the context of a change to say "triggered by"
or "changed by". This reads it all the way back, and says where each step
came from: the state now, the recorder, or a trace of an automation or script.

What is not on record is not made up. A step the records do not reach says
so, and the chain stops there.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import (
    DOMAIN as AUTOMATION_DOMAIN,
    EVENT_AUTOMATION_TRIGGERED,
)
from homeassistant.components.script import (
    DOMAIN as SCRIPT_DOMAIN,
    EVENT_SCRIPT_STARTED,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_RESTORED,
    EVENT_CALL_SERVICE,
    EVENT_HOMEASSISTANT_START,
    EVENT_HOMEASSISTANT_STARTED,
    STATE_UNAVAILABLE,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from ..llm_tools.people import person_of_user
from .arguments import as_time, spoken_time
from .investigation import (
    FROM_LIVE_STATE,
    FROM_RECORDER_EVENT,
    FROM_RECORDER_STATE,
    FROM_TRACE,
    MAX_DEPTH,
    SAME_WRITE,
    Change,
    Context,
    Event,
    Facts,
    Investigation,
    Recorded,
    Run,
    WhyError,
    acted_on,
    calls_before,
    change_from_state,
    change_from_trigger,
    event_from_trigger,
    name_of,
    read_change,
    read_contexts,
    read_reload_around,
    read_removed_before,
    read_start_of,
    record_of,
    run_from_trace,
    sources,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# How much later than a change a run may start and still be its cause. The
# trace starts before the action runs, but the clocks of the recorder and of
# a trace are read at slightly different moments.
_RUN_SLACK: Final = timedelta(seconds=1)

# How far apart the moments of one row may read, as a datetime and as the
# float the recorder stores. A removal and the state that follows it can be
# well under a millisecond apart.
SAME_ROW: Final = timedelta(microseconds=10)

# The events of Home Assistant itself that a context can start with.
_STARTING: Final = frozenset({EVENT_HOMEASSISTANT_START, EVENT_HOMEASSISTANT_STARTED})

# Runs are told apart from the events that started them.
_RUN_EVENTS: Final = {
    EVENT_AUTOMATION_TRIGGERED: AUTOMATION_DOMAIN,
    EVENT_SCRIPT_STARTED: SCRIPT_DOMAIN,
}

DEVICE_ITSELF: Final = (
    "The change came in with a context of its own and no user: the device "
    "itself, or somebody at the device. Home Assistant cannot tell these apart."
)

NOT_LOADED: Final = (
    "Home Assistant marked it unavailable itself, as restored: the entity is "
    "registered, but what provides it is not loaded, like while its "
    "integration is reloaded, unloaded or not set up yet."
)

SET_UP_AGAIN: Final = (
    "It is the first state after the entity was added again, like after a "
    "reload of its integration: right before it, Home Assistant held no "
    "state of it at all. Whether the value came from the device or was "
    "restored from before, Home Assistant does not record."
)

SET_UP_AT_START: Final = (
    "It is the first state of the entity after Home Assistant restarted: it "
    "was set up while Home Assistant started. Whether the value came from the "
    "device or was restored from before the restart, Home Assistant does not "
    "record."
)

BACK_FROM_UNAVAILABLE: Final = (
    "It came back from unavailable, in a context of its own and without a "
    "user: the device reconnecting, or its integration being set up again, "
    "like after a reload or a restart. Home Assistant writes both the same "
    "way, and the recorder does not keep the mark that tells them apart."
)


class Why(Investigation):
    """Follows a change back to where it came from."""

    async def async_first_change(self, entity_id: str, when: datetime | None) -> Change:
        """Return the change to explain: the last one, or the one at a moment."""
        state = self.hass.states.get(entity_id)

        if when is None and state is not None:
            if state.last_updated == state.last_changed:
                return change_from_state(state, FROM_LIVE_STATE)

            # Attributes changed since the state did, and the context of the
            # state now is of that later write.
            if (
                change := await self.async_ask(
                    read_change, entity_id, state.last_changed_timestamp + 0.001
                )
            ) is not None:
                return change
            self.note(
                "attributes_only",
                "An attribute changed after the state did, and without the "
                "recorder the state change itself cannot be read. What is "
                "explained here is that later attribute change.",
            )
            return change_from_state(state, FROM_LIVE_STATE, attributes_only=True)

        moment = when or dt_util.utcnow()
        if (
            state is not None
            and when is not None
            and state.last_changed <= when
            and state.last_updated == state.last_changed
        ):
            return change_from_state(state, FROM_LIVE_STATE)

        if (
            change := await self.async_ask(read_change, entity_id, moment.timestamp())
        ) is not None:
            return change

        if state is None and not self.recorder:
            msg = (
                f"{entity_id} has no state now, and without the recorder "
                "there is no earlier one to read."
            )
            raise WhyError(msg, "no_state")
        if not self.recorder:
            msg = (
                f"Without the recorder, only the last change of {entity_id} "
                "can be explained, and that is after the moment asked about."
            )
            raise WhyError(msg, "only_the_last_change")
        msg = (
            f"The recorder has no state change of {entity_id} at or before "
            f"{as_time(moment)}. It keeps {self.keep_days} days, and what it "
            "does not keep cannot be explained."
        )
        raise WhyError(msg, "not_on_record")

    async def async_facts(self, context: Context, hint: Any = None) -> Facts:
        """Gather what the recorder, the states and the traces hold of a context."""
        facts = Facts(context)
        recorded = (await self.async_ask(read_contexts, [context.id]) or {}).get(
            context.id, Recorded()
        )

        for change in recorded.changes:
            context.learn(
                change.context.parent_id, change.context.user_id, FROM_RECORDER_STATE
            )
            facts.changes.append(change)
        for event in recorded.events:
            context.learn(
                event.context.parent_id, event.context.user_id, FROM_RECORDER_EVENT
            )
            facts.events.append(event)

        # A change too fresh for the recorder to have written yet, or one
        # without a recorder, is still in the states.
        for state in self.hass.states.async_all():
            if state.context.id != context.id:
                continue
            context.learn(
                state.context.parent_id, state.context.user_id, FROM_LIVE_STATE
            )
            self._merge_change(facts, change_from_state(state, FROM_LIVE_STATE))

        # What the trigger of the automation after it said about it.
        # Or the change asked about itself, which says where it was read.
        if isinstance(hint, (Change, Event)) and hint.context.id == context.id:
            for source in hint.found_in:
                context.learn(hint.context.parent_id, hint.context.user_id, source)
            if isinstance(hint, Change):
                self._merge_change(facts, hint)
            elif not any(event.event_type == hint.event_type for event in facts.events):
                facts.events.insert(0, hint)

        facts.runs = self._runs(context, facts.events)
        return facts

    @staticmethod
    def _merge_change(facts: Facts, change: Change) -> None:
        """Add a change, or what this record adds to one already known."""
        known, undecided = record_of(facts.changes, change)
        if undecided:
            # Not merged, and not added as a write of its own either: then
            # it would match itself, and nobody would hear it is unclear.
            facts.undecided.append(change)
            return
        if known is None:
            facts.changes.append(change)
            return
        known.found_in |= change.found_in
        if not known.old_known and change.old_known:
            known.old, known.old_known = change.old, True

    def _runs(self, context: Context, events: list[Event]) -> list[Run]:
        """Return the automation and script runs in a context, oldest first.

        From the stored traces, and from the events that announced them. One
        run in both is one run, matched by its run ID.
        """
        runs: list[Run] = []
        for key, traces in self.traces.items():
            for trace in traces:
                if trace.context.id != context.id or trace.not_triggered:
                    continue
                context.learn(
                    trace.context.parent_id, trace.context.user_id, FROM_TRACE
                )
                runs.append(run_from_trace(self.hass, key, trace))

        for event in events:
            if (domain := _RUN_EVENTS.get(event.event_type)) is None:
                continue
            run_id = event.data.get("run_id")
            entity_id = event.data.get(ATTR_ENTITY_ID)
            if matched := next(
                (
                    run
                    for run in runs
                    if (run_id is not None and run.run_id == run_id)
                    or (run_id is None and run.entity_id == entity_id)
                ),
                None,
            ):
                matched.found_in.add(FROM_RECORDER_EVENT)
                continue
            runs.append(
                Run(
                    domain=domain,
                    entity_id=entity_id,
                    name=event.data.get("name"),
                    when=event.when,
                    run_id=run_id,
                    trigger_description=event.data.get("source"),
                    found_in={FROM_RECORDER_EVENT},
                )
            )

        runs.sort(key=lambda run: run.when)
        return runs

    async def async_follow(
        self, change: Change
    ) -> tuple[list[JsonObjectType], JsonObjectType]:
        """Follow a change back. Returns the chain and where it ended."""
        chain: list[JsonObjectType] = []
        current = change
        context = change.context
        hint: Any = change
        seen: set[str] = set()

        for depth in range(MAX_DEPTH + 1):
            if context.id in seen:
                return chain, {
                    "kind": "loop",
                    "explanation": (
                        "The chain points back at a step it already passed, "
                        "so it stops here."
                    ),
                }
            seen.add(context.id)

            facts = await self.async_facts(context, hint)
            if depth and not facts.anything:
                return chain, self._gone(context.id)

            # The change itself, or what in this context set the next off.
            if depth == 0:
                current = self._enriched(facts, change)
                chain.append(self._change_link(current))
            elif (cause := self._cause(facts, hint)) is not None:
                chain.append(self._cause_link(cause))
                if isinstance(cause, Change):
                    current = cause

            runs = self._causal_runs(
                [run for run in facts.runs if run.when <= current.when + _RUN_SLACK],
                current,
            )
            chain.extend(self._run_link(run, current) for run in reversed(runs))

            end, hint, parent_id = await self._end_or_parent(
                facts, current, runs[0] if runs else None, chain
            )
            if end is not None:
                return chain, end
            context = Context(parent_id)

        return chain, {
            "kind": "depth_limit",
            "explanation": (
                f"The chain goes on, but Spook stops after {MAX_DEPTH} steps back."
            ),
        }

    async def _end_or_parent(
        self,
        facts: Facts,
        current: Change,
        starter: Run | None,
        chain: list[JsonObjectType],
    ) -> tuple[JsonObjectType | None, Any, str]:
        """Return where the chain ends, or what to look for in the context before.

        An automation starts a context of its own, with the context of what
        triggered it as its parent. A script runs in the context it was
        started in, so the oldest run in a context is the one that matters.
        """
        context = facts.context
        hint: Any = None

        if starter is not None and starter.domain == AUTOMATION_DOMAIN:
            if context.parent_id is None:
                return self._trigger_end(starter), None, ""
            if starter.trigger is not None:
                hint = change_from_trigger(starter.trigger) or event_from_trigger(
                    starter.trigger
                )
        elif context.user_id is not None:
            return await self._person_end(context, context.user_id), None, ""
        elif context.parent_id is None:
            return await self._fresh_end(facts, current, starter, chain), None, ""

        return None, hint, str(context.parent_id)

    def _causal_runs(self, runs: list[Run], change: Change) -> list[Run]:
        """Return the runs in a context that led to the change, oldest first.

        A context is shared by everything one automation run starts: two
        scripts it calls run in the same one. Only the run that called an
        action on the entity, the runs that started it, and the run that
        started the context are kept. When no trace tells which run acted,
        all of them stay: there is nothing to tell them apart by.
        """
        acting = {
            run.run_id
            for run in runs
            if calls_before(self.hass, run, change, self.traces)
        }
        if not acting:
            return runs

        # The runs that started these, through the child runs their steps
        # point at, until no new one turns up.
        while added := {
            run.run_id
            for run in runs
            if run.run_id not in acting
            and any(
                isinstance(child := step.get("child_id"), dict)
                and child.get("run_id") in acting
                for step in run.steps
            )
        }:
            acting |= added

        return [
            run for index, run in enumerate(runs) if not index or run.run_id in acting
        ]

    def _cause_link(self, cause: Change | Event) -> JsonObjectType:
        """Return a cause as a link in the chain."""
        if isinstance(cause, Change):
            return self._change_link(cause)
        return self._event_link(cause)

    def _enriched(self, facts: Facts, change: Change) -> Change:
        """Return the change, with what the records of its context add."""
        if change.attributes_only:
            return change
        known, undecided = record_of(facts.changes, change)
        if undecided or change in facts.undecided:
            self.note(
                "written_twice",
                f"{change.entity_id} was written more than once within a "
                "millisecond, and the records do not tell which write this is.",
            )
        return change if undecided or change in facts.undecided else known or change

    @staticmethod
    def _cause(facts: Facts, hint: Any) -> Change | Event | None:
        """Return what in a context set off the step after it.

        The entity or event a trigger names comes first. Otherwise an action
        somebody called, then the first change.
        """
        if isinstance(hint, Change):
            # The write the trigger fired on, or the trigger's own record of
            # it: never an earlier write of the same entity.
            known, _undecided = record_of(facts.changes, hint)
            return known or hint
        if isinstance(hint, Event):
            # The event the trigger fired on: a context can hold several of
            # one type, so the moment counts too. Not on record, the trigger's
            # own record of it stays.
            return next(
                (
                    event
                    for event in facts.events
                    if event.event_type == hint.event_type
                    and abs(event.when - hint.when) <= SAME_WRITE
                ),
                hint,
            )
        for event in facts.events:
            if event.event_type not in _RUN_EVENTS:
                return event
        return next(iter(facts.causes()), None)

    def _gone(self, context_id: str) -> JsonObjectType:
        """Return the end of a chain whose next step is not on record anymore."""
        if self.recorder:
            explanation = (
                "What came before is not on record anymore. The recorder keeps "
                f"{self.keep_days} days, and traces keep only the last runs of "
                "each automation and script."
            )
        else:
            explanation = (
                "What came before is not on record: without the recorder, only "
                "the state now and the stored traces were read, and these do "
                "not reach it."
            )
        return {
            "kind": "records_gone",
            "context_id": context_id,
            "explanation": explanation,
        }

    def _change_link(self, change: Change) -> JsonObjectType:
        """Return a state change as a link in the chain."""
        link: JsonObjectType = {
            "step": "attribute_change" if change.attributes_only else "state_change",
            "when": as_time(change.when),
            ATTR_ENTITY_ID: change.entity_id,
            "name": name_of(self.hass, change.entity_id),
        }
        if change.old_known:
            link["from"] = change.old
        link["to"] = change.to
        link["rests_on"] = sources(change.found_in)
        return link

    @staticmethod
    def _event_link(event: Event) -> JsonObjectType:
        """Return an event as a link in the chain."""
        if event.event_type == EVENT_CALL_SERVICE:
            return {
                "step": "action_call",
                "when": as_time(event.when),
                "action": f"{event.data.get('domain')}.{event.data.get('service')}",
                "rests_on": sources(event.found_in),
            }
        return {
            "step": "event",
            "when": as_time(event.when),
            "event_type": event.event_type,
            "rests_on": sources(event.found_in),
        }

    def _run_link(self, run: Run, change: Change) -> JsonObjectType:
        """Return a run of an automation or script as a link in the chain."""
        link: JsonObjectType = {
            "step": run.domain,
            "when": as_time(run.when),
            ATTR_ENTITY_ID: run.entity_id,
            "name": run.name,
        }
        if run.domain == AUTOMATION_DOMAIN and run.trigger_description:
            link["trigger"] = run.trigger_description
        if (acted := acted_on(self.hass, run, change, self.traces)) is not None:
            link["called"], link["at_step"] = acted
        elif len(calls := calls_before(self.hass, run, change, self.traces)) > 1:
            link["calls_on_it"] = len(calls)
            link["note"] = (
                f"One of {len(calls)} calls in this run made the change; the "
                "trace does not tell which."
            )
        if FROM_TRACE in run.found_in and run.run_id:
            # The form trace__get_trace of Home Assistant takes. A full run
            # ID is the longest suffix there is, so it always finds it.
            link["trace_id"] = f"{run.domain}:{run.run_id}"
        link["rests_on"] = sources(run.found_in)
        return link

    @staticmethod
    def _trigger_end(run: Run) -> JsonObjectType:
        """Return the end of a chain at an automation that started on its own."""
        trigger = run.trigger or {}
        end: JsonObjectType = {
            "kind": "trigger",
            ATTR_ENTITY_ID: run.entity_id,
            "name": run.name,
            "trigger": run.trigger_description,
        }
        if platform := trigger.get("platform"):
            end["platform"] = platform
        end["explanation"] = (
            f"The automation started on a trigger of its own, not on anything "
            f"recorded before it: {run.trigger_description or 'its trigger'}."
        )
        end["rests_on"] = sources(run.found_in)
        return end

    async def _person_end(self, context: Context, user_id: str) -> JsonObjectType:
        """Return the end of a chain at the user who asked."""
        user = await self.hass.auth.async_get_user(user_id)
        person = person_of_user(self.hass, user_id)
        end: JsonObjectType = {
            "kind": "person",
            "user": {
                "user_id": user_id,
                "name": None if user is None else user.name,
                "system_generated": None if user is None else user.system_generated,
            },
            "person": (
                None
                if person is None
                else {ATTR_ENTITY_ID: person.entity_id, "name": person.name}
            ),
        }
        if user is None:
            explanation = "A user asked for it, one that does not exist anymore."
        elif user.system_generated:
            explanation = (
                f"Asked for by {user.name}, a user Home Assistant made for "
                "itself, not a person."
            )
        elif person is None:
            explanation = (
                f"Asked for by the user {user.name}, who is not linked to a person."
            )
        elif person.name == user.name:
            explanation = f"Asked for by {person.name}."
        else:
            explanation = f"Asked for by {person.name}, signed in as {user.name}."
        end["explanation"] = explanation
        end["rests_on"] = sources(context.found_in)
        return end

    async def _fresh_end(
        self,
        facts: Facts,
        change: Change,
        starter: Run | None,
        chain: list[JsonObjectType],
    ) -> JsonObjectType:
        """Return the end of a chain at a context that came from nowhere.

        No user and no parent. That is Home Assistant starting, an action
        something not signed in called, the entity being loaded, or what the
        device reported itself.
        """
        if event := next(
            (event for event in facts.events if event.event_type in _STARTING), None
        ):
            return self._started_end(event.when, event.found_in)

        if starter is not None or any(
            event.event_type == EVENT_CALL_SERVICE for event in facts.events
        ):
            return {
                "kind": "integration",
                "explanation": (
                    "An action was called without a user and without anything "
                    "on record before it: an integration, or something else "
                    "that is not signed in. Home Assistant does not record what."
                ),
                "rests_on": sources(facts.context.found_in),
            }

        # Something like a template entity writes in the context of what it
        # follows. Then the first change in the context is the device's.
        first = next(iter(facts.causes()), change)
        if first.entity_id != change.entity_id and first.when <= change.when:
            chain.append({**self._change_link(first), "step": "same_moment"})
            change = first

        if not change.old_known and (
            started := await self.async_ask(read_start_of, change.when.timestamp())
        ):
            return self._started_end(
                dt_util.utc_from_timestamp(started),
                {FROM_RECORDER_EVENT},
                SET_UP_AT_START,
            )

        if (set_up := await self._set_up_end(facts, change)) is not None:
            return set_up

        return {
            "kind": "device",
            ATTR_ENTITY_ID: change.entity_id,
            "explanation": DEVICE_ITSELF,
            "rests_on": sources(facts.context.found_in),
        }

    async def _set_up_end(self, facts: Facts, change: Change) -> JsonObjectType | None:
        """Return the end of a chain at the entity being loaded, if it was.

        Home Assistant writes a state of its own for a registered entity
        whose integration is not loaded: unavailable, marked as restored.
        For an entity without a registry entry, it removes the state. The
        first state after that is the entity's own again, in a fresh context,
        the same as what a device reports. Only what came before tells.
        """
        state = self.hass.states.get(change.entity_id)
        if (
            state is not None
            and state.last_updated == change.when
            and state.state == STATE_UNAVAILABLE
            and state.attributes.get(ATTR_RESTORED) is True
        ):
            return {
                "kind": "not_loaded",
                ATTR_ENTITY_ID: change.entity_id,
                "explanation": NOT_LOADED,
                "rests_on": [FROM_LIVE_STATE],
            }

        # The recorder links a state to the one before it, never to a
        # removal: a change from a known state came after something else,
        # however close the removal is.
        if change.old is None and (
            removed := await self.async_ask(
                read_removed_before,
                change.entity_id,
                change.when.timestamp() - SAME_ROW.total_seconds(),
            )
        ):
            if reloaded := await self._reload_end(change):
                return {**reloaded, "removed": as_time(removed)}
            return {
                "kind": "set_up_again",
                ATTR_ENTITY_ID: change.entity_id,
                "removed": as_time(removed),
                "explanation": SET_UP_AGAIN,
                "rests_on": sources(facts.context.found_in, {FROM_RECORDER_STATE}),
            }

        # The recorder leaves out the mark of the placeholder, so after the
        # fact a reload and a device that reconnects look the same. Unless
        # a reload is on record right then.
        if change.old_known and change.old == STATE_UNAVAILABLE:
            if reloaded := await self._reload_end(change):
                return reloaded
            return {
                "kind": "back_from_unavailable",
                ATTR_ENTITY_ID: change.entity_id,
                "explanation": BACK_FROM_UNAVAILABLE,
                "rests_on": sources(facts.context.found_in, change.found_in),
            }

        return None

    async def _reload_end(self, change: Change) -> JsonObjectType | None:
        """Return the end of a chain at a reload, if one is on record right then."""
        entry = er.async_get(self.hass).async_get(change.entity_id)
        reload = await self.async_ask(
            read_reload_around, change.entity_id, entry, change.when.timestamp()
        )
        if reload is None:
            return None
        return {
            "kind": "reload",
            ATTR_ENTITY_ID: change.entity_id,
            "reload": reload.what,
            "when": as_time(reload.when),
            "explanation": (
                f"A reload is on record right around it, {reload.what} "
                f"{spoken_time(reload.when)}, and a reload sets the entities "
                "it covers up again, which writes a state like this one. "
                "Whether the value came from the device or was restored from "
                "before, Home Assistant does not record."
            ),
            "rests_on": [FROM_RECORDER_EVENT],
        }

    @staticmethod
    def _started_end(
        when: datetime,
        found_in: set[str],
        explanation: str = "It came with Home Assistant starting.",
    ) -> JsonObjectType:
        """Return the end of a chain at Home Assistant starting."""
        return {
            "kind": "home_assistant_started",
            "when": as_time(when),
            "explanation": explanation,
            "rests_on": sources(found_in),
        }


def _summary(chain: list[JsonObjectType], end: JsonObjectType) -> str:
    """Return the chain as one plain line."""
    parts: list[str] = []
    for link in chain:
        step = link["step"]
        if step == "attribute_change":
            parts.append(
                f"{link['name']} had its attributes changed {spoken_time(link['when'])}"
            )
        elif step in ("state_change", "same_moment"):
            changed = (
                f"{link['name']} went from {link['from']} to {link['to']}"
                if "from" in link
                else f"{link['name']} became {link['to']}"
            )
            parts.append(f"{changed} {spoken_time(link['when'])}")
        elif step in (AUTOMATION_DOMAIN, SCRIPT_DOMAIN):
            parts.append(f"{step} {link['name'] or link[ATTR_ENTITY_ID]}")
        elif step == "action_call":
            parts.append(f"a call of {link['action']}")
        else:
            parts.append(f"the event {link['event_type']}")

    first, *rest = parts
    line = f"{first}." if not rest else f"{first}, because of {', after '.join(rest)}."
    return f"{line} {end['explanation']}"


async def async_why(
    hass: HomeAssistant, entity_id: str, when: datetime | None
) -> JsonObjectType:
    """Explain a state change of an entity: what caused it, back to its root."""
    why = Why(hass)
    await why.async_start()
    change = await why.async_first_change(entity_id, when)
    chain, end = await why.async_follow(change)
    answer: JsonObjectType = {
        ATTR_ENTITY_ID: entity_id,
        "summary": _summary(chain, end),
        "chain": chain,
        "end": end,
    }
    if why.notes:
        answer["notes"] = why.notes
    return answer
