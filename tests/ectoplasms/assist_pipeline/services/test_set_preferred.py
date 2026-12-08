"""Tests for the assist_pipeline.set_preferred action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, flush_store

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import AssistPipelineSelector
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.assist_pipeline.services import (
    set_preferred,
)
from custom_components.spook.assist.tools import pipeline_data, preferred_pipeline_id
import pytest
from tests.tool_helpers import async_call_tool, async_set_up_spook_tools

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")

_LOCAL = "Local voice"


@pytest.fixture(autouse=True)
async def assist(hass: HomeAssistant) -> None:
    """Set up Assist with a second pipeline, and register the action and tools."""
    await async_set_up_spook_tools(hass)
    assert await async_setup_component(hass, "assist_pipeline", {})
    await _async_pipeline(hass, _LOCAL)
    assert set_preferred.SpookService(hass).async_register()


async def _async_pipeline(hass: HomeAssistant, name: str) -> str:
    """Add a pipeline by this name, and return its ID."""
    pipeline = await pipeline_data(hass).pipeline_store.async_create_item(
        {
            "conversation_engine": "conversation.home_assistant",
            "conversation_language": "en",
            "language": "en",
            "name": name,
            "stt_engine": None,
            "stt_language": None,
            "tts_engine": None,
            "tts_language": None,
            "tts_voice": None,
            "wake_word_entity": None,
            "wake_word_id": None,
        }
    )
    return pipeline.id


def _pipeline_id(hass: HomeAssistant, name: str) -> str:
    """Return the ID of the pipeline by this name."""
    return next(
        pipeline.id
        for pipeline in pipeline_data(hass).pipeline_store.async_items()
        if pipeline.name == name
    )


async def _async_set_preferred(
    hass: HomeAssistant, user: MockUser | None, pipeline: str | None
) -> dict[str, Any]:
    """Call the action as this user, or as an automation, and return its response."""
    return await hass.services.async_call(
        "assist_pipeline",
        "set_preferred",
        {} if pipeline is None else {"pipeline": pipeline},
        blocking=True,
        context=Context(user_id=None if user is None else user.id),
        return_response=True,
    )


async def test_switches_by_id_and_survives_a_reload(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_storage: dict[str, Any]
) -> None:
    """Test the ID the pipeline selector hands over, stored as Assist reads it."""
    default_id = preferred_pipeline_id(hass)
    local_id = _pipeline_id(hass, _LOCAL)
    store = pipeline_data(hass).pipeline_store

    # Written out first: a save still pending from setting up would carry
    # the switch along, also when the action never asked for one.
    await flush_store(store.store)

    response = await _async_set_preferred(
        hass, hass_admin_user, AssistPipelineSelector()(local_id)
    )

    assert response == {
        "pipeline": {"pipeline_id": local_id, "name": _LOCAL},
        "previous": {"pipeline_id": default_id, "name": "Home Assistant"},
        "changed": True,
    }
    assert preferred_pipeline_id(hass) == local_id

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.pipeline import (  # noqa: PLC0415
        async_setup_pipeline_store,
    )

    await flush_store(store.store)
    assert hass_storage["assist_pipeline.pipelines"]["data"]["preferred_item"] == (
        local_id
    )
    reloaded = await async_setup_pipeline_store(hass)
    assert reloaded.pipeline_store.async_get_preferred_item() == local_id


async def test_switches_by_name(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the name as the voice assistants page shows it, in any case."""
    response = await _async_set_preferred(hass, hass_admin_user, " local VOICE ")

    assert response["changed"] is True
    assert preferred_pipeline_id(hass) == _pipeline_id(hass, _LOCAL)


