"""Tests for the tools about voice: exposure, pipelines, sentences, setup."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import ANY

from pytest_homeassistant.common import MockConfigEntry, MockUser

from homeassistant.components.homeassistant.exposed_entities import (
    async_expose_entity,
)
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import CoreState
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.entityfilter import FILTER_SCHEMA
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.conversation.tools import test_sentence
from custom_components.spook.assist.tools import (
    STATUS_NOTES,
    is_exposed,
    pipeline_data,
    pipelines,
    preferred_pipeline_id,
)
import pytest
from tests.tool_helpers import (
    async_call_tool,
    async_set_up_spook_tools,
    offered_tools,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    await async_set_up_spook_tools(hass)


@pytest.fixture
async def assist(hass: HomeAssistant) -> None:
    """Set up Assist, with its pipelines and the built-in agent."""
    assert await async_setup_component(hass, "assist_pipeline", {})


@pytest.fixture
def house(hass: HomeAssistant) -> None:
    """Fill the house with a little of everything an assistant can reach."""
    hass.states.async_set("light.kitchen", "off", {"friendly_name": "Kitchen light"})
    # Locks are never exposed on their own: somebody chose this one.
    hass.states.async_set("lock.front_door", "locked", {"friendly_name": "Front door"})
    async_expose_entity(hass, "conversation", "lock.front_door", should_expose=True)
    hass.states.async_set(
        "cover.garage",
        "closed",
        {"friendly_name": "Garage door", "device_class": "garage"},
    )
    hass.states.async_set(
        "sensor.living_room_temperature",
        "21",
        {"friendly_name": "Living room temperature", "device_class": "temperature"},
    )
    # Not exposed on its own: sensors only are with a device class like that.
    hass.states.async_set("sensor.power", "120", {"friendly_name": "Power"})


# Exposure.


@pytest.mark.usefixtures("house")
async def test_exposure_audit_puts_what_lets_people_in_first(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the lock before the garage door, and counts per domain."""
    result = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)

    assert not result.error
    # Without Home Assistant Cloud, Assist is the only assistant there is.
    [assist] = result.data["assistants"]
    assert assist["assistant"] == "conversation"
    assert assist["name"] == "Assist"
    assert assist["expose_new_entities"] is True
    assert assist["per_domain"] == {"cover": 1, "light": 1, "lock": 1, "sensor": 1}
    assert assist["exposed"] == sum(assist["per_domain"].values())
    assert assist["sensitive_total"] == len(assist["sensitive"])
    assert assist["sensitive"] == [
        {"entity_id": "lock.front_door", "name": "Front door"},
        {"entity_id": "cover.garage", "name": "Garage door", "device_class": "garage"},
    ]
    assert "entities" not in assist
    assert "next" not in result.data


async def test_exposure_audit_stores_nothing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a question does not write the default into the registry.

    Home Assistant's own check stores what it worked out for an entity
    nobody set. Asking what is exposed should not change the settings.
    """
    entity = er.async_get(hass).async_get_or_create("light", "test", "kitchen")
    hass.states.async_set(entity.entity_id, "off")

    result = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)

    assert result.data["assistants"][0]["per_domain"] == {"light": 1}
    assert "conversation" not in er.async_get(hass).async_get(entity.entity_id).options


@pytest.mark.usefixtures("house")
async def test_exposure_audit_lists_a_domain(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the entities of one domain, cut at the limit with a next line."""
    result = await async_call_tool(
        hass, "spook__exposure_audit", hass_admin_user, domain="Sensor", limit=1
    )

    [assist] = result.data["assistants"]
    assert assist["domain"] == "sensor"
    assert assist["domain_total"] == 1
    assert assist["entities"] == [
        {
            "entity_id": "sensor.living_room_temperature",
            "name": "Living room temperature",
            "device_class": "temperature",
        }
    ]
    # Two sensitive ones, and a limit of one.
    assert len(assist["sensitive"]) == 1
    assert "higher limit" in result.data["next"]


def _cloud(
    hass: HomeAssistant,
    *,
    google_filter: dict[str, Any] | None = None,
    **changed: bool,
) -> None:
    """Set up a stand-in Home Assistant Cloud, with the parts Spook reads.

    Signed in, with a subscription that runs and both assistants on, unless
    told otherwise by logged_in, expired, alexa or google.
    """
    state = {
        "logged_in": True,
        "expired": False,
        "alexa": True,
        "google": True,
        **changed,
    }
    hass.config.components.add("cloud")
    hass.data["cloud"] = SimpleNamespace(
        is_logged_in=state["logged_in"],
        subscription_expired=state["expired"],
        client=SimpleNamespace(
            prefs=SimpleNamespace(
                alexa_enabled=state["alexa"], google_enabled=state["google"]
            ),
            alexa_user_config={"filter": FILTER_SCHEMA({})},
            google_user_config={"filter": FILTER_SCHEMA(google_filter or {})},
        ),
    )


async def test_exposure_audit_of_a_cloud_assistant_without_the_cloud(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test asking for Alexa without Home Assistant Cloud says why it is empty."""
    result = await async_call_tool(
        hass, "spook__exposure_audit", hass_admin_user, assistant="cloud.alexa"
    )

    assert not result.error
    [alexa] = result.data["assistants"]
    assert alexa["status"] == "cloud_not_set_up"
    assert "exposed" not in alexa


async def test_exposure_audit_counts_the_cloud_only_where_it_reaches(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Alexa is counted, and Google Assistant, decided by YAML, is not.

    Alexa exposes nothing new on its own, so nothing is exposed to it.
    """
    _cloud(hass, google_filter={"include_domains": ["light"]})
    hass.states.async_set("light.kitchen", "off")

    result = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)

    audits = {audit["assistant"]: audit for audit in result.data["assistants"]}
    assert audits["conversation"]["exposed"] == 1
    assert audits["cloud.alexa"]["status"] == "in_use"
    assert audits["cloud.alexa"]["exposed"] == 0
    google = audits["cloud.google_assistant"]
    assert google["status"] == "yaml_filter"
    assert "exposed" not in google
    assert "YAML" in google["note"]


