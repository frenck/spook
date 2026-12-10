"""Spook - Your homie."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.automation import DOMAIN
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.components.trace.util import async_get_trace, async_list_traces
from homeassistant.const import STATE_OFF, STATE_UNAVAILABLE
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....issues.exclusions import async_get_issue_owners
from ....issues.tools import IssueStrings, async_ghosts, summary
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....runs.history import MAX_RUNS_REMEMBERED, async_get_run_history
from ....runs.trace_errors import safe_error_message
from ....writing.config_writing import kind_of, load_error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

# How a run can end, by what Home Assistant's trace says of it.
_ENDED_IN_AN_ERROR: Final = frozenset(
    {"error", "aborted", "disallowed_recursion_detected"}
)
_SKIPPED: Final = frozenset({"failed_single", "failed_max_runs"})
_STOPPED_BY_CONDITIONS: Final = "failed_conditions"

# Home Assistant ends a run as aborted for two different reasons: a stop
# step with an error, and a condition step in the actions that did not
# hold. The second is an automation doing what it was written to do, so it
# gets a name of its own.
_ABORTED: Final = "aborted"
_STOPPED_BY_A_CONDITION_STEP: Final = "stopped_at_a_condition_in_its_actions"


def _moment(value: Any) -> Any:
    """Return a moment of a trace as text.

    A trace restored after a restart keeps its moments as text already.
    """
    return value.isoformat() if isinstance(value, datetime) else value


def _run(trace: dict[str, Any]) -> dict[str, Any]:
    """Return one run of the traces, compact."""
    run: dict[str, Any] = {
        "started": _moment(trace.get("timestamp", {}).get("start")),
        "ended": trace.get("script_execution") or trace.get("state"),
    }
    if trigger := trace.get("trigger"):
        run["trigger"] = trigger
    if error_message := trace.get("error"):
        run["error"] = safe_error_message(str(error_message))
        run["at_step"] = trace.get("last_step")
    return run


async def _async_aborted_why(
    hass: HomeAssistant, key: str, trace: dict[str, Any], run: dict[str, Any]
) -> dict[str, Any]:
    """Return a run that was aborted, with why: an error, or a condition step.

    The short trace does not say. The last step of the full trace does: a
    stop with an error keeps the error on its step, a condition that did
    not hold clears it. A trace gone in the meantime stays plainly aborted.
    """
    if run["ended"] != _ABORTED or "error" in run:
        return run

    try:
        steps = (await async_get_trace(hass, key, trace["run_id"])).get("trace")
    except KeyError:
        return run

    # The step that ended the run is the last one to run. An earlier step
    # can keep an error of its own, with continue_on_error, that did not.
    ran = [
        (str(element.get("timestamp")), order, path, element)
        for order, (path, elements) in enumerate((steps or {}).items())
        for element in elements
    ]
    if not ran:
        return run

    _, _, path, last = max(ran, key=lambda step: (step[0], step[1]))
    if step_error := last.get("error"):
        return {**run, "error": safe_error_message(str(step_error)), "at_step": path}

    # In parallel, the branch that stopped with an error is not always the
    # last to run: Home Assistant waits for the others first. The error is
    # then on the step around them, so the steps around the last one count.
    around = [
        (other, element["error"])
        for _, _, other, element in ran
        if element.get("error") and path.startswith(f"{other}/")
    ]
    if around:
        other, step_error = max(around, key=lambda step: len(step[0]))
        return {**run, "error": safe_error_message(str(step_error)), "at_step": other}
    return {**run, "ended": _STOPPED_BY_A_CONDITION_STEP}


async def _async_runs(
    hass: HomeAssistant, item_id: str | None
) -> tuple[list[dict[str, Any]], int] | None:
    """Return the runs Home Assistant kept a trace of, newest first.

    And how many times it was triggered, but its triggers decided against
    it. None when there are no traces to look at.
    """
    if item_id is None or DATA_TRACE not in hass.data:
        return None

    key = f"{DOMAIN}.{item_id}"
    traces = await async_list_traces(hass, DOMAIN, key)
    runs = [
        await _async_aborted_why(hass, key, trace, _run(trace))
        for trace in traces
        if not trace.get("not_triggered")
    ]
    not_triggered = sum(1 for trace in traces if trace.get("not_triggered"))
    # Every start is ISO text by now, in UTC, so text sorts by time. A run
    # without a start goes last.
    runs.sort(
        key=lambda run: (run["started"] is not None, run["started"] or ""),
        reverse=True,
    )
    return runs, not_triggered


def _run_problems(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return what the kept runs show is wrong, each a fact with its numbers."""
    problems: list[dict[str, Any]] = []
    if not runs:
        return problems

    if failed := [run for run in runs if run["ended"] in _ENDED_IN_AN_ERROR]:
        problems.append(
            {
                "problem": "runs_ended_in_an_error",
                "runs": len(failed),
                "of_kept_runs": len(runs),
                "latest_error": failed[0].get("error"),
                "latest_is_the_last_run": failed[0] is runs[0],
            }
        )

    if skipped := [run for run in runs if run["ended"] in _SKIPPED]:
        problems.append(
            {
                "problem": "runs_skipped_while_one_was_running",
                "runs": len(skipped),
                "of_kept_runs": len(runs),
            }
        )

    if all(run["ended"] == _STOPPED_BY_CONDITIONS for run in runs):
        problems.append(
            {"problem": "every_kept_run_stopped_at_its_conditions", "runs": len(runs)}
        )
    return problems


