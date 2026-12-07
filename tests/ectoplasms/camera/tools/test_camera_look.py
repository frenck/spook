"""Tests for spook__camera_look, which asks the AI Task of the house."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, override

import pytest

from homeassistant.components.ai_task import (
    AITaskEntity,
    AITaskEntityFeature,
    GenDataTask,
    GenDataTaskResult,
)
from homeassistant.components.ai_task.const import DATA_PREFERENCES
from homeassistant.components.camera import Camera
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
    setup_test_component_platform,
)

from custom_components.spook.ectoplasms.camera.tools.camera_look import MAX_CAMERAS
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools, offered_tools

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.conversation import ChatLog
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

TOOL = "spook__camera_look"

FRONT_DOOR = "camera.front_door"
GARAGE = "camera.garage"
SHED = "camera.shed"
ATTIC = "camera.attic"

SEEING = "ai_task.seeing"
SEEING_TOO = "ai_task.seeing_too"
BLIND = "ai_task.blind"

LOOKS = AITaskEntityFeature.GENERATE_DATA | AITaskEntityFeature.SUPPORT_ATTACHMENTS


class _Camera(Camera):
    """A camera that hands over the picture it was given."""

    def __init__(self, name: str, picture: bytes, *, on: bool = True) -> None:
        """Point it at something."""
        super().__init__()
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_is_on = on
        self.picture = picture

    def reach(self, *, available: bool) -> None:
        """Drop off the network, or come back on it."""
        self._attr_available = available
        self.async_write_ha_state()

    @override
    async def async_camera_image(
        self, width: int | None = None, height: int | None = None
    ) -> bytes | None:
        """Return the picture."""
        return self.picture


@dataclass
class _Seen:
    """What an AI Task entity was asked, and what it was shown."""

    instructions: str
    attachments: list[tuple[str, str, bytes]] = field(default_factory=list)


class _AITask(AITaskEntity):
    """An AI Task entity that says what it was shown."""

    def __init__(self, name: str, features: AITaskEntityFeature) -> None:
        """Set it up with what it can do."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = features
        self.seen: list[_Seen] = []
        # Pictures its AI service turns down, the way a provider's own SDK
        # raises: not as a Home Assistant error.
        self.refuses: set[bytes] = set()

    def reach(self, *, available: bool) -> None:
        """Lose its AI service, or get it back."""
        self._attr_available = available
        self.async_write_ha_state()

    @override
    async def _async_generate_data(
        self, task: GenDataTask, chat_log: ChatLog
    ) -> GenDataTaskResult:
        """Answer with what the picture held, read while it is still there."""
        seen = _Seen(task.instructions)
        for attachment in task.attachments or []:
            seen.attachments.append(
                (
                    attachment.media_content_id,
                    attachment.mime_type,
                    await self.hass.async_add_executor_job(
                        Path(attachment.path).read_bytes
                    ),
                )
            )
        self.seen.append(seen)
        if any(picture in self.refuses for _, _, picture in seen.attachments):
            msg = (
                "The upload was refused by https://example.com/upload?key=abcdef123456"
            )
            raise RuntimeError(msg)

        pictures = ", ".join(picture.decode() for _, _, picture in seen.attachments)
        return GenDataTaskResult(
            conversation_id=chat_log.conversation_id,
            data=f"I see {pictures}",
        )


async def _async_set_up_ai_tasks(hass: HomeAssistant, *ai_tasks: _AITask) -> None:
    """Set up AI Task entities the way an integration does, from an entry."""

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [Platform.AI_TASK])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(ai_tasks))

    async def _unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_unload_platforms_or_raise(
            entry, [Platform.AI_TASK]
        )

    mock_integration(
        hass,
        MockModule(
            "fake_brain",
            async_setup_entry=_setup_entry,
            async_unload_entry=_unload_entry,
        ),
    )
    mock_platform(hass, "fake_brain.config_flow")
    mock_platform(
        hass, "fake_brain.ai_task", MockPlatform(async_setup_entry=_setup_platform)
    )

    class _Flow(ConfigFlow, domain="fake_brain"):
        """A config flow that does nothing."""

    with mock_config_flow("fake_brain", _Flow):
        entry = MockConfigEntry(domain="fake_brain")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()


