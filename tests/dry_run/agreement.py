"""Holding a dry run against Home Assistant's own run of the same thing.

What the dry run says for sure must be what the real run does. So an
automation or script is walked first and then run for real, at the same
moment, in a house that has every entity it names and where every action
exists. Then the calls, the events and the end of the one are held against
the other. And whatever the real run opens or unlocks must have been told.

Where the walk says it cannot tell, it made no promise about the rest, and
only what came before counts.

The scripts it calls are there too, and really run. Most say little about
what a script does, so those get one of a few that do something of each kind.
A script nobody waits for runs beside the rest: its calls come in their own
order, anywhere among the others.

What a call does to an entity is not compared: the entities are only states,
so a call on them changes nothing. `test_verdicts.py` is about that. Helpers
that hold a number or a yes or no are real: loops turn on those.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import timedelta
import json
import re
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import Mock, patch

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, ServiceCall, callback, split_entity_id
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.dry_run.doors import door, steps_in
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run
from custom_components.spook.dry_run.run import BY_HAND, async_validated

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator
    from datetime import datetime, tzinfo

    from homeassistant.core import HomeAssistant

# The integrations with actions of their own that need nothing outside Home
# Assistant. Any other action a configuration calls is only recorded.
_INTEGRATIONS: Final = (
    "homeassistant",
    "persistent_notification",
    "alarm_control_panel",
    "button",
    "climate",
    "counter",
    "cover",
    "fan",
    "humidifier",
    "input_boolean",
    "input_button",
    "input_number",
    "input_select",
    "input_text",
    "lawn_mower",
    "light",
    "lock",
    "media_player",
    "number",
    "select",
    "siren",
    "switch",
    "timer",
    "vacuum",
    "valve",
)

_ENTITY: Final = re.compile(
    r"\b((?:sensor|binary_sensor|light|switch|input_boolean|input_number|"
    r"input_select|input_text|input_datetime|climate|cover|person|sun|"
    r"device_tracker|media_player|weather|zone|lock|fan|counter|timer|"
    r"number|select|vacuum|alarm_control_panel|water_heater|humidifier|"
    r"calendar|todo|event|button|update|group|remote|siren|valve)"
    r"\.[a-z0-9_]+)\b"
)
# A script that a configuration calls by its name, or names to start it.
_SCRIPT: Final = re.compile(r"\bscript\.([a-z0-9][a-z0-9_]*)\b")
_SCRIPT_ACTIONS: Final = frozenset({"reload", "toggle", "turn_off", "turn_on"})
_SAYS: Final = "notify.script_says"
# What a script does that nobody wrote out, one after the other.
_SCRIPTS: Final[tuple[dict[str, Any], ...]] = (
    {
        "variables": {"answer": {"text": "{{ message | default('nothing') }}"}},
        "sequence": [
            {"action": _SAYS, "data": {"text": "{{ answer.text }}"}},
            {"stop": "Done", "response_variable": "answer"},
        ],
    },
    {
        "mode": "queued",
        "sequence": [
            {"action": _SAYS, "data": {"text": "Before"}},
            {"delay": 5},
            {"action": _SAYS, "data": {"text": "After"}},
        ],
    },
    {
        "mode": "restart",
        "sequence": [
            {
                "repeat": {
                    "count": 2,
                    "sequence": [
                        {"action": _SAYS, "data": {"text": "{{ repeat.index }}"}}
                    ],
                }
            },
            {"condition": "template", "value_template": "{{ 1 == 2 }}"},
            {"action": _SAYS, "data": {"text": "Never"}},
        ],
    },
)

# What an entity is, by its domain. A number for the rest: most conditions and
# templates read one.
_STATES: Final = {
    **dict.fromkeys(
        ("binary_sensor", "light", "switch", "input_boolean", "fan", "siren"), "on"
    ),
    **dict.fromkeys(("group", "remote"), "on"),
    **dict.fromkeys(("person", "device_tracker"), "home"),
    **dict.fromkeys(("cover", "valve"), "open"),
    "alarm_control_panel": "disarmed",
    "lock": "locked",
}

# How often time is moved on for a run that waits, and how far.
_NUDGES: Final = 12
_NUDGE: Final = timedelta(hours=30)

# How long the house gets to come to rest. Only a run that waits for a moment
# that never comes takes all of it.
_AT_REST_WITHIN: Final = 0.2

# What the kinds of end of a walk are in the trace of a run.
_ENDS: Final = {
    "finished": {"finished"},
    "stopped": {"finished"},
    "error": {"error", "aborted"},
    "condition_failed": {"aborted", "failed_conditions"},
}

# How many ways to put scripts beside each other are looked at.
_MOST_WAYS: Final = 2000

# And when Home Assistant does not take the configuration at all.
_NOT_TAKEN: Final = "not_taken"

# Aims at entities by something else than their ID.
_AIMS: Final = ("area_id", "device_id", "floor_id", "label_id", "exclude")


@dataclass(slots=True)
class Compared:
    """What came of holding one walk against one run."""

    #: `invalid`, or how the walk ended.
    ended: str
    #: The kind of step it could not take, and why, when it could not tell.
    stuck_on: str | None = None
    why: str | None = None
    #: What the walk said that the run did otherwise.
    wrong: list[str] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class Did:
    """One thing a run did, or a walk said it would: a call, or an event."""

    #: The action, or the type of the event.
    name: str
    #: What it was given, None when the walk does not know that.
    data: dict[str, Any] | None
    entity_ids: frozenset[str] = frozenset()
    #: Whether it also aims at an area, a device, a floor or a label.
    elsewhere: bool = False

    @classmethod
    def called(cls, name: str, data: dict[str, Any] | None) -> Did:
        """Return a call, with what it aims at apart from the rest of its data."""
        data = dict(data or {})
        entity_ids = _entity_ids(data)
        elsewhere = bool([key for key in _AIMS if data.pop(key, None)])
        return cls(name, _made_of(data), entity_ids, elsewhere)


def _strings_in(value: Any) -> Iterable[str]:
    """Return every string in a configuration, keys too."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, inner in value.items():
            yield str(key)
            yield from _strings_in(inner)
    elif isinstance(value, (list, tuple)):
        for inner in value:
            yield from _strings_in(inner)