async def test_an_id_wins_over_a_name(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a pipeline named after the ID of another one does not take its place."""
    local_id = _pipeline_id(hass, _LOCAL)
    store = pipeline_data(hass).pipeline_store
    settings = store.data[preferred_pipeline_id(hass)].to_json()
    del settings["id"]
    await store.async_update_item(
        preferred_pipeline_id(hass), {**settings, "name": local_id}
    )

    await _async_set_preferred(hass, hass_admin_user, local_id)

    assert preferred_pipeline_id(hass) == local_id


async def test_switching_back_with_the_response(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the previous pipeline of the response brings it back."""
    default_id = preferred_pipeline_id(hass)
    response = await _async_set_preferred(hass, hass_admin_user, _LOCAL)

    back = await _async_set_preferred(
        hass, hass_admin_user, response["previous"]["pipeline_id"]
    )

    assert back["changed"] is True
    assert preferred_pipeline_id(hass) == default_id


async def test_preferred_already_writes_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the preferred one again changes and stores nothing."""
    default_id = preferred_pipeline_id(hass)
    store = pipeline_data(hass).pipeline_store

    with patch.object(store.store, "async_delay_save") as save:
        response = await _async_set_preferred(hass, hass_admin_user, "Home Assistant")

    save.assert_not_called()
    assert response == {
        "pipeline": {"pipeline_id": default_id, "name": "Home Assistant"},
        "previous": {"pipeline_id": default_id, "name": "Home Assistant"},
        "changed": False,
    }


async def test_unknown_pipeline_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a pipeline that is not there, named in the error."""
    default_id = preferred_pipeline_id(hass)

    with pytest.raises(ServiceValidationError, match="Kitchen voice") as raised:
        await _async_set_preferred(hass, hass_admin_user, "Kitchen voice")

    assert raised.value.translation_key == "assist_pipeline_not_found"
    assert "Settings > Voice assistants" in str(raised.value)
    assert preferred_pipeline_id(hass) == default_id


@pytest.mark.parametrize("pipeline", [None, "", "  "])
async def test_no_pipeline_picked(
    hass: HomeAssistant, hass_admin_user: MockUser, pipeline: str | None
) -> None:
    """Test the editor's Preferred pipeline, which stores nothing, is explained."""
    default_id = preferred_pipeline_id(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _async_set_preferred(hass, hass_admin_user, pipeline)

    assert raised.value.translation_key == "assist_pipeline_preferred_not_picked"
    assert "pick the pipeline to make preferred" in str(raised.value)
    assert preferred_pipeline_id(hass) == default_id


async def test_the_exact_name_first(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a name in the same capitals wins over one in other capitals."""
    await _async_pipeline(hass, "Kitchen")
    lower_id = await _async_pipeline(hass, "kitchen")

    await _async_set_preferred(hass, hass_admin_user, "kitchen")

    assert preferred_pipeline_id(hass) == lower_id


@pytest.mark.parametrize(
    ("names", "wanted"),
    [(("Kitchen", "Kitchen"), "Kitchen"), (("Kitchen", "KITCHEN"), "kitchen")],
)
async def test_a_name_of_more_than_one_refused(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    names: tuple[str, str],
    wanted: str,
) -> None:
    """Test a name that fits two pipelines is refused, with both IDs."""
    default_id = preferred_pipeline_id(hass)
    ids = [await _async_pipeline(hass, name) for name in names]

    with pytest.raises(ServiceValidationError) as raised:
        await _async_set_preferred(hass, hass_admin_user, wanted)

    assert raised.value.translation_key == "assist_pipeline_name_ambiguous"
    assert all(pipeline_id in str(raised.value) for pipeline_id in ids)
    assert preferred_pipeline_id(hass) == default_id

    result = await async_call_tool(
        hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline=wanted
    )
    assert result.error
    assert all(pipeline_id in result.data["error"] for pipeline_id in ids)
    assert preferred_pipeline_id(hass) == default_id


async def test_an_automation_without_a_user(hass: HomeAssistant) -> None:
    """Test a call without a user, as an automation makes it, switches."""
    response = await _async_set_preferred(hass, None, _LOCAL)

    assert response["changed"] is True
    assert preferred_pipeline_id(hass) == _pipeline_id(hass, _LOCAL)


async def test_admin_only(hass: HomeAssistant, hass_read_only_user: MockUser) -> None:
    """Test only an admin switches it, as on the voice assistants page."""
    default_id = preferred_pipeline_id(hass)

    with pytest.raises(Unauthorized):
        await _async_set_preferred(hass, hass_read_only_user, _LOCAL)

    assert preferred_pipeline_id(hass) == default_id


async def test_a_voice_device_on_preferred_follows(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a pipeline select on preferred follows, one on a pipeline stays.

    Read the way Assist reads them at the start of every voice command.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.pipeline import (  # noqa: PLC0415
        async_get_pipeline,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.select import (  # noqa: PLC0415
        get_chosen_pipeline,
    )

    default_id = preferred_pipeline_id(hass)
    entry = MockConfigEntry(domain="satellite")
    entry.add_to_hass(hass)
    for device, option in (("hallway", "preferred"), ("kitchen", "Home Assistant")):
        select = er.async_get(hass).async_get_or_create(
            "select", "satellite", f"{device}-pipeline", config_entry=entry
        )
        hass.states.async_set(select.entity_id, option)

    def pipeline_of(device: str) -> str:
        """Return the pipeline a voice command on this device runs."""
        chosen = get_chosen_pipeline(hass, "satellite", device)
        return async_get_pipeline(hass, chosen).id

    await _async_set_preferred(hass, hass_admin_user, _LOCAL)

    assert pipeline_of("hallway") == _pipeline_id(hass, _LOCAL)
    assert pipeline_of("kitchen") == default_id


async def test_the_tool_shares_the_action(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the assistant tool switches the same way, and writes nothing twice."""
    store = pipeline_data(hass).pipeline_store

    result = await async_call_tool(
        hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline=_LOCAL
    )

    assert result.data["action"] == "set_preferred"
    assert "changed" not in result.data
    assert preferred_pipeline_id(hass) == _pipeline_id(hass, _LOCAL)

    with patch.object(store.store, "async_delay_save") as save:
        result = await async_call_tool(
            hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline=_LOCAL
        )

    assert result.data["action"] == "nothing_changed"
    save.assert_not_called()
