"""Spook - Your homie. The answer of a dry run, without the texts in it.

For what Home Assistant has loaded. The secrets are filled in there, and
nothing says which text was one. So an answer about it holds no text of the
configuration at all. It says what the run does in names the home shows
everybody: entities, actions and fields.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import ATTR_ENTITY_ID, CONF_NAME
from homeassistant.helpers import entity_registry as er

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# The parts of an answer, and of a step in it, with nothing of the
# configuration in them but structure.
_KEPT: Final = (
    ATTR_ENTITY_ID,
    CONF_NAME,
    "asked_at",
    "entities",
    "kind",
    "not_loaded",
    "time_zone",
)
_KEPT_OF_A_STEP: Final = (
    "background",
    "continues",
    "kind",
    "path",
    "rounds",
    "skipped",
    "waits",
)
_KEPT_OF_A_DOOR: Final = ("any", "door", "rounds", "step")
_KEPT_OF_AN_END: Final = ("at", "how")

# What a device action does is of the integration, and is no action of the
# home. So these are known here.
_BY_A_DEVICE: Final = frozenset(
    {
        "alarm_control_panel.arm_away",
        "alarm_control_panel.arm_home",
        "alarm_control_panel.arm_night",
        "alarm_control_panel.arm_vacation",
        "alarm_control_panel.disarm",
        "alarm_control_panel.trigger",
        "cover.close",
        "cover.open",
        "cover.set_position",
        "lock.lock",
        "lock.open",
        "lock.unlock",
    }
)


def without_texts(hass: HomeAssistant, answer: dict[str, Any]) -> dict[str, Any]:
    """Return an answer of the editor with no text of the configuration in it.

    Made of what may be in there, not by taking out what may not: what an
    answer gets later is left out until somebody adds it here.
    """
    bare = {key: answer[key] for key in _KEPT if key in answer}
    if "problem" in answer:
        # The reason of Home Assistant quotes what is wrong.
        code = answer["problem"]["code"]
        code = "invalid_no_reason" if code == "invalid" else code
        bare["problem"] = {"code": code, "facts": {}}
    if "run" in answer:
        names = _Names(hass)
        bare["run"] = _run(answer["run"], names)
        # Home Assistant tells every user of the home about these.
        bare["fields"] = [
            {key: field[key] for key in ("field", "name", "required", "given")}
            for field in answer["fields"]
        ]
        bare["triggers"] = []
    return bare


class _Names:
    """Tells the names of the home from any other text."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Start without any that the home does not have."""
        self._hass = hass
        self._registry = er.async_get(hass)
        self._strange: dict[str, str] = {}

    def entity(self, entity_id: str) -> str:
        """Return an entity ID, or a stand-in for one the home does not have."""
        if self._hass.states.get(entity_id) or self._registry.async_get(entity_id):
            return entity_id
        return self._strange.setdefault(
            entity_id, f"missing.entity_{len(self._strange) + 1}"
        )

    def action(self, action: str | None) -> dict[str, str]:
        """Return an action by its key, nothing for one the home does not have."""
        if action is None:
            return {}
        known = action in _BY_A_DEVICE or self._hass.services.has_service(
            *action.partition(".")[::2]
        )
        return {"action": action} if known else {}


def _run(run: dict[str, Any], names: _Names) -> dict[str, Any]:
    """Return a walk without the texts in it."""
    bare: dict[str, Any] = {
        "steps": [_step(step, names) for step in run["steps"]],
        "end": _end(run["end"]),
        "changes": run["changes"],
        "unsure": _codes(run["unsure"]),
        "notes": _codes(run["notes"]),
        "doors": [
            {**_door(found, names), "verdict": {"is": found["verdict"]["is"]}}
            for found in run["doors"]
        ],
        "may_reach": [_door(found, names) for found in run["may_reach"]],
        "asks_for_trigger": run["asks_for_trigger"],
        "limits": run["limits"],
    }
    if (conditions := run.get("conditions")) is not None:
        bare["conditions"] = {
            key: conditions[key] for key in ("result", "skipped") if key in conditions
        }
    return bare


def _end(end: dict[str, Any]) -> dict[str, Any]:
    """Return how something ends and where, without what it says there."""
    return {key: end[key] for key in _KEPT_OF_AN_END if key in end}


def _codes(reasons: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return reasons without what they are about."""
    return [{"code": because["code"], "facts": {}} for because in reasons]


def _step(step: dict[str, Any], names: _Names) -> dict[str, Any]:
    """Return a step: what it calls, on what, and how long it waits."""
    bare = {key: step[key] for key in _KEPT_OF_A_STEP if key in step}
    if (action := names.action(step.get("call"))) != {}:
        bare["call"] = action["action"]
    if isinstance(delay := step.get("delay"), (int, float)):
        bare["delay"] = delay
    if "verdict" in step:
        bare["verdict"] = {"is": step["verdict"]["is"]}
    if "entities" in step:
        bare["entities"] = [
            {ATTR_ENTITY_ID: names.entity(found[ATTR_ENTITY_ID]), "is": found["is"]}
            for found in step["entities"]
        ]
    if "runs" in step:
        bare["runs"] = [_script(script, names) for script in step["runs"]]
    return bare


def _script(script: dict[str, Any], names: _Names) -> dict[str, Any]:
    """Return what came of a script: whether it runs, and where it ends."""
    bare: dict[str, Any] = {ATTR_ENTITY_ID: names.entity(script[ATTR_ENTITY_ID])}
    if "not_started" in script:
        (bare["not_started"],) = _codes([script["not_started"]])
        return bare
    if "waits" in script:
        bare["waits"] = script["waits"]
    return {**bare, "end": _end(script["end"])}


def _door(found: dict[str, Any], names: _Names) -> dict[str, Any]:
    """Return something that opens, unlocks or arms, and what does that."""
    bare = {key: found[key] for key in _KEPT_OF_A_DOOR if key in found}
    bare |= names.action(found.get("action"))
    # The walk only names one here that the home has.
    bare |= {
        key: names.entity(found[key])
        for key in (ATTR_ENTITY_ID, "through")
        if key in found
    }
    return bare