def _prefer(hass: HomeAssistant, entity_id: str | None) -> None:
    """Pick the default AI Task entity, the way the settings page does."""
    hass.data[DATA_PREFERENCES].async_set_preferences(gen_data_entity_id=entity_id)


@pytest.fixture
async def cameras(hass: HomeAssistant) -> dict[str, _Camera]:
    """Set up cameras, one of them off, and the tools."""
    cameras = {
        FRONT_DOOR: _Camera("Front door", b"a parcel"),
        GARAGE: _Camera("Garage", b"an open door"),
        SHED: _Camera("Shed", b"a spider", on=False),
        ATTIC: _Camera("Attic", b"boxes"),
    }
    setup_test_component_platform(hass, Platform.CAMERA, list(cameras.values()))
    assert await async_setup_component(
        hass, Platform.CAMERA, {Platform.CAMERA: {"platform": "test"}}
    )
    await async_set_up_spook_tools(hass)
    await hass.async_block_till_done()
    return cameras


@pytest.fixture
async def ai_tasks(
    hass: HomeAssistant, cameras: dict[str, _Camera]
) -> dict[str, _AITask]:
    """Set up two AI Task entities that can look, one that cannot, and a default."""
    assert cameras
    ai_tasks = {
        SEEING: _AITask("Seeing", LOOKS),
        SEEING_TOO: _AITask("Seeing too", LOOKS),
        BLIND: _AITask("Blind", AITaskEntityFeature.GENERATE_DATA),
    }
    assert await async_setup_component(hass, "ai_task", {})
    await _async_set_up_ai_tasks(hass, *ai_tasks.values())
    _prefer(hass, SEEING)
    return ai_tasks


async def test_the_default_ai_task_looks(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test the snapshot goes to the default AI Task, with the question."""
    assert TOOL in offered_tools(hass)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=" Camera.Front_Door ",
        question="Is there a package?",
    )

    assert not result.error
    assert result.data["question"] == "Is there a package?"
    assert result.data["ai_task_entity_id"] == SEEING
    [look] = result.data["cameras"]
    assert look["entity_id"] == FRONT_DOOR
    assert look["answer"] == "I see a parcel"
    assert look["snapshot_at"]

    [seen] = ai_tasks[SEEING].seen
    assert seen.instructions.endswith("Question: Is there a package?")
    assert "the camera 'Front door'" in seen.instructions
    assert seen.attachments == [
        (f"media-source://camera/{FRONT_DOOR}", "image/jpeg", b"a parcel")
    ]
    assert not ai_tasks[SEEING_TOO].seen


async def test_several_cameras_and_a_default_question(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test each camera is its own look, asked the default question once."""
    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=[FRONT_DOOR, GARAGE, FRONT_DOOR],
        ai_task_entity_id=SEEING_TOO,
    )

    assert not result.error
    assert result.data["ai_task_entity_id"] == SEEING_TOO
    assert [(look["entity_id"], look["answer"]) for look in result.data["cameras"]] == [
        (FRONT_DOOR, "I see a parcel"),
        (GARAGE, "I see an open door"),
    ]
    asked = [seen.instructions for seen in ai_tasks[SEEING_TOO].seen]
    assert all(
        instructions.endswith("Question: Describe what you see.")
        for instructions in asked
    )
    # Each camera is told which one it is.
    assert "the camera 'Front door'" in asked[0]
    assert "the camera 'Garage'" in asked[1]
    assert not ai_tasks[SEEING].seen


async def test_a_camera_that_cannot_be_looked_at_has_its_own_error(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    cameras: dict[str, _Camera],
    ai_tasks: dict[str, _AITask],
) -> None:
    """Test an unavailable, an off and a missing camera do not stop the others."""
    cameras[ATTIC].reach(available=False)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=[ATTIC, SHED, "camera.nowhere", GARAGE],
    )

    assert not result.error
    looks = {look["entity_id"]: look for look in result.data["cameras"]}
    assert "is unavailable" in looks[ATTIC]["error"]
    assert "Could not look through camera.shed" in looks[SHED]["error"]
    assert "is off" in looks[SHED]["error"]
    assert looks["camera.nowhere"]["error"] == "There is no camera camera.nowhere."
    assert looks[GARAGE]["answer"] == "I see an open door"
    for broken in (ATTIC, SHED, "camera.nowhere"):
        assert "answer" not in looks[broken]

    # Only the garage reached the AI service: the off camera failed on its
    # snapshot, and the unavailable one was not worth a call.
    assert [seen.attachments[0][2] for seen in ai_tasks[SEEING].seen] == [
        b"an open door"
    ]