@pytest.mark.parametrize(
    ("cloud", "status"),
    [
        ({"logged_in": False}, "not_signed_in"),
        ({"expired": True}, "subscription_expired"),
        ({"alexa": False, "google": False}, "switched_off"),
    ],
)
async def test_exposure_audit_does_not_count_a_cloud_that_reaches_nothing(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    cloud: dict[str, Any],
    status: str,
) -> None:
    """Test a loaded cloud is not a set up one: signed out, or switched off."""
    _cloud(hass, **cloud)

    result = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)

    audits = {audit["assistant"]: audit for audit in result.data["assistants"]}
    for assistant in ("cloud.alexa", "cloud.google_assistant"):
        assert audits[assistant]["status"] == status
        assert "exposed" not in audits[assistant]


@pytest.mark.usefixtures("house")
async def test_set_exposure_hides_and_says_what_changed(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test hiding, hiding again, and an entity that is not there."""
    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.front_door", "light.kitchen", "lock.back_door"],
        expose=False,
    )

    assert not result.error
    assert result.data["action"] == "hidden"
    assert result.data["changed"] == [
        {"entity_id": "lock.front_door", "assistant": "conversation"},
        {"entity_id": "light.kitchen", "assistant": "conversation"},
    ]
    assert result.data["already_that_way"] == []
    assert result.data["not_found"] == ["lock.back_door"]

    audit = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)
    assert audit.data["assistants"][0]["per_domain"] == {"cover": 1, "sensor": 1}

    again = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.front_door"],
        expose=False,
    )
    assert again.data["changed"] == []
    assert again.data["already_that_way"] == [
        {"entity_id": "lock.front_door", "assistant": "conversation"}
    ]
    assert "not_found" not in again.data


@pytest.mark.usefixtures("house")
async def test_set_exposure_exposes(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a sensor nobody exposed, exposed on request."""
    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["sensor.power"],
        expose=True,
    )

    assert result.data["action"] == "exposed"
    assert result.data["changed"] == [
        {"entity_id": "sensor.power", "assistant": "conversation"}
    ]
    audit = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)
    assert audit.data["assistants"][0]["per_domain"]["sensor"] == len(
        ["sensor.living_room_temperature", "sensor.power"]
    )


@pytest.mark.usefixtures("house")
async def test_set_exposure_lists_a_lock_before_exposing_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test exposing what lets people in changes nothing until confirmed."""
    hass.states.async_set("lock.back_door", "locked", {"friendly_name": "Back door"})
    arguments = {"entity_ids": ["lock.back_door", "sensor.power"], "expose": True}

    listed = await async_call_tool(
        hass, "spook__set_exposure", hass_admin_user, **arguments
    )

    assert not listed.error, listed.data
    assert listed.data["action"] == "nothing_changed"
    assert listed.data["sensitive"] == [
        {
            "entity_id": "lock.back_door",
            "name": "Back door",
            "assistant": "conversation",
        }
    ]
    assert listed.data["confirm"]
    # Nothing at all, not even the sensor that needed no yes.
    assert not is_exposed(hass, "conversation", "lock.back_door")
    assert not is_exposed(hass, "conversation", "sensor.power")

    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        **arguments,
        confirm=listed.data["confirm"],
    )

    assert not result.error, result.data
    assert result.data["action"] == "exposed"
    assert is_exposed(hass, "conversation", "lock.back_door")
    assert is_exposed(hass, "conversation", "sensor.power")


@pytest.mark.usefixtures("house")
async def test_set_exposure_exposes_no_lock_in_one_step(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a single call never exposes a lock, alarm, cover or camera."""
    hass.states.async_set("camera.hall", "idle")
    hass.states.async_set("alarm_control_panel.house", "armed_away")

    for entity_id in ("camera.hall", "alarm_control_panel.house"):
        result = await async_call_tool(
            hass,
            "spook__set_exposure",
            hass_admin_user,
            entity_ids=[entity_id],
            expose=True,
        )

        assert result.data["action"] == "nothing_changed"
        assert not is_exposed(hass, "conversation", entity_id)


@pytest.mark.usefixtures("house")
async def test_set_exposure_refuses_a_confirm_of_another_list(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a token goes with its list: other entities, or a changed house."""
    hass.states.async_set("lock.back_door", "locked")
    hass.states.async_set("camera.hall", "idle")

    listed = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.back_door"],
        expose=True,
    )

    # The token of one lock, for a lock and a camera.
    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.back_door", "camera.hall"],
        expose=True,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert "Nothing was changed" in result.data["error"]
    assert not is_exposed(hass, "conversation", "lock.back_door")
    assert not is_exposed(hass, "conversation", "camera.hall")

    # The list of a lock and a camera, and the camera exposed since.
    listed = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.back_door", "camera.hall"],
        expose=True,
    )
    async_expose_entity(hass, "conversation", "camera.hall", should_expose=True)

    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.back_door", "camera.hall"],
        expose=True,
        confirm=listed.data["confirm"],
    )

    assert result.error
    assert not is_exposed(hass, "conversation", "lock.back_door")


@pytest.mark.usefixtures("house")
async def test_set_exposure_stores_what_already_was_that_way(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a default that matches is stored, so new defaults cannot flip it."""
    entity = er.async_get(hass).async_get_or_create("light", "test", "hall")
    hass.states.async_set(entity.entity_id, "off")

    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=[entity.entity_id],
        expose=True,
    )

    assert result.data["changed"] == []
    assert result.data["already_that_way"] == [
        {"entity_id": entity.entity_id, "assistant": "conversation"}
    ]
    options = er.async_get(hass).async_get(entity.entity_id).options
    assert options["conversation"]["should_expose"] is True