def _state_problems(
    hass: HomeAssistant, entity_id: str, state: State
) -> list[dict[str, Any]]:
    """Return what the state of the automation shows is wrong."""
    if state.state == STATE_UNAVAILABLE:
        return [
            {
                "problem": "not_loaded",
                "load_error": load_error(hass, kind_of(DOMAIN), entity_id)
                or "Home Assistant did not say why. Check the log.",
            }
        ]

    problems: list[dict[str, Any]] = []
    if state.state == STATE_OFF:
        problems.append({"problem": "turned_off"})
    if state.attributes.get("last_triggered") is None:
        problems.append({"problem": "never_fired"})
    return problems


def _runs_in_the_last_day(hass: HomeAssistant, entity_id: str) -> int | str:
    """Return how often it ran in the last day.

    Counted since Spook started, and only so far back.
    """
    ran = async_get_run_history(hass).async_runs_within(entity_id, timedelta(days=1))
    return ran if ran < MAX_RUNS_REMEMBERED else f"{MAX_RUNS_REMEMBERED} or more"


async def _async_ghosts(
    hass: HomeAssistant, entity_id: str, llm_context: LLMContext
) -> list[dict[str, Any]]:
    """Return Spook's repairs about the automation, ignored ones included.

    Each with what it found, like the entity IDs the automation names that
    do not exist. The title only says that there are some.
    """
    strings = await IssueStrings.async_load(hass, llm_context)
    owners = async_get_issue_owners(hass)
    ghosts = []
    for issue in async_ghosts(hass):
        if (issue.translation_placeholders or {}).get("entity_id") != entity_id:
            continue

        ghost = summary(issue, strings)
        if (owner := owners.get(issue.issue_id)) is not None and owner.findings:
            # Sorted: a repair hands them over in whatever order it found them.
            ghost["findings"] = sorted(owner.findings)
        ghosts.append(ghost)
    return ghosts


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Give a verdict on one automation."""

    # What is home, who is where: answers can tell as much.
    about_people = True

    domain = DOMAIN
    name = "spook__diagnose_automation"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:robot-alert"
    title = "Diagnose an automation"
    description = (
        "A verdict on one automation, from what Home Assistant and Spook "
        "know of it: whether it loaded, or the error it did not load with; "
        "whether it is off or never fired; how its last runs ended, from the "
        "traces Home Assistant keeps (five by default), with errors; how "
        "often it ran in the last day; and Spook's open repairs about it, "
        "with what each found, like the entity IDs it names that do not "
        "exist. "
        "Use it when someone asks why an automation does not work, does not "
        "trigger, never fires or stopped working, or what is wrong with it. "
        "For only the list of its runs, use spook__automation_runs. "
        "Use spook__explain_ghost on one for what became of them. "
        "Each problem is a "
        "fact with its numbers, the verdict is 'fine' when there is none. "
        "Answers 'why does this automation not work'."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The automation, like 'automation.wake_up'.",
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Gather what is known, and sort out what is wrong."""
        entity_id: str = args["entity_id"].strip().lower()
        if not entity_id.startswith(f"{DOMAIN}."):
            return error(f"{entity_id} is not an automation.")
        if (state := hass.states.get(entity_id)) is None:
            return error(f"There is no automation {entity_id}.")

        registry_entry = er.async_get(hass).async_get(entity_id)
        item_id = (
            registry_entry.unique_id
            if registry_entry is not None
            else state.attributes.get("id")
        )

        answer: dict[str, Any] = {
            "entity_id": entity_id,
            "name": state.name,
            "id": item_id,
            "state": state.state,
            "last_triggered": _moment(state.attributes.get("last_triggered")),
            "mode": state.attributes.get("mode"),
            "running_now": state.attributes.get("current", 0),
        }
        problems = _state_problems(hass, entity_id, state)

        runs = await _async_runs(hass, item_id)
        if runs is None:
            answer["runs"] = []
            answer["runs_not_known"] = (
                "Home Assistant keeps traces only of an automation with an ID, "
                "and only with its trace integration loaded."
            )
        else:
            kept, not_triggered = runs
            answer["runs"] = kept
            answer["triggers_that_decided_not_to_fire"] = not_triggered
            problems.extend(_run_problems(kept))

        answer["runs_in_the_last_day"] = _runs_in_the_last_day(hass, entity_id)

        ghosts = await _async_ghosts(hass, entity_id, llm_context)
        answer["spook_repairs"] = ghosts
        if open_ghosts := [ghost for ghost in ghosts if not ghost["ignored"]]:
            problems.append(
                {
                    "problem": "spook_repairs_open",
                    "issue_ids": [ghost["issue_id"] for ghost in open_ghosts],
                    "findings": sorted(
                        {
                            finding
                            for ghost in open_ghosts
                            for finding in ghost.get("findings", ())
                        }
                    ),
                }
            )

        answer["problems"] = problems
        answer["verdict"] = "problems" if problems else "fine"
        return ToolResult(data=answer)
