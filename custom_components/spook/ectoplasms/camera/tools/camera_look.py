"""Spook - Your homie. Asking what a camera sees, through the AI Task of the house."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.ai_task import AITaskEntityFeature, async_generate_data
from homeassistant.components.ai_task.const import DATA_COMPONENT, DATA_PREFERENCES
from homeassistant.const import STATE_UNAVAILABLE, Platform
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import dt as dt_util

from ....house_diagnostics import without_secrets
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.components.ai_task import AITaskEntity
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Every camera is a call to an AI service of its own, and those can cost
# money. A handful is a look around the house, more is a patrol.
MAX_CAMERAS: Final = 4

DEFAULT_QUESTION: Final = "Describe what you see."

# An AI Task entity has to take a picture along to look at one.
_NEEDED_FEATURES: Final = (
    AITaskEntityFeature.GENERATE_DATA | AITaskEntityFeature.SUPPORT_ATTACHMENTS
)

_HOW_TO_SET_ONE_UP: Final = (
    "Set up an integration that offers AI Task and can look at images, like "
    "OpenAI, Google Gemini, Anthropic or Ollama with a vision model, in "
    "Settings > Devices & services. Then pick it as the default for AI "
    "suggestions in Settings > System > General, or pass ai_task_entity_id."
)


def _can_look(entity: AITaskEntity) -> bool:
    """Return whether an AI Task entity can answer a question about a picture."""
    return _NEEDED_FEATURES in entity.supported_features


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Ask what a camera sees, and hand back the answer as text."""

    domain = Platform.CAMERA
    name = "spook__camera_look"
    title = "Look through a camera"
    description = (
        "Take a snapshot of one or more cameras and have the AI Task entity "
        "of the house look at it, answering a question about it in words. "
        "Use it when someone asks what a camera sees, who is at the door or "
        "on the doorbell, whether the garage door is open on camera, to "
        "check the driveway, the garden or the yard, to look in on the baby "
        "room or the pets, or whether the package or parcel is there. "
        "Returns per camera the answer, when the snapshot was taken, and "
        "which AI Task entity answered. Needs an AI Task entity that can "
        "look at images: the default one for AI suggestions unless "
        "ai_task_entity_id says which. It is refused when there is none, "
        "and says how to set one up. Every camera is a call to that AI "
        "service, which can cost money, so look only at the cameras asked "
        f"about, {MAX_CAMERAS} at most. An unavailable camera, or one that "
        "gives no snapshot, gets an error of its own. Changes nothing. For "
        "what a camera entity is set up as, its state or its history, use "
        "the regular state and history tools instead."
    )
    # It sends the picture to an AI service, often one on the internet.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    # What a camera sees is about people: who is home, and where.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description=(
                    "The camera to look through, like 'camera.front_door', or "
                    f"a list of them, {MAX_CAMERAS} at most."
                ),
            ): probatio.Any(str, [str]),
            probatio.Optional(
                "question",
                description=(
                    "What to look for, like 'Is there a package on the "
                    f"doorstep?' (default: '{DEFAULT_QUESTION}')."
                ),
            ): str,
            probatio.Optional(
                "ai_task_entity_id",
                description=(
                    "The AI Task entity to ask, like 'ai_task.openai'. Leave it "
                    "out for the default one for AI suggestions."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Look through each camera in turn, and collect the answers."""
        if isinstance(cameras := _cameras(args["entity_id"]), ToolResult):
            return cameras

        chosen = args.get("ai_task_entity_id")
        if chosen is not None:
            chosen = chosen.strip().lower()
        if isinstance(ai_task := _ai_task_entity(hass, chosen), ToolResult):
            return ai_task

        question = (args.get("question") or "").strip() or DEFAULT_QUESTION

        # One camera at a time: an AI service that rate limits does not get
        # a burst, and a camera that fails does not take the others along.
        looks = [
            await _async_look(
                hass,
                camera,
                question=question,
                chosen=chosen,
                llm_context=llm_context,
            )
            for camera in cameras
        ]

        return ToolResult(
            data={
                "question": question,
                "ai_task_entity_id": ai_task.entity_id,
                "cameras": looks,
            }
        )


def _cameras(value: str | list[str]) -> list[str] | ToolResult:
    """Return the cameras asked about, or why they are refused."""
    asked = [value] if isinstance(value, str) else value

    cameras: list[str] = []
    for entity_id in (entity_id.strip().lower() for entity_id in asked):
        if (
            not valid_entity_id(entity_id)
            or split_entity_id(entity_id)[0] != Platform.CAMERA
        ):
            return error(
                f"{entity_id!r} is not a camera. Cameras have entity IDs that "
                "start with 'camera.', like 'camera.front_door'."
            )

        if entity_id not in cameras:
            cameras.append(entity_id)

    if not cameras:
        return error("Name a camera to look through, like 'camera.front_door'.")

    if len(cameras) > MAX_CAMERAS:
        return error(
            f"That is {len(cameras)} cameras, and {MAX_CAMERAS} is the most "
            "in one go: each one is a call to the AI service. Pick the ones "
            "the question is about."
        )

    return cameras


def _ai_task_entity(
    hass: HomeAssistant, chosen: str | None
) -> AITaskEntity | ToolResult:
    """Return the AI Task entity that will look, or why there is none.

    AI Task refuses the same things, in fewer words. Asked here first, so
    nobody is told "no entity" without being told how to get one.
    """
    if (component := hass.data.get(DATA_COMPONENT)) is None:
        return error(f"There is no AI Task entity in this home. {_HOW_TO_SET_ONE_UP}")

    able = sorted(
        entity.entity_id for entity in component.entities if _can_look(entity)
    )

    entity_id = chosen or hass.data[DATA_PREFERENCES].gen_data_entity_id
    if entity_id is None:
        if not able:
            return error(
                "There is no AI Task entity in this home that can look at "
                f"images. {_HOW_TO_SET_ONE_UP}"
            )
        return error(
            "No AI Task entity is picked as the default for AI suggestions. "
            f"Pass ai_task_entity_id, one of {able}, or pick a default in "
            "Settings > System > General."
        )

    if (entity := component.get_entity(entity_id)) is None:
        return error(
            f"There is no AI Task entity {entity_id}. The ones that can look "
            f"at images: {able or 'none'}."
        )

    if not _can_look(entity):
        return error(
            f"{entity_id} cannot look at images: it does not take attachments. "
            f"The ones that can: {able or 'none'}. {_HOW_TO_SET_ONE_UP}"
        )

    return entity


async def _async_look(
    hass: HomeAssistant,
    camera: str,
    *,
    question: str,
    chosen: str | None,
    llm_context: LLMContext,
) -> dict[str, Any]:
    """Return what one camera shows, or why it could not be looked at."""
    look: dict[str, Any] = {"entity_id": camera}

    if (state := hass.states.get(camera)) is None:
        look["error"] = f"There is no camera {camera}."
        return look

    # Not worth a call to the AI service: there is no picture to take.
    if state.state == STATE_UNAVAILABLE:
        look["error"] = f"{camera} is unavailable, so it has no snapshot to give."
        return look

    # AI Task takes the snapshot itself, right at the start of the task.
    snapshot_at = dt_util.now()
    try:
        result = await async_generate_data(
            hass,
            task_name=f"Spook: what {camera} sees",
            # Only what the caller picked. The default one is AI Task's own
            # choice, and checking it as if it was picked could refuse
            # someone AI Task itself would let through.
            entity_id=chosen,
            instructions=question,
            attachments=[{"media_content_id": f"media-source://camera/{camera}"}],
            context=llm_context.context,
        )
    except Unauthorized:
        may_not_use = f", or may not use {chosen}" if chosen else ""
        look["error"] = f"This user may not see {camera}{may_not_use}."
        return look
    except HomeAssistantError as err:
        # What failed can quote a URL or a header with a credential in it.
        reason = without_secrets(str(err)) or type(err).__name__
        look["error"] = (
            f"Could not look through {camera}: {reason}. A camera that is off "
            "or gives no picture cannot be looked at."
        )
        return look
    # The AI service's own SDK can raise its own errors before the
    # integration turns them into Home Assistant's: the Google one uploads
    # the picture first. One camera's failure is that camera's answer, not
    # the end of the others. Cancelling is no Exception, so it still stops.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        reason = without_secrets(str(err)) or type(err).__name__
        look["error"] = f"The AI service could not look through {camera}: {reason}."
        return look

    look["answer"] = result.data
    look["snapshot_at"] = snapshot_at.isoformat()
    return look