@pytest.mark.usefixtures("house")
async def test_set_exposure_leaves_what_yaml_decides(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test nothing is written or reported changed where a YAML filter decides."""
    _cloud(hass, google_filter={"include_domains": ["light"]})
    arguments = {
        "entity_ids": ["lock.front_door"],
        "expose": True,
        "assistants": ["cloud.alexa", "cloud.google_assistant"],
    }

    # A lock, so the list comes first: only Alexa gets it written.
    listed = await async_call_tool(
        hass, "spook__set_exposure", hass_admin_user, **arguments
    )
    assert listed.data["sensitive"] == [
        {
            "entity_id": "lock.front_door",
            "name": "Front door",
            "assistant": "cloud.alexa",
        }
    ]

    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        **arguments,
        confirm=listed.data["confirm"],
    )

    assert not result.error
    assert result.data["changed"] == [
        {"entity_id": "lock.front_door", "assistant": "cloud.alexa"}
    ]
    assert result.data["assistants_not_in_use"] == {
        "cloud.google_assistant": {
            "status": "yaml_filter",
            "note": STATUS_NOTES["yaml_filter"],
        }
    }
    assert not is_exposed(hass, "cloud.google_assistant", "lock.front_door")


@pytest.mark.usefixtures("house")
async def test_yaml_decides_whatever_state_the_cloud_is_in(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a signed out cloud still leaves what a YAML filter decides alone."""
    _cloud(hass, logged_in=False, google_filter={"include_domains": ["light"]})

    audit = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)
    statuses = {row["assistant"]: row["status"] for row in audit.data["assistants"]}
    assert statuses["cloud.google_assistant"] == "yaml_filter"
    assert statuses["cloud.alexa"] == "not_signed_in"

    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.front_door"],
        expose=True,
        assistants=["cloud.google_assistant"],
    )

    assert result.data["changed"] == []
    assert result.data["already_that_way"] == []
    assert not is_exposed(hass, "cloud.google_assistant", "lock.front_door")


