"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools import MAX_LIMIT, READ_ONLY, AbstractSpookTool, error
from ....voice_tools import find_pipeline, pipeline_data, pipelines

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Assist keeps the last ten runs of each pipeline, so ten covers one.
_DEFAULT_LIMIT: Final = 10

# Long enough to recognise an answer, short enough for a list of them.
_MAX_SPEECH: Final = 300

# The event that starts each step of a run, and what the step is called
# here. Read as the strings they are, not as Assist's enum: those strings
# are what the pipeline debug page shows, and they stay put.
_STEP_STARTS: Final = {
    "wake_word-start": "wake_word",
    "stt-start": "speech_to_text",
    "intent-start": "conversation",
    "tts-start": "text_to_speech",
}

_OK: Final = "ok"
_ERROR: Final = "error"
_NOT_HANDLED: Final = "not_handled"
_UNFINISHED: Final = "unfinished"


def _shortened(text: str) -> str:
    """Return a spoken answer, cut where a list of them would get too long."""
    if len(text) <= _MAX_SPEECH:
        return text
    return f"{text[:_MAX_SPEECH]}..."


def _note(row: JsonObjectType, event_type: str, data: dict[str, Any]) -> None:
    """Write down what an event tells about a run: who, what was heard, said."""
    if event_type == "run-start":
        row["language"] = data.get("language")
        if satellite_id := data.get("satellite_id"):
            row["satellite_id"] = satellite_id
    elif event_type == "stt-end":
        row["heard"] = data.get("stt_output", {}).get("text")
    elif event_type == "intent-start":
        row["agent"] = data.get("engine")
        row["text"] = data.get("intent_input")
        if device_id := data.get("device_id"):
            row["device_id"] = device_id
    elif event_type == "intent-end":
        row["processed_locally"] = data.get("processed_locally")


def _outcome(
    failure: JsonObjectType | None, response: dict[str, Any], *, ended: bool
) -> tuple[str, JsonObjectType | None]:
    """Return how a run ended, and the error if it did not end ok."""
    if failure is not None:
        return _ERROR, failure

    if response.get("response_type") == "error":
        # The agent answered, with why it could not do it. Assist calls that
        # an error, the person heard an answer.
        return _NOT_HANDLED, {
            "step": "conversation",
            "code": response.get("data", {}).get("code"),
        }

    return (_OK if ended else _UNFINISHED), None


def _run_row(pipeline: Any, run_id: str, run: Any) -> JsonObjectType:
    """Return what happened in one run, and where it went wrong if it did.

    Read from the events Assist recorded for the debug page, in the order
    they came: the step that was running when an error came is the one it
    went wrong in.
    """
    row: JsonObjectType = {
        "pipeline_id": pipeline.id,
        "pipeline": pipeline.name,
        "run_id": run_id,
        "started": run.timestamp,
    }
    steps: list[str] = []
    ended = False
    failure: JsonObjectType | None = None
    response: dict[str, Any] = {}

    for event in run.events:
        event_type = str(event.type)
        data = event.data or {}
        _note(row, event_type, data)

        if step := _STEP_STARTS.get(event_type):
            steps.append(step)
        elif event_type == "intent-end":
            response = data.get("intent_output", {}).get("response") or {}
        elif event_type == "error":
            failure = {
                "step": steps[-1] if steps else None,
                "code": data.get("code"),
                "message": data.get("message"),
            }
        elif event_type == "run-end":
            ended = True

    row["steps"] = steps
    if speech := response.get("speech", {}).get("plain", {}).get("speech"):
        row["answer"] = _shortened(speech)

    row["outcome"], went_wrong = _outcome(failure, response, ended=ended)
    if went_wrong is not None:
        row["error"] = went_wrong
    return row


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how the last voice commands went."""

    domain = "assist_pipeline"
    name = "spook__pipeline_runs"
    title = "Last voice commands"
    description = (
        "The last runs of the Assist voice pipelines, newest first, as the "
        "pipeline debug page shows them: what was heard, the text the agent "
        "got, the answer, which steps ran, and the outcome. 'error': a step "
        "failed, with the step, code and message. 'not_handled': the agent "
        "answered that it could not do it, with its code, like "
        "no_intent_match or no_valid_targets. 'unfinished': still running, "
        "or cut off. Assist keeps the last ten runs of each pipeline, and "
        "only since Home Assistant started. Use spook__list_pipelines for "
        "how a pipeline is set up."
    )
    annotations = READ_ONLY
    # What people said in the house, and on which device.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "pipeline",
                description=(
                    "Only this pipeline, by ID or name. Leave it out for all of them."
                ),
            ): str,
            probatio.Optional(
                "only_problems",
                description="Only the runs that did not end ok (default: false).",
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of runs "
                    f"(default: {_DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the runs Assist kept, and say how each went."""
        if "pipeline" in args:
            if (pipeline := find_pipeline(hass, args["pipeline"])) is None:
                return error(
                    f"There is no pipeline with ID or name {args['pipeline']}. "
                    "Use spook__list_pipelines for the pipelines there are."
                )
            wanted = [pipeline]
        else:
            wanted = pipelines(hass)

        debug = pipeline_data(hass).pipeline_debug
        rows = [
            _run_row(pipeline, run_id, run)
            for pipeline in wanted
            for run_id, run in debug.get(pipeline.id, {}).items()
        ]
        rows.sort(key=lambda row: str(row["started"]), reverse=True)
        if args["only_problems"]:
            rows = [row for row in rows if row["outcome"] != _OK]

        limit = args["limit"]
        data: JsonObjectType = {"total": len(rows), "runs": rows[:limit]}
        if not rows:
            data["hint"] = (
                "No run that did not end ok since Home Assistant started."
                if args["only_problems"]
                else "No pipeline ran since Home Assistant started."
            )
        if len(rows) > limit:
            data["next"] = (
                f"{len(rows) - limit} more. Ask again with a higher limit "
                f"(max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