async def test_a_camera_its_ai_service_fails_on_has_its_own_error(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test an error of the AI service's own SDK does not stop the others.

    The Google Generative AI integration uploads a picture before it turns
    errors into Home Assistant's, so its SDK's own error comes through.
    """
    ai_tasks[SEEING].refuses = {b"a parcel"}

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=[FRONT_DOOR, GARAGE]
    )

    assert not result.error
    looks = {look["entity_id"]: look for look in result.data["cameras"]}
    assert "The upload was refused" in looks[FRONT_DOOR]["error"]
    # What failed can quote a credential: it does not come out.
    assert "abcdef123456" not in looks[FRONT_DOOR]["error"]
    assert "answer" not in looks[FRONT_DOOR]
    assert looks[GARAGE]["answer"] == "I see an open door"


@pytest.mark.usefixtures("ai_tasks")
@pytest.mark.parametrize(
    ("entity_id", "refusal"),
    [
        ("light.porch", "'light.porch' is not a camera"),
        ([FRONT_DOOR, "image.doorbell"], "'image.doorbell' is not a camera"),
        ([], "Name a camera"),
        (
            [f"camera.number_{index}" for index in range(MAX_CAMERAS + 1)],
            f"{MAX_CAMERAS} is the most",
        ),
    ],
)
async def test_what_is_not_a_camera_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    entity_id: str | list[str],
    refusal: str,
) -> None:
    """Test only cameras are looked through, a handful at most."""
    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=entity_id)

    assert result.error
    assert refusal in result.data["error"]


@pytest.mark.usefixtures("cameras")
async def test_without_ai_task_it_says_how_to_get_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a home without AI Task is told how to set one up."""
    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR)

    assert result.error
    assert "There is no AI Task entity in this home" in result.data["error"]
    assert "Settings > Devices & services" in result.data["error"]


@pytest.mark.usefixtures("cameras")
async def test_without_an_ai_task_that_can_look_it_says_how_to_get_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test AI Task without an entity that takes pictures is refused."""
    assert await async_setup_component(hass, "ai_task", {})
    await _async_set_up_ai_tasks(
        hass, _AITask("Blind", AITaskEntityFeature.GENERATE_DATA)
    )

    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR)

    assert result.error
    assert "no AI Task entity in this home that can look" in result.data["error"]
    assert "Settings > Devices & services" in result.data["error"]


async def test_without_a_default_it_names_the_ones_that_can_look(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test no default picked is refused, naming what to pass instead."""
    _prefer(hass, None)

    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR)

    assert result.error
    assert "No AI Task entity is picked as the default" in result.data["error"]
    assert str([SEEING, SEEING_TOO]) in result.data["error"]
    assert not any(ai_task.seen for ai_task in ai_tasks.values())