def _actions_in(value: Any) -> Iterable[str]:
    """Return every action a configuration calls by a name written out."""
    if isinstance(value, dict):
        for key in ("action", "service"):
            if isinstance(name := value.get(key), str):
                yield name
        for inner in value.values():
            yield from _actions_in(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _actions_in(inner)


def scripts_of(
    config: dict[str, Any], written: dict[str, dict[str, Any]]
) -> dict[str, dict[str, Any]]:
    """Return every script a configuration names, those written out as they are."""
    named = {
        name
        for text in _strings_in(config)
        for name in _SCRIPT.findall(text)
        if name not in _SCRIPT_ACTIONS and "__" not in name and name[-1] != "_"
    }
    return {
        **{
            name: _SCRIPTS[number % len(_SCRIPTS)]
            for number, name in enumerate(sorted(named))
        },
        **written,
    }


async def async_furnish(
    hass: HomeAssistant,
    config: dict[str, Any],
    scripts: dict[str, dict[str, Any]],
) -> None:
    """Give the house every entity, action and script a configuration names."""
    everything = [config, scripts]
    named = {
        found
        for text in _strings_in(everything)
        for found in _ENTITY.findall(text)
        if not found.endswith("_") and "__" not in found
    }
    actions = {
        name
        for name in _actions_in(everything)
        if re.fullmatch(r"[a-z0-9_]+\.[a-z0-9_]+", name)
        and name.partition(".")[2] not in (scripts if name[:7] == "script." else ())
    }

    # Some of the integrations add pages to the web server. Nobody visits
    # this house, so it has none, and takes no port.
    hass.http = Mock()
    hass.config.components.add("http")

    domains = {name.partition(".")[0] for name in named | actions}
    helpers = _helpers(named)
    for integration in ("homeassistant", *_INTEGRATIONS):
        if integration == "homeassistant" or integration in domains:
            assert await async_setup_component(hass, integration, helpers)

    for entity_id in sorted(named):
        domain = split_entity_id(entity_id)[0]
        if domain in helpers:
            continue
        hass.states.async_set(
            entity_id,
            _STATES.get(domain, "21.5"),
            {
                "friendly_name": entity_id,
                "brightness": 128,
                "temperature": 20.5,
                "supported_features": 0xFFFFFFFF,
                **({"device_class": "garage"} if domain == "cover" else {}),
            },
        )

    async def _nothing(_call: ServiceCall) -> None:
        """Take the call, and a moment: whatever runs beside it gets its turn."""
        await asyncio.sleep(0)

    for name in actions:
        domain, _, service = name.partition(".")
        if not hass.services.has_service(domain, service):
            hass.services.async_register(domain, service, _nothing)

    if scripts:
        assert await async_setup_component(hass, "script", {"script": scripts})
    await _async_at_rest(hass)


def _helpers(named: set[str]) -> dict[str, dict[str, Any]]:
    """Return the helpers among these entities, as a configuration sets them up."""
    helpers: dict[str, dict[str, Any]] = {}
    for entity_id in sorted(named):
        domain, name = split_entity_id(entity_id)
        if domain == "input_boolean":
            helpers.setdefault(domain, {})[name] = {"initial": True}
        elif domain == "input_number":
            helpers.setdefault(domain, {})[name] = {
                "min": 0,
                "max": 1000,
                "step": 0.5,
                "initial": 21.5,
            }
    return helpers


def _entity_ids(data: dict[str, Any]) -> frozenset[str]:
    """Return the entities a call that was made aims at, taken out of its data."""
    entity_ids = data.pop("entity_id", None) or []
    if isinstance(entity_ids, str):
        entity_ids = [part.strip() for part in entity_ids.split(",")]
    return frozenset(entity_ids)


def _passed_on(before: Did, name: str, entity_ids: frozenset[str]) -> bool:
    """Return whether this call is the one before it, passed on.

    `homeassistant.turn_on` calls the action of each domain it is aimed at.
    """
    domain, _, service = before.name.partition(".")
    return (
        domain == "homeassistant"
        and name.partition(".")[2] == service
        and entity_ids <= before.entity_ids
    )


def _made_of(value: Any) -> Any:
    """Return a value the way an answer holds it, to compare the two."""
    made = json.loads(json.dumps(value, default=str, sort_keys=True))
    if isinstance(made, dict) and isinstance(made.get("media"), dict):
        # Checking a call to play media takes what is in here out of it, in
        # the very data that the event about the call holds.
        made |= made.pop("media")
    return made


async def _async_at_rest(hass: HomeAssistant) -> None:
    """Let everything happen that happens without time moving on."""
    with suppress(TimeoutError):
        async with asyncio.timeout(_AT_REST_WITHIN):
            await hass.async_block_till_done()


async def _async_loads(
    hass: HomeAssistant,
    kind: str,
    config: dict[str, Any],
    scripts: dict[str, dict[str, Any]],
) -> bool:
    """Load it, and return whether Home Assistant takes it."""
    if kind == "automation":
        loaded = {**config, "id": "real", "alias": "Real"}
        loaded.pop("initial_state", None)
        assert await async_setup_component(hass, kind, {kind: [loaded]})
    elif not scripts:
        assert await async_setup_component(hass, kind, {kind: {"real": config}})
    else:
        # The ones it calls are there already.
        with patch(
            "homeassistant.config.load_yaml_config_file",
            return_value={kind: {**scripts, "real": config}},
        ):
            await hass.services.async_call(kind, "reload", blocking=True)
    await _async_at_rest(hass)

    # One that does not validate gets an entity that says so.
    entity = hass.data[DATA_INSTANCES][kind].get_entity(f"{kind}.real")
    return entity is not None and entity.available


# pylint: disable-next=too-many-locals
async def _async_real_run(
    hass: HomeAssistant,
    kind: str,
    config: dict[str, Any],
    scripts: dict[str, dict[str, Any]],
    events: set[str],
) -> tuple[list[Did], str | None]:
    """Run it for real, and return what it did, and how its trace says it ended.

    Only events of these types are listened to: a house has many of its own.
    """
    done: list[Did] = []
    started = False

    @callback
    def _called(event: Event) -> None:
        nonlocal started
        if not started:
            # The call that starts the run.
            started = True
            return
        name = f"{event.data['domain']}.{event.data['service']}"
        did = Did.called(name, event.data["service_data"])
        if done and _passed_on(done[-1], name, did.entity_ids):
            return
        done.append(did)

    @callback
    def _fired(event: Event) -> None:
        done.append(Did(event.event_type, _made_of(event.data)))

    if not await _async_loads(hass, kind, config, scripts):
        return done, _NOT_TAKEN

    call: tuple[str, dict[str, Any]] = ("turn_on", {"entity_id": "script.real"})
    if kind == "automation":
        me = {"entity_id": "automation.real"}
        call = ("trigger", {**me, "skip_condition": False})
        # Its own triggers must not start it as well while time moves on.
        await hass.services.async_call(kind, "turn_off", me, blocking=True)

    unlisten = [
        hass.bus.async_listen(EVENT_CALL_SERVICE, _called),
        *(hass.bus.async_listen(event_type, _fired) for event_type in events),
    ]
    # Not a task of the house, which would never come to rest with it.
    run = asyncio.create_task(hass.services.async_call(kind, *call, blocking=True))
    all_of_them = [f"{kind}.real", *(f"script.{name}" for name in scripts)]
    for nudge in range(_NUDGES):
        await _async_at_rest(hass)
        if run.done() and not any(
            _is_running(hass, entity_id) for entity_id in all_of_them
        ):
            break
        async_fire_time_changed(
            hass, dt_util.utcnow() + _NUDGE * (nudge + 1), fire_all=True
        )
    for stop in unlisten:
        stop()

    ended = _how_it_ended(hass, kind)
    run.cancel()
    with suppress(asyncio.CancelledError, Exception):
        await run
    return done, ended


def _is_running(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether an automation or script still runs."""
    state = hass.states.get(entity_id)
    return state is not None and bool(state.attributes.get("current"))


def _how_it_ended(hass: HomeAssistant, kind: str) -> str | None:
    """Return how the trace says the run ended, None when it has not."""
    for key, traces in hass.data.get(DATA_TRACE, {}).items():
        if not key.startswith(f"{kind}.real"):
            continue
        for trace in traces.all_traces():
            if trace.not_triggered:
                continue
            short = trace.as_short_dict()
            if short["state"] == "stopped":
                return short["script_execution"]
    return None


def _known(found: dict[str, Any] | None) -> Any:
    """Return a value of the answer, None when part of it is not known."""
    if found is None:
        return {}
    return None if "unknown" in found or found.get("cut") else found["value"]


def _how_it_ends(run: dict[str, Any]) -> str:
    """Return how the walk ends. One with steps left out says too little to hold."""
    return "cannot_tell" if "steps_cut" in run["limits"] else run["end"]["how"]


def _promised(run: dict[str, Any]) -> list[list[Did]]:
    """Return what the walk says a run does, calls and events, each in its order.

    First what the run does itself, then each script that runs beside it.
    """
    beside: dict[tuple[str, tuple[int, ...]], list[Did]] = {("", ()): []}
    for step in run["steps"]:
        rounds = tuple(step.get("rounds", ()))
        # The last one that started, of those this step is in.
        line = [
            promised
            for (start, at), promised in beside.items()
            if step["path"].startswith(start) and rounds[: len(at)] == at
        ][-1]
        if step["kind"] == "event":
            line.append(Did(step["event"], _known(step.get("data"))))
            continue
        if "call" not in step:
            continue

        data = _known(step.get("data"))
        if "runs" in step and data is not None:
            # What a script is called with are its fields, `entity_id` too.
            data = Did.called(step["call"], data).data
        reached = {
            entity["entity_id"]
            for entity in step.get("entities", [])
            # A template that gives no text aims at nothing.
            if entity["is"] != "passed_by" and entity["entity_id"]
        }
        line.append(Did(step["call"], data, frozenset(reached)))
        if step["call"] == "script.turn_on":
            for script in step.get("runs", []):
                start = f"{step['path']}/{script['entity_id']}/"
                beside[start, rounds] = []
    return [*beside.values()]


def differences(
    hass: HomeAssistant, run: dict[str, Any], done: list[Did], ended: str | None
) -> list[str]:
    """Return what the walk said for sure that the run did otherwise."""
    if ended == _NOT_TAKEN:
        return ["Home Assistant does not take it"]

    wrong = _doors_not_told(hass, run, done)
    promised, *beside = _promised(run)
    how = _how_it_ends(run)
    if beside:
        wrong += _differs_in_any_order(hass, run, [promised, *beside], done, ended)
    else:
        wrong += _differs(hass, run, promised, done, ended)

    if how == "cannot_tell":
        return wrong
    expected = _ENDS[how] | ({"error"} if run["unsure"] else set())
    if ended is not None and ended not in expected:
        wrong.append(f"it ended as {ended}, not {how}")
    return wrong


def _differs(
    hass: HomeAssistant,
    run: dict[str, Any],
    promised: list[Did],
    done: list[Did],
    ended: str | None,
) -> Iterator[str]:
    """Return what a run did otherwise that starts nothing beside itself."""
    how = _how_it_ends(run)
    # What the walk is unsure of can go wrong in the run. It says so, and
    # promises nothing of what comes after.
    can_go_wrong = bool(run["unsure"])

    for index, said in enumerate(promised):
        if index >= len(done):
            # A run that still waits has not got to it yet. A call Home
            # Assistant refuses is the last one, and never gets to the bus.
            refused = index == len(promised) - 1 and how in {"cannot_tell", "error"}
            if ended is not None and not refused and not can_go_wrong:
                yield f"{index}, {said.name}, never happened"
            return
        did = done[index]
        if did.name != said.name:
            yield f"{index} was {did.name}, not {said.name}"
            return
        for what in _otherwise(hass, said, did):
            yield f"{index}, {said.name}, {what}"

    if how != "cannot_tell" and len(done) > len(promised):
        yield f"it also did {done[len(promised)].name}"


def _differs_in_any_order(
    hass: HomeAssistant,
    run: dict[str, Any],
    promised: list[list[Did]],
    done: list[Did],
    ended: str | None,
) -> Iterator[str]:
    """Return what no way to put these beside each other explains.

    What each of them does is in its own order. So this keeps every way in
    which all that happened so far can be spread over them.
    """
    # Where the walk cannot tell, anything can come after what it told.
    ends = [_how_it_ends(run)] + [
        script["end"]["how"] if "end" in script else "not_started"
        for step in run["steps"]
        if step.get("call") == "script.turn_on"
        for script in step.get("runs", [])
    ]
    any_open = "cannot_tell" in ends
    twins = [promised.index(line) for line in promised]
    ways = {(0,) * len(promised)}
    for index, did in enumerate(done):
        further = {
            _in_order((*way[:line], at + 1, *way[line + 1 :]), twins)
            for way in ways
            for line, at in enumerate(way)
            if at < len(promised[line])
            and promised[line][at].name == did.name
            and not [*_otherwise(hass, promised[line][at], did)]
        }
        if any_open:
            further |= ways
        if not further:
            yield f"{index}, {did.name} with {did.data}, fits nowhere"
            return
        if len(further) > _MOST_WAYS:
            # Dozens of scripts beside each other. What came so far fits.
            return
        ways = further

    # A call Home Assistant refuses never gets to the bus.
    refused = [how == "error" for how in ends]
    if ended is None or any_open or run["unsure"]:
        return
    if not any(
        all(
            at >= len(line) - can_miss
            for at, line, can_miss in zip(way, promised, refused, strict=True)
        )
        for way in ways
    ):
        yield f"only {max(ways, key=sum)} of {promised} happened"


def _in_order(way: tuple[int, ...], twins: list[int]) -> tuple[int, ...]:
    """Return a way with the scripts that do the same in a fixed order.

    Which of those is further says nothing, and counting each apart takes
    forever.
    """
    left = {
        twin: sorted(at for at, other in zip(way, twins, strict=True) if other == twin)
        for twin in {*twins}
    }
    return tuple(left[twin].pop() for twin in twins)


def _otherwise(hass: HomeAssistant, said: Did, did: Did) -> Iterator[str]:
    """Return what one call or event was given otherwise than said."""
    if said.data is not None and did.data != _made_of(said.data):
        yield f"had {did.data}, not {said.data}"
    missed = said.entity_ids - _expanded(hass, did.entity_ids)
    if missed and not did.elsewhere:
        yield f"did not aim at {sorted(missed)}"


def _expanded(hass: HomeAssistant, entity_ids: Iterable[str]) -> set[str]:
    """Return the entities a call reaches, with everything for `all`."""
    if "all" in entity_ids:
        return set(hass.states.async_entity_ids())
    return set(entity_ids)


def _doors_not_told(
    hass: HomeAssistant, run: dict[str, Any], done: list[Did]
) -> list[str]:
    """Return what the run reached of the doors that the walk did not name."""
    told = {found["entity_id"] for found in run["doors"]}
    for found in run["may_reach"]:
        if found.get("any"):
            return []
        told.add(found["entity_id"])

    return [
        f"{did.name} reached {entity_id}, and nothing told so"
        for did in done
        for entity_id in sorted(did.entity_ids - told)
        if (state := hass.states.get(entity_id)) is not None and door(state) is not None
    ]


async def _async_kind_of_step(
    hass: HomeAssistant,
    kind: str,
    config: dict[str, Any],
    scripts: dict[str, dict[str, Any]],
    path: str,
) -> str:
    """Return the kind of the step at a path, in the names of Home Assistant."""
    if inside := [*re.finditer(r"/script\.([a-z0-9_]+)/", path)]:
        kind, config = "script", scripts[inside[-1][1]]
        path = path[inside[-1].end() :]
    validated = await async_validated(hass, kind, None, config)
    first, start = (
        ("actions", "action") if kind == "automation" else ("sequence", "sequence")
    )
    steps = dict(steps_in(validated[first], start))
    # A condition of a choose or an if is the business of the step it is in.
    while path and path not in steps:
        path = path.rpartition("/")[0]
    return cv.determine_script_action(steps[path]) if path else "conditions"


async def async_compare(
    hass: HomeAssistant,
    kind: str,
    config: dict[str, Any],
    scripts: dict[str, dict[str, Any]] | None = None,
    *,
    by_hand: bool = False,
) -> Compared:
    """Walk it, run it for real, and return where the two differ.

    The scripts are the ones it calls, by their name. The real run is always
    started by hand. The walk is only told so when asked: it then knows that
    nothing triggered it.
    """
    scripts = scripts_of(config, scripts or {})
    await async_furnish(hass, config, scripts)
    moment = dt_util.utcnow()

    def _now(time_zone: tzinfo | None = None) -> datetime:
        """Return the moment both of them are at."""
        return moment.astimezone(time_zone or dt_util.get_default_time_zone())

    # Only what Home Assistant asks the time with: a house needs its own
    # clock to come to rest.
    with (
        patch.object(dt_util, "utcnow", return_value=moment),
        patch.object(dt_util, "now", _now),
    ):
        answer = await async_editor_dry_run(
            hass,
            Question(
                kind=kind,
                config=config,
                trigger={BY_HAND: True} if by_hand else None,
            ),
        )
        # It goes over a connection, whatever a template made of it.
        json.dumps(answer, allow_nan=False)
        if "problem" in answer:
            compared = Compared("invalid", why=answer["problem"]["code"])
            _, ended = await _async_real_run(hass, kind, config, scripts, set())
            if ended != _NOT_TAKEN:
                compared.wrong = ["Home Assistant takes it"]
            return compared

        walked = answer["run"]
        compared = Compared(walked["end"]["how"])
        if compared.ended == "cannot_tell":
            compared.why = walked["end"]["why"]["code"]
            compared.stuck_on = await _async_kind_of_step(
                hass, kind, config, scripts, walked["end"]["at"]
            )
        events = {step["event"] for step in walked["steps"] if step["kind"] == "event"}
        done, ended = await _async_real_run(hass, kind, config, scripts, events)
        compared.wrong = differences(hass, walked, done, ended)
    return compared