@pytest.mark.usefixtures("house")
async def test_set_exposure_refuses_a_cloud_assistant_without_the_cloud(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test nothing changes for any assistant when one of them is not there."""
    result = await async_call_tool(
        hass,
        "spook__set_exposure",
        hass_admin_user,
        entity_ids=["lock.front_door"],
        expose=False,
        assistants=["conversation", "cloud.alexa"],
    )

    assert result.error
    assert "Nothing was changed" in result.data["error"]
    audit = await async_call_tool(hass, "spook__exposure_audit", hass_admin_user)
    assert audit.data["assistants"][0]["per_domain"]["lock"] == 1


@pytest.mark.usefixtures("house")
async def test_set_exposure_is_for_a_signed_in_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test no change for a user who is not an administrator, or for nobody."""
    for user in (hass_read_only_user, None):
        result = await async_call_tool(
            hass,
            "spook__set_exposure",
            user,
            entity_ids=["lock.front_door"],
            expose=False,
        )
        assert result.error

    audit = await async_call_tool(hass, "spook__exposure_audit", None)
    assert audit.data["assistants"][0]["per_domain"]["lock"] == 1


# Pipelines.


def test_the_voice_tools_wait_for_assist(hass: HomeAssistant) -> None:
    """Test no pipeline or sentence tools without Assist."""
    offered = offered_tools(hass)

    assert {"spook__exposure_audit", "spook__set_exposure"} <= offered
    assert not offered & {
        "spook__list_pipelines",
        "spook__pipeline_runs",
        "spook__test_sentence",
        "spook__assistant_setup_check",
        "spook__list_conversation_agents",
        "spook__update_conversation_agent",
    }


@pytest.mark.usefixtures("assist")
async def test_list_pipelines(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the default pipeline, and one with engines that are gone."""
    store = pipeline_data(hass).pipeline_store
    await store.async_create_item(
        {
            "conversation_engine": "conversation.home_assistant",
            "conversation_language": "nl",
            "language": "nl",
            "name": "Keuken",
            "stt_engine": "stt.gone",
            "stt_language": "nl",
            # A provider, from before engines were entities.
            "tts_engine": "cloud",
            "tts_language": "nl-NL",
            "tts_voice": "ColetteNeural",
            "wake_word_entity": None,
            "wake_word_id": None,
            "prefer_local_intents": True,
        }
    )

    result = await async_call_tool(hass, "spook__list_pipelines", hass_admin_user)

    assert not result.error
    default, kitchen = result.data["pipelines"]
    assert result.data["total"] == len(result.data["pipelines"])
    assert default["preferred"] is True
    assert default["pipeline_id"] == preferred_pipeline_id(hass)
    assert default["conversation"]["engine"] == "conversation.home_assistant"
    assert default["conversation"]["found"] is True
    assert default["speech_to_text"] is None
    assert default["devices"] == []

    assert kitchen["name"] == "Keuken"
    assert kitchen["preferred"] is False
    assert kitchen["conversation"]["prefer_local_intents"] is True
    assert kitchen["speech_to_text"] == {
        "engine": "stt.gone",
        "language": "nl",
        "name": None,
        "found": False,
    }
    assert kitchen["text_to_speech"] == {
        "engine": "cloud",
        "language": "nl-NL",
        "voice": "ColetteNeural",
    }


def _record_run(hass: HomeAssistant, pipeline_id: str, *events: Any) -> str:
    """Record a run the way Assist keeps one for its debug page."""
    # Where both live, also after Home Assistant 2027.1 took them out of
    # the pipeline module (home-assistant/core#197568).
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.models import (  # noqa: PLC0415
        PipelineEvent,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.runtime import (  # noqa: PLC0415
        PipelineRunDebug,
    )

    run = PipelineRunDebug()
    for event_type, data in events:
        run.events.append(PipelineEvent(event_type, data))

    runs = pipeline_data(hass).pipeline_debug.setdefault(pipeline_id, {})
    run_id = f"run{len(runs)}"
    runs[run_id] = run
    return run_id


def _response(response_type: str, speech: str, **data: Any) -> dict[str, Any]:
    """Return the end of the conversation step, with what the agent said."""
    return {
        "processed_locally": True,
        "intent_output": {
            "response": {
                "response_type": response_type,
                "speech": {"plain": {"speech": speech}},
                "data": data,
            }
        },
    }


@pytest.fixture
def runs(
    hass: HomeAssistant,
    assist: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> dict[str, str]:
    """Record an ok run, one the agent could not handle, and one that failed."""
    pipeline_id = preferred_pipeline_id(hass)
    start = ("run-start", {"language": "en", "satellite_id": "assist_satellite.hall"})
    return {
        "ok": _record_run(
            hass,
            pipeline_id,
            start,
            ("stt-start", {}),
            ("stt-end", {"stt_output": {"text": "Turn on the light"}}),
            ("intent-start", {"engine": "conversation.home_assistant"}),
            ("intent-end", _response("action_done", "Turned on the light")),
            ("run-end", None),
        ),
        "not_handled": _record_run(
            hass,
            pipeline_id,
            start,
            ("intent-start", {"intent_input": "Make me coffee"}),
            (
                "intent-end",
                _response("error", "Sorry, I am not aware", code="no_intent_match"),
            ),
            ("run-end", None),
        ),
        "error": _record_run(
            hass,
            pipeline_id,
            start,
            ("stt-start", {}),
            ("error", {"code": "stt-no-text-recognized", "message": "No text"}),
            ("run-end", None),
        ),
    }


async def test_pipeline_runs_say_where_one_went_wrong(
    hass: HomeAssistant, hass_admin_user: MockUser, runs: dict[str, str]
) -> None:
    """Test newest first, each with its outcome and the step it failed in."""
    result = await async_call_tool(hass, "spook__pipeline_runs", hass_admin_user)

    assert not result.error
    assert result.data["total"] == len(runs)
    by_id = {row["run_id"]: row for row in result.data["runs"]}

    ok = by_id[runs["ok"]]
    assert ok["outcome"] == "ok"
    assert ok["pipeline"] == "Home Assistant"
    assert ok["satellite_id"] == "assist_satellite.hall"
    assert ok["heard"] == "Turn on the light"
    assert ok["answer"] == "Turned on the light"
    assert ok["steps"] == ["speech_to_text", "conversation"]

    not_handled = by_id[runs["not_handled"]]
    assert not_handled["outcome"] == "not_handled"
    assert not_handled["text"] == "Make me coffee"
    assert not_handled["error"] == {"step": "conversation", "code": "no_intent_match"}

    failed = by_id[runs["error"]]
    assert failed["outcome"] == "error"
    assert failed["error"] == {
        "step": "speech_to_text",
        "code": "stt-no-text-recognized",
        "message": "No text",
    }

    problems = await async_call_tool(
        hass,
        "spook__pipeline_runs",
        hass_admin_user,
        pipeline="home assistant",
        only_problems=True,
        limit=1,
    )
    assert problems.data["total"] == len(runs) - 1
    assert problems.data["runs"][0]["outcome"] != "ok"
    assert "1 more" in problems.data["next"]


@pytest.mark.usefixtures("assist")
async def test_pipeline_runs_of_an_agent_used_as_a_pipeline(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test runs Assist keeps under an agent's entity ID are there, and findable."""
    run_id = _record_run(
        hass,
        "conversation.home_assistant",
        ("run-start", {"language": "en"}),
        ("run-end", None),
    )

    result = await async_call_tool(hass, "spook__pipeline_runs", hass_admin_user)

    [run] = result.data["runs"]
    assert run["run_id"] == run_id
    assert run["pipeline_id"] == "conversation.home_assistant"

    result = await async_call_tool(
        hass,
        "spook__pipeline_runs",
        hass_admin_user,
        pipeline="conversation.home_assistant",
    )
    assert not result.error
    assert [run["run_id"] for run in result.data["runs"]] == [run_id]


@pytest.mark.usefixtures("assist")
async def test_pipeline_runs_without_runs_or_pipeline(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an empty list says why, and an unknown pipeline is refused."""
    result = await async_call_tool(hass, "spook__pipeline_runs", hass_admin_user)
    assert result.data["runs"] == []
    assert "since Home Assistant started" in result.data["hint"]

    result = await async_call_tool(
        hass, "spook__pipeline_runs", hass_admin_user, pipeline="Nope"
    )
    assert result.error
    assert "spook__list_pipelines" in result.data["error"]


@pytest.mark.usefixtures("runs")
async def test_pipeline_runs_are_not_told_without_a_user(hass: HomeAssistant) -> None:
    """Test what people said is only told to a signed-in administrator."""
    result = await async_call_tool(hass, "spook__pipeline_runs", None)

    assert result.error
    assert "people" in result.data["error"]


# Sentences.


@pytest.mark.usefixtures("assist", "house")
async def test_a_sentence_is_understood_without_being_run(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the intent and the target, and the light still off."""
    assert await async_setup_component(hass, "intent", {})
    assert await async_setup_component(hass, "light", {})

    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="turn on the kitchen light",
    )

    assert not result.error
    assert result.data["nothing_was_run"] is True
    assert result.data["match"] is True
    assert result.data["intent"] == {"name": "HassTurnOn"}
    assert result.data["source"] == "builtin"
    assert result.data["targets"] == {"light.kitchen": {"matched": True}}
    assert hass.states.get("light.kitchen").state == "off"


@pytest.mark.usefixtures("assist")
async def test_a_sentence_with_many_targets_is_cut_short(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the targets are capped, with a count of the rest."""
    assert await async_setup_component(hass, "intent", {})
    assert await async_setup_component(hass, "light", {})
    kitchen = ar.async_get(hass).async_create("Kitchen")
    for name in ("ceiling", "counter"):
        light = er.async_get(hass).async_get_or_create("light", "test", name)
        er.async_get(hass).async_update_entity(light.entity_id, area_id=kitchen.id)
        hass.states.async_set(light.entity_id, "off")
    monkeypatch.setattr(test_sentence, "MAX_TARGETS", 1)

    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="turn on the lights in the kitchen",
    )

    assert result.data["match"] is True
    assert len(result.data["targets"]) == 1
    assert result.data["targets_left_out"] == 1


@pytest.mark.usefixtures("assist")
async def test_a_sentence_in_a_language_the_agent_does_not_speak(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a language without sentences is named, not read as no match."""
    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="turn on the kitchen light",
        language="tlh",
    )

    assert result.error
    assert "'tlh'" in result.data["error"]


@pytest.mark.usefixtures("assist")
async def test_a_sentence_that_is_not_understood(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a sentence the built-in agent cannot place at all."""
    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="florp the wibble quietly",
    )

    assert not result.error
    assert result.data["match"] is False
    assert "custom sentence" in result.data["hint"]
    assert "preferred_agent" not in result.data


async def test_a_sentence_without_pipelines(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test conversation set up without Assist pipelines still answers."""
    assert await async_setup_component(hass, "conversation", {})
    assert "assist_pipeline" not in hass.config.components

    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="florp the wibble quietly",
    )

    assert not result.error
    assert "preferred_agent" not in result.data


@pytest.mark.usefixtures("assist")
async def test_a_sentence_says_when_people_talk_to_another_agent(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the agent of the preferred pipeline is named when it is not the built-in one."""
    hass.states.async_set("conversation.openai", "on", {"friendly_name": "ChatGPT"})
    store = pipeline_data(hass).pipeline_store
    chatty = await store.async_create_item(
        {
            "conversation_engine": "conversation.openai",
            "conversation_language": "en",
            "language": "en",
            "name": "Chatty",
            "stt_engine": None,
            "stt_language": None,
            "tts_engine": None,
            "tts_language": None,
            "tts_voice": None,
            "wake_word_entity": None,
            "wake_word_id": None,
            "prefer_local_intents": False,
        }
    )
    store.async_set_preferred_item(chatty.id)

    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="florp the wibble quietly",
    )

    assert not result.error
    assert result.data["preferred_agent"] == {
        "pipeline": "Chatty",
        "agent": "conversation.openai",
        "name": "ChatGPT",
        "prefer_local_intents": False,
    }


@pytest.mark.usefixtures("assist", "house")
async def test_a_sentence_that_only_nearly_matched_has_no_intent(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a name Home Assistant does not know gives no intent to run.

    Home Assistant still names the intent it got closest to. That comes
    apart, so it does not read as what saying it would do.
    """
    assert await async_setup_component(hass, "intent", {})
    assert await async_setup_component(hass, "light", {})

    result = await async_call_tool(
        hass,
        "spook__test_sentence",
        hass_admin_user,
        sentence="turn on the banana",
    )

    assert not result.error, result.data
    assert result.data["match"] is False
    assert result.data["intent"] is None
    assert result.data["closest_intent"] == {"name": "HassTurnOn"}
    assert result.data["unmatched_slots"] == {"name": "banana"}
    assert "no intent would run" in result.data["hint"]


# How assistants are set up.


def _ai_integration(hass: HomeAssistant, *agents: tuple[str, Any]) -> MockConfigEntry:
    """Add an AI integration, with a conversation agent per name and selection."""
    entry = MockConfigEntry(
        domain="openai_conversation",
        title="OpenAI",
        subentries_data=[
            {
                "subentry_id": f"agent{number}",
                "subentry_type": "conversation",
                "title": name,
                "data": {"llm_hass_api": selected},
                "unique_id": None,
            }
            for number, (name, selected) in enumerate(agents)
        ],
    )
    entry.add_to_hass(hass)
    return entry


@pytest.mark.usefixtures("assist")
async def test_an_api_that_is_gone_or_on_its_way(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a gone API, one of an MCP client that is retrying, and a fine one."""
    entry = _ai_integration(
        hass,
        ("Butler", ["assist", "knx"]),
        ("Kitchen", ["mcp-notes", "mcp-calendar"]),
        ("Fine", ["assist"]),
    )
    notes = MockConfigEntry(
        domain="mcp", data={"slug": "notes"}, state=ConfigEntryState.SETUP_RETRY
    )
    notes.add_to_hass(hass)

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    assert not result.error
    assert result.data["checked"] is True
    assert result.data["missing_apis"] == [
        {
            "assistant": "Butler",
            "integration": "OpenAI",
            "entry_id": entry.entry_id,
            "subentry_id": "agent0",
            "edit": "/config/integrations/integration/openai_conversation",
            "api": "knx",
        },
        # Another MCP server that is retrying does not make this one on its
        # way: none of them registers it.
        {
            "assistant": "Kitchen",
            "integration": "OpenAI",
            "entry_id": entry.entry_id,
            "subentry_id": "agent1",
            "edit": "/config/integrations/integration/openai_conversation",
            "api": "mcp-calendar",
        },
    ]
    [waiting] = result.data["waiting"]
    assert waiting["assistant"] == "Kitchen"
    assert waiting["api"] == "mcp-notes"
    assert waiting["from_entry"] == notes.entry_id
    assert waiting["from_integration"] == "mcp"
    assert waiting["state"] == "setup_retry"
    assert result.data["admin_api_on_voice"] == []
    assert "spook__update_conversation_agent" in result.data["next"]
    assert "spook__update_pipeline" not in result.data["next"]


@pytest.mark.usefixtures("assist")
async def test_an_api_whose_entry_gave_up_is_missing(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an MCP client that failed for good makes its API missing, not waiting.

    Home Assistant does not try a setup error again by itself, so the
    assistant fails every request until somebody fixes that entry. Which
    entry, and why, is said.
    """
    entry = _ai_integration(hass, ("Kitchen", ["mcp-notes"]))
    notes = MockConfigEntry(
        domain="mcp", data={"slug": "notes"}, state=ConfigEntryState.SETUP_ERROR
    )
    notes.add_to_hass(hass)
    notes.mock_state(hass, ConfigEntryState.SETUP_ERROR, reason="Server refused")

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    assert result.data["waiting"] == []
    assert result.data["missing_apis"] == [
        {
            "assistant": "Kitchen",
            "integration": "OpenAI",
            "entry_id": entry.entry_id,
            "subentry_id": "agent0",
            "edit": "/config/integrations/integration/openai_conversation",
            "api": "mcp-notes",
            "from_entry": notes.entry_id,
            "from_integration": "mcp",
            "state": "setup_error",
            "reason": "Server refused",
        }
    ]


@pytest.mark.usefixtures("assist")
async def test_a_voice_pipeline_on_the_administrator_api(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the pipeline whose agent a voice satellite cannot use."""
    entry = _ai_integration(
        hass, ("Butler", ["assist", "homeassistant"]), ("Kitchen", ["assist"])
    )
    registry = er.async_get(hass)
    for number in range(2):
        registry.async_get_or_create(
            "conversation",
            "openai_conversation",
            f"agent{number}",
            config_entry=entry,
            config_subentry_id=f"agent{number}",
            suggested_object_id=f"agent{number}",
        )
    store = pipeline_data(hass).pipeline_store
    for number in range(2):
        await store.async_create_item(
            {
                "conversation_engine": f"conversation.agent{number}",
                "conversation_language": "en",
                "language": "en",
                "name": f"Voice {number}",
                "stt_engine": None,
                "stt_language": None,
                "tts_engine": None,
                "tts_language": None,
                "tts_voice": None,
                "wake_word_entity": None,
                "wake_word_id": None,
            }
        )

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    [found] = result.data["admin_api_on_voice"]
    assert found["pipeline"] == "Voice 0"
    assert found["agent"] == "conversation.agent0"
    assert found["assistant"] == "Butler"
    assert found["admin_only_apis"] == ["homeassistant"]
    assert found["fails_on_devices"] == []
    assert "not signed in as an administrator" in found["fails"]
    assert result.data["missing_apis"] == []
    assert "spook__update_pipeline" in result.data["next"]

    # A satellite with its second wake word on that pipeline.
    _voice_device(hass, "preferred", "Voice 0")

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    [found] = result.data["admin_api_on_voice"]
    assert found["fails_on_devices"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": False}
    ]
    assert "voice devices" in found["fails"]


@pytest.mark.usefixtures("assist")
async def test_list_pipelines_reads_every_select_of_a_device(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a device with two wake words is listed under both its pipelines."""
    await _async_pipeline(hass, "Second")
    _voice_device(hass, "preferred", "Second")

    result = await async_call_tool(hass, "spook__list_pipelines", hass_admin_user)

    devices = {row["name"]: row["devices"] for row in result.data["pipelines"]}
    assert devices["Home Assistant"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": True}
    ]
    assert devices["Second"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": False}
    ]


@pytest.mark.usefixtures("assist")
async def test_list_pipelines_preferred_before_a_pipeline_called_that(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test "preferred" follows the preferred pipeline, as Assist reads it.

    Even with a pipeline called "preferred": Assist reads the option before
    any name.
    """
    await _async_pipeline(hass, "preferred")
    _voice_device(hass, "preferred")

    result = await async_call_tool(hass, "spook__list_pipelines", hass_admin_user)

    devices = {row["name"]: row["devices"] for row in result.data["pipelines"]}
    assert devices["Home Assistant"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": True}
    ]
    assert devices["preferred"] == []


async def _async_pipeline(hass: HomeAssistant, name: str) -> None:
    """Add a pipeline by this name, talking to Home Assistant's own agent."""
    await pipeline_data(hass).pipeline_store.async_create_item(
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


def _voice_device(hass: HomeAssistant, *chosen: str) -> None:
    """Add a voice device with a pipeline select per wake word, set to these."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.runtime import (  # noqa: PLC0415
        AssistDevice,
    )

    entry = MockConfigEntry(domain="satellite")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("satellite", "hallway")}
    )
    dr.async_get(hass).async_update_device(device.id, name_by_user="Hallway")

    for index, option in enumerate(chosen):
        key = "pipeline" if index == 0 else f"pipeline_{index + 1}"
        select = er.async_get(hass).async_get_or_create(
            "select",
            "satellite",
            f"hallway-{key}",
            config_entry=entry,
            device_id=device.id,
        )
        hass.states.async_set(select.entity_id, option)

    pipeline_data(hass).pipeline_devices[device.id] = AssistDevice(
        "satellite", "hallway"
    )


@pytest.mark.usefixtures("assist")
async def test_nothing_wrong_with_the_assistants(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an empty check says it looked."""
    _ai_integration(hass, ("Fine", ["assist"]))

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    assert result.data["checked"] is True
    assert "can work" in result.data["hint"]
    assert "next" not in result.data


@pytest.mark.usefixtures("assist")
async def test_no_judging_while_home_assistant_starts(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an API that is not there yet is not called gone during startup."""
    _ai_integration(hass, ("Butler", ["knx"]))
    hass.set_state(CoreState.starting)

    result = await async_call_tool(
        hass, "spook__assistant_setup_check", hass_admin_user
    )

    assert result.data["checked"] is False
    assert "missing_apis" not in result.data


# Writing pipelines.


# A stand-in only answers what the pipeline tools ask.
# pylint: disable-next=too-few-public-methods
class _Piper:
    """A text-to-speech provider from before engines were entities."""

    name = "Piper"
    has_entity = False
    supported_languages = ["en-US", "nl-BE", "nl-NL"]
    _voices = {
        "en-US": ["en_US-amy"],
        "nl-BE": ["nl_BE-nathalie", "nl_BE-rdh"],
        "nl-NL": ["nl_NL-mls"],
    }

    def async_get_supported_voices(self, language: str) -> list[Any] | None:
        """Return the voices for a language, None for one it does not speak."""
        if language not in self._voices:
            return None
        return [
            SimpleNamespace(voice_id=voice, name=voice)
            for voice in self._voices[language]
        ]


@pytest.fixture
async def engines(
    hass: HomeAssistant,
    assist: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> None:
    """Add a speech-to-text and a text-to-speech engine, both speaking Dutch."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.stt.const import DATA_PROVIDERS  # noqa: PLC0415

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.tts.const import DATA_TTS_MANAGER  # noqa: PLC0415

    hass.data[DATA_PROVIDERS]["whisper"] = SimpleNamespace(
        name="Whisper", supported_languages=["en", "nl-NL", "nl-BE"]
    )
    hass.data[DATA_TTS_MANAGER].providers["piper"] = _Piper()


def _stored(hass: HomeAssistant, name: str) -> Any:
    """Return the pipeline Assist keeps by this name, None if there is none."""
    return next(
        (
            pipeline
            for pipeline in pipeline_data(hass).pipeline_store.async_items()
            if pipeline.name == name
        ),
        None,
    )


def test_the_pipeline_writers_wait_for_assist(hass: HomeAssistant) -> None:
    """Test no pipeline writers without Assist."""
    assert not offered_tools(hass) & {
        "spook__create_pipeline",
        "spook__update_pipeline",
        "spook__set_preferred_pipeline",
        "spook__delete_pipeline",
    }


@pytest.mark.usefixtures("engines")
async def test_create_pipeline(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a pipeline with speech, each language picked to match."""
    result = await async_call_tool(
        hass,
        "spook__create_pipeline",
        hass_admin_user,
        name="Keuken",
        language="nl",
        stt_engine="whisper",
        tts_engine="piper",
    )

    assert not result.error, result.data
    assert result.data["action"] == "created"
    pipeline = result.data["pipeline"]
    assert pipeline["name"] == "Keuken"
    assert pipeline["preferred"] is False
    assert pipeline["conversation"]["engine"] == "conversation.home_assistant"
    assert pipeline["conversation"]["language"] == "nl"
    assert pipeline["speech_to_text"] == {"engine": "whisper", "language": "nl-NL"}
    assert pipeline["text_to_speech"] == {
        "engine": "piper",
        "language": "nl-NL",
        "voice": "nl_NL-mls",
    }

    stored = _stored(hass, "Keuken")
    assert stored is not None
    assert stored.id == pipeline["pipeline_id"]
    assert stored.stt_language == "nl-NL"
    assert stored.tts_voice == "nl_NL-mls"
    assert preferred_pipeline_id(hass) != stored.id


@pytest.mark.usefixtures("assist")
async def test_create_pipeline_with_only_a_name(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test Home Assistant's own agent in the house's language, no speech."""
    result = await async_call_tool(
        hass, "spook__create_pipeline", hass_admin_user, name="Typing"
    )

    assert not result.error, result.data
    pipeline = result.data["pipeline"]
    assert pipeline["language"] == hass.config.language
    assert pipeline["conversation"]["engine"] == "conversation.home_assistant"
    assert pipeline["speech_to_text"] is None
    assert pipeline["text_to_speech"] is None


@pytest.mark.usefixtures("engines")
@pytest.mark.parametrize(
    ("settings", "named"),
    [
        ({"stt_engine": "stt.gone"}, "whisper (Whisper)"),
        ({"tts_engine": "tts.gone"}, "piper (Piper)"),
        ({"conversation_engine": "conversation.gone"}, "conversation.home_assistant"),
        ({"tts_engine": "piper", "tts_language": "de-DE"}, "nl-BE"),
        ({"tts_engine": "piper", "tts_voice": "nl_BE-rdh"}, "nl_NL-mls"),
        ({"stt_engine": "whisper", "language": "fr"}, "nl-NL"),
    ],
)
async def test_create_pipeline_refuses_what_is_not_there(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    settings: dict[str, str],
    named: str,
) -> None:
    """Test an engine, language or voice that is not there, with what is."""
    result = await async_call_tool(
        hass,
        "spook__create_pipeline",
        hass_admin_user,
        name="Keuken",
        **{"language": "nl", **settings},
    )

    assert result.error
    assert result.data["error"].startswith("Nothing was created.")
    assert named in result.data["error"]
    assert _stored(hass, "Keuken") is None


@pytest.mark.usefixtures("assist")
async def test_create_pipeline_refuses_a_name_taken(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a name another pipeline has, in any case: devices pick by name."""
    result = await async_call_tool(
        hass, "spook__create_pipeline", hass_admin_user, name="home assistant"
    )

    assert result.error
    assert "picks its pipeline by name" in result.data["error"]
    assert len(pipeline_data(hass).pipeline_store.async_items()) == 1


@pytest.mark.usefixtures("engines")
async def test_update_pipeline(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test only what is given changes, with the pipeline before and after."""
    created = await async_call_tool(
        hass,
        "spook__create_pipeline",
        hass_admin_user,
        name="Keuken",
        language="nl",
        tts_engine="piper",
    )
    pipeline_id = created.data["pipeline"]["pipeline_id"]

    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline="Keuken",
        tts_language="nl-BE",
        prefer_local_intents=True,
    )

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["changed"] is True
    assert result.data["before"] == created.data["pipeline"]
    after = result.data["after"]
    assert after["pipeline_id"] == pipeline_id
    assert after["name"] == "Keuken"
    assert after["conversation"]["prefer_local_intents"] is True
    # The voice it had does not speak Flemish, so the first one that does.
    assert after["text_to_speech"] == {
        "engine": "piper",
        "language": "nl-BE",
        "voice": "nl_BE-nathalie",
    }
    assert "moved_to_preferred" not in result.data

    # A voice alone keeps the Flemish somebody chose, not the first match.
    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline=pipeline_id,
        tts_voice="nl_BE-rdh",
    )
    assert result.data["after"]["text_to_speech"]["language"] == "nl-BE"
    assert result.data["after"]["text_to_speech"]["voice"] == "nl_BE-rdh"

    # The same change again is the same pipeline.
    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline=pipeline_id,
        tts_voice="nl_BE-rdh",
    )
    assert result.data["changed"] is False

    # The language and engine it already has, given again, keep the Flemish.
    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline=pipeline_id,
        language="nl",
        tts_engine="piper",
    )
    assert result.data["after"]["text_to_speech"]["language"] == "nl-BE"
    assert result.data["changed"] is False

    # A step language asked for stays asked for, even as it already is.
    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline=pipeline_id,
        tts_language="nl-BE",
        tts_voice="nl_BE-nathalie",
    )
    assert result.data["after"]["text_to_speech"]["language"] == "nl-BE"
    assert result.data["after"]["text_to_speech"]["voice"] == "nl_BE-nathalie"

    # Switched off.
    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline=pipeline_id,
        tts_engine=None,
    )
    assert result.data["after"]["text_to_speech"] is None
    assert _stored(hass, "Keuken").tts_voice is None


@pytest.mark.usefixtures("engines")
async def test_update_pipeline_refuses_and_keeps_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a refused change leaves the pipeline as it was, and says why."""
    await _async_pipeline(hass, "Keuken")
    before = _stored(hass, "Keuken").to_json()

    for settings, why in (
        ({"stt_engine": "stt.gone"}, "whisper (Whisper)"),
        ({"name": "Home Assistant"}, "picks its pipeline by name"),
        ({"name": "Preferred"}, "uses 'preferred' for the preferred"),
        ({}, "Nothing to change"),
    ):
        result = await async_call_tool(
            hass,
            "spook__update_pipeline",
            hass_admin_user,
            pipeline="Keuken",
            **settings,
        )
        assert result.error
        assert why in result.data["error"]

    result = await async_call_tool(
        hass, "spook__update_pipeline", hass_admin_user, pipeline="Gone", name="X"
    )
    assert "spook__list_pipelines" in result.data["error"]
    assert _stored(hass, "Keuken").to_json() == before


@pytest.mark.usefixtures("assist")
async def test_update_pipeline_refuses_a_setting_for_a_step_that_is_off(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a language or voice for a step without an engine is refused, not dropped."""
    created = await async_call_tool(
        hass, "spook__create_pipeline", hass_admin_user, name="Zolder"
    )
    assert not created.error, created.data

    for settings in ({"tts_voice": "anna"}, {"stt_language": "nl"}):
        result = await async_call_tool(
            hass,
            "spook__update_pipeline",
            hass_admin_user,
            pipeline="Zolder",
            **settings,
        )
        assert result.error
        assert "is off in this pipeline" in result.data["error"]


@pytest.mark.usefixtures("assist")
async def test_update_pipeline_names_the_devices_a_rename_moves(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a voice device that picked the old name, which Assist moves."""
    await _async_pipeline(hass, "Keuken")
    _voice_device(hass, "Keuken")

    result = await async_call_tool(
        hass,
        "spook__update_pipeline",
        hass_admin_user,
        pipeline="Keuken",
        name="Kitchen",
    )

    assert not result.error, result.data
    assert result.data["before"]["name"] == "Keuken"
    assert result.data["after"]["name"] == "Kitchen"
    assert result.data["moved_to_preferred"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": False}
    ]
    assert "preferred pipeline" in result.data["next"]


@pytest.mark.usefixtures("assist")
async def test_set_preferred_pipeline(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the preferred pipeline changes, and who moves along."""
    default_id = preferred_pipeline_id(hass)
    await _async_pipeline(hass, "Keuken")
    _voice_device(hass, "preferred")

    result = await async_call_tool(
        hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline="keuken"
    )

    assert not result.error, result.data
    assert result.data["action"] == "set_preferred"
    assert result.data["pipeline"]["name"] == "Keuken"
    assert result.data["previous"] == {
        "pipeline_id": default_id,
        "name": "Home Assistant",
    }
    assert result.data["devices_moved"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": True}
    ]
    assert preferred_pipeline_id(hass) == _stored(hass, "Keuken").id

    result = await async_call_tool(
        hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline="Keuken"
    )
    assert result.data["action"] == "nothing_changed"

    result = await async_call_tool(
        hass, "spook__set_preferred_pipeline", hass_admin_user, pipeline="Gone"
    )
    assert result.error
    assert "spook__list_pipelines" in result.data["error"]


@pytest.mark.usefixtures("assist")
async def test_delete_pipeline(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test the list first, with the devices on it, then the delete."""
    await _async_pipeline(hass, "Keuken")
    _voice_device(hass, "Keuken")

    preview = await async_call_tool(
        hass, "spook__delete_pipeline", hass_admin_user, pipeline="Keuken"
    )

    assert not preview.error, preview.data
    assert preview.data["action"] == "nothing_deleted"
    assert preview.data["pipeline"]["devices"] == [
        {"device_id": ANY, "name": "Hallway", "follows_preferred": False}
    ]
    assert "assist action" in preview.data["not_looked_at"]
    assert _stored(hass, "Keuken") is not None

    result = await async_call_tool(
        hass,
        "spook__delete_pipeline",
        hass_admin_user,
        pipeline="Keuken",
        confirm=preview.data["confirm"],
    )

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert "preferred pipeline now" in result.data["next"]
    assert _stored(hass, "Keuken") is None


@pytest.mark.usefixtures("assist")
async def test_delete_pipeline_refuses_a_list_out_of_date(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a confirm for a list that no longer holds, or of another list."""
    await _async_pipeline(hass, "Keuken")
    preview = await async_call_tool(
        hass, "spook__delete_pipeline", hass_admin_user, pipeline="Keuken"
    )

    # A voice device picked it since the list was shown.
    _voice_device(hass, "Keuken")

    for confirm in (preview.data["confirm"], "not-a-token"):
        result = await async_call_tool(
            hass,
            "spook__delete_pipeline",
            hass_admin_user,
            pipeline="Keuken",
            confirm=confirm,
        )
        assert result.error
        assert "Nothing was deleted" in result.data["error"]

    assert _stored(hass, "Keuken") is not None


@pytest.mark.usefixtures("assist")
async def test_delete_pipeline_refuses_the_preferred_one(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the preferred pipeline stays, as Home Assistant keeps it too."""
    preview = await async_call_tool(
        hass, "spook__delete_pipeline", hass_admin_user, pipeline="Home Assistant"
    )

    assert preview.error
    assert "spook__set_preferred_pipeline" in preview.data["error"]
    assert _stored(hass, "Home Assistant") is not None


@pytest.mark.usefixtures("assist")
async def test_the_pipeline_writers_are_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test no change for a user who is not an administrator, or for nobody."""
    await _async_pipeline(hass, "Keuken")
    before = [pipeline.to_json() for pipeline in pipelines(hass)]
    preferred = preferred_pipeline_id(hass)

    for user in (hass_read_only_user, None):
        for name, arguments in (
            ("spook__create_pipeline", {"name": "New"}),
            ("spook__update_pipeline", {"pipeline": "Keuken", "name": "New"}),
            ("spook__set_preferred_pipeline", {"pipeline": "Keuken"}),
            ("spook__delete_pipeline", {"pipeline": "Keuken"}),
        ):
            result = await async_call_tool(hass, name, user, **arguments)
            assert result.error
            assert "administrator" in result.data["error"]

    assert [pipeline.to_json() for pipeline in pipelines(hass)] == before
    assert preferred_pipeline_id(hass) == preferred