async def test_each_camera_is_told_where_it_looks(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test each camera is asked with its name, area and floor, for its own view.

    The back garden camera, asked about the driveway, says it does not see
    the driveway, rather than "no car on the driveway".
    """
    floor = fr.async_get(hass).async_create("Ground floor")
    hall = ar.async_get(hass).async_create("Hall", floor_id=floor.floor_id)
    er.async_get(hass).async_update_entity(FRONT_DOOR, area_id=hall.id)

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=[FRONT_DOOR, GARAGE],
        question="Is there a car on the driveway?",
    )

    assert not result.error
    looks = {look["entity_id"]: look for look in result.data["cameras"]}
    assert looks[FRONT_DOOR] | {"snapshot_at": None} == {
        "entity_id": FRONT_DOOR,
        "name": "Front door",
        "area": "Hall",
        "floor": "Ground floor",
        "answer": "I see a parcel",
        "snapshot_at": None,
    }
    assert looks[GARAGE]["area"] is None
    assert looks[GARAGE]["floor"] is None

    front_door, garage = (seen.instructions for seen in ai_tasks[SEEING].seen)
    assert (
        "the camera 'Front door' in the area 'Hall' on the floor 'Ground floor'"
        in front_door
    )
    assert "the camera 'Garage'," in garage
    for instructions in (front_door, garage):
        assert "Answer only for what this camera can see" in instructions
        assert "say this camera does not show that" in instructions
        assert instructions.endswith("Question: Is there a car on the driveway?")


async def test_an_ai_task_for_evaluating_only_is_refused_for_what_it_lacks(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test one with attachments and evaluate, but no generating data, says so.

    Like `ai_task.openai_evaluation`, with supported features 10: it takes
    pictures, but only answers set questions with odds, never in words.
    """
    await _async_set_up_ai_tasks(
        hass,
        _AITask(
            "Evaluation",
            AITaskEntityFeature.SUPPORT_ATTACHMENTS | AITaskEntityFeature.EVALUATE,
        ),
    )

    result = await async_call_tool(
        hass,
        TOOL,
        hass_admin_user,
        entity_id=FRONT_DOOR,
        ai_task_entity_id="ai_task.evaluation",
    )

    assert result.error
    refusal = result.data["error"]
    assert "ai_task.evaluation cannot look at images" in refusal
    assert "it does not answer in words" in refusal
    assert "attachments" not in refusal
    assert str([SEEING, SEEING_TOO]) in refusal
    assert not any(ai_task.seen for ai_task in ai_tasks.values())


async def test_an_unavailable_ai_task_is_said_to_be_unavailable(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test an AI Task entity that is there but unavailable is named as such."""
    ai_tasks[SEEING].reach(available=False)

    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR)

    assert result.error
    refusal = result.data["error"]
    assert "Seeing (ai_task.seeing) is unavailable right now" in refusal
    assert "There is no AI Task entity" not in refusal
    # The one that is unavailable is no way out.
    assert str([SEEING_TOO]) in refusal
    assert not any(ai_task.seen for ai_task in ai_tasks.values())


async def test_an_ai_task_of_an_unloaded_integration_is_unavailable(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test an AI Task entity whose integration is not loaded is not called missing."""
    assert ai_tasks
    [entry] = hass.config_entries.async_entries("fake_brain")
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    result = await async_call_tool(hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR)

    assert result.error
    refusal = result.data["error"]
    assert "Seeing (ai_task.seeing) is unavailable" in refusal
    assert "its integration is not loaded" in refusal
    assert "There is no AI Task entity" not in refusal


@pytest.mark.parametrize(
    "case",
    [
        (BLIND, SEEING, "ai_task.blind cannot look at images"),
        (None, BLIND, "ai_task.blind cannot look at images"),
        ("ai_task.nowhere", SEEING, "There is no AI Task entity ai_task.nowhere"),
        ("light.porch", SEEING, "There is no AI Task entity light.porch"),
    ],
)
async def test_an_ai_task_that_cannot_look_is_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    ai_tasks: dict[str, _AITask],
    case: tuple[str | None, str, str],
) -> None:
    """Test an AI Task entity without attachments is refused, picked or default."""
    chosen, default, refusal = case
    _prefer(hass, default)
    arguments = {} if chosen is None else {"ai_task_entity_id": chosen}

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=FRONT_DOOR, **arguments
    )

    assert result.error
    assert refusal in result.data["error"]
    assert not any(ai_task.seen for ai_task in ai_tasks.values())


async def test_a_camera_the_user_may_not_see_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, ai_tasks: dict[str, _AITask]
) -> None:
    """Test AI Task's own check refuses a camera the user may not read."""
    hass_admin_user.mock_policy({"entities": {"entity_ids": {GARAGE: True}}})

    result = await async_call_tool(
        hass, TOOL, hass_admin_user, entity_id=[FRONT_DOOR, GARAGE]
    )

    assert not result.error
    looks = {look["entity_id"]: look for look in result.data["cameras"]}
    assert looks[FRONT_DOOR]["error"].startswith(
        "This user may not see camera.front_door"
    )
    assert looks[GARAGE]["answer"] == "I see an open door"
    assert len(ai_tasks[SEEING].seen) == 1


@pytest.mark.usefixtures("ai_tasks")
async def test_who_is_not_a_signed_in_administrator_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Test a camera is people's business: no user, or no administrator, no look."""
    assert hass_admin_user

    result = await async_call_tool(hass, TOOL, None, entity_id=FRONT_DOOR)
    assert result.error
    assert "signed-in administrator" in result.data["error"]

    result = await async_call_tool(
        hass, TOOL, hass_read_only_user, entity_id=FRONT_DOOR
    )
    assert result.error
    assert "for administrators only" in result.data["error"]
