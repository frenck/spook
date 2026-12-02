"""Tests for the mobile_app.ask action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from http import HTTPStatus
from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.test_util.aiohttp import AiohttpClientMockResponse
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.mobile_app.services import ask
from tests.ectoplasms.homeassistant.services.conftest import async_pass

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.test_util.aiohttp import AiohttpClientMocker

    from homeassistant.core import Event, HomeAssistant, ServiceResponse

PUSH = "https://push.example.com"

# Two phones that receive notifications, one whose app does not, and a tablet
# that only takes them while its app is connected, which it is not.
ANNE = "anne"
BOB = "bob"
QUIET = "quiet"
TABLET = "tablet"

APP_DATA = {
    ANNE: {"push_token": "ANNE", "push_url": f"{PUSH}/{ANNE}"},
    BOB: {"push_token": "BOB", "push_url": f"{PUSH}/{BOB}"},
    QUIET: {},
    TABLET: {"push_websocket_channel": True},
}

QUESTION = {
    "message": "The garage door is still open. Close it?",
    "answers": ["Close it", "Leave it"],
}


async def _async_set_up(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, user: MockUser
) -> dict[str, str]:
    """Set up the companion apps, and the action. Return their device IDs."""
    for name in (ANNE, BOB):
        aioclient_mock.post(f"{PUSH}/{name}", json={})

    for name, app_data in APP_DATA.items():
        MockConfigEntry(
            domain="mobile_app",
            data={
                "app_data": app_data,
                "app_id": "io.homeassistant.companion.android",
                "app_name": "Home Assistant",
                "app_version": "1.0",
                "device_id": f"{name}-device",
                "device_name": name,
                "manufacturer": "Google",
                "model": "Pixel",
                "os_name": "Android",
                "os_version": "16",
                "secret": f"{name}-secret",
                "supports_encryption": False,
                "user_id": user.id,
                "webhook_id": f"{name}-webhook",
            },
            source="registration",
            title=name,
        ).add_to_hass(hass)

    assert await async_setup_component(hass, "mobile_app", {"mobile_app": {}})
    await hass.async_block_till_done()

    assert ask.SpookService(hass).async_register()

    devices = dr.async_get(hass)
    return {
        entry.title: device.id
        for entry in hass.config_entries.async_entries("mobile_app")
        for device in dr.async_entries_for_config_entry(devices, entry.entry_id)
    }


@pytest.fixture(name="phones")
async def fixture_phones(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    hass_admin_user: MockUser,
) -> dict[str, str]:
    """Return the device IDs of the companion apps, set up."""
    return await _async_set_up(hass, aioclient_mock, hass_admin_user)


async def _ask(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> ServiceResponse:
    """Ask, and wait for the answer."""
    return await hass.services.async_call(
        "mobile_app",
        "ask",
        data,
        blocking=True,
        context=context,
        return_response=True,
    )


async def _ask_to_be_refused(hass: HomeAssistant, **data: Any) -> None:
    """Ask what should be refused, without waiting forever when it is not."""
    await asyncio.wait_for(_ask(hass, **data), timeout=10)


async def _start_asking(
    hass: HomeAssistant, context: Context | None = None, **data: Any
) -> asyncio.Task[ServiceResponse]:
    """Ask the way an automation does, and come back once it is sent.

    A task of its own that Home Assistant does not wait for, or waiting for
    everything to settle would wait for the answer too.
    """
    task = hass.loop.create_task(_ask(hass, context, **data))

    # Waiting for Home Assistant to settle does not wait for this task, so it
    # gets a good number of turns of the loop to send. Nothing in it waits on
    # anything real: the push service is mocked.
    for _ in range(50):
        await asyncio.sleep(0)
    await hass.async_block_till_done()
    assert not task.done(), "it did not wait for an answer"
    return task


async def _stop(hass: HomeAssistant, task: asyncio.Task[ServiceResponse]) -> None:
    """Stop a run that is still waiting, the way stopping an automation does."""
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await hass.async_block_till_done()


def _pushed(aioclient_mock: AiohttpClientMocker, name: str) -> list[dict[str, Any]]:
    """Return what went out to a phone, oldest first."""
    return [
        data
        for _method, url, data, _headers in aioclient_mock.mock_calls
        if str(url) == f"{PUSH}/{name}"
    ]


def _questions(aioclient_mock: AiohttpClientMocker, name: str) -> list[dict[str, Any]]:
    """Return the questions a phone was sent."""
    return [
        data
        for data in _pushed(aioclient_mock, name)
        if data["message"] != "clear_notification"
    ]


def _clears(aioclient_mock: AiohttpClientMocker, name: str) -> list[str]:
    """Return the tags a phone was told to take away."""
    return [
        data["data"]["tag"]
        for data in _pushed(aioclient_mock, name)
        if data["message"] == "clear_notification"
    ]


def _button(aioclient_mock: AiohttpClientMocker, name: str, title: str) -> str:
    """Return the action ID of a button on the question a phone was sent."""
    (question,) = _questions(aioclient_mock, name)
    (action,) = [
        button["action"]
        for button in question["data"]["actions"]
        if button["title"] == title
    ]
    return action


def _errors(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Return what was logged as an error, like a listener that broke."""
    return [
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.ERROR
    ]


def _listening(hass: HomeAssistant) -> int:
    """Return how many listen for a tap on a notification."""
    return hass.bus.async_listeners().get("mobile_app_notification_action", 0)


def _tap(hass: HomeAssistant, action: str) -> None:
    """Tap a button, the way the companion app reports it."""
    hass.bus.async_fire("mobile_app_notification_action", {"action": action})


async def test_the_answer_says_what_was_tapped_and_where(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the response is the text of the button tapped, and the device."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)

    _tap(hass, _button(aioclient_mock, BOB, "Leave it"))

    assert await task == {
        "answer": "Leave it",
        "device_id": phones[BOB],
        "timed_out": False,
    }
    assert not _listening(hass), "it still listens for a tap"


async def test_every_phone_gets_buttons_of_its_own(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test a tap is told apart by phone and by button, under one tag."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)

    (to_anne,) = _questions(aioclient_mock, ANNE)
    (to_bob,) = _questions(aioclient_mock, BOB)
    assert [button["title"] for button in to_anne["data"]["actions"]] == [
        "Close it",
        "Leave it",
    ]
    assert [button["title"] for button in to_bob["data"]["actions"]] == [
        "Close it",
        "Leave it",
    ]

    actions = [
        button["action"]
        for question in (to_anne, to_bob)
        for button in question["data"]["actions"]
    ]
    assert len(set(actions)) == len(actions), "two buttons share an ID"
    assert to_anne["data"]["tag"] == to_bob["data"]["tag"]

    # The same text, on another phone, is another answer.
    _tap(hass, _button(aioclient_mock, ANNE, "Close it"))

    assert await task == {
        "answer": "Close it",
        "device_id": phones[ANNE],
        "timed_out": False,
    }


async def test_the_notification_carries_the_question(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the title, message, buttons and tag, with the extra data passed on."""
    task = await _start_asking(
        hass,
        device_id=phones[ANNE],
        title="Garage",
        data={"priority": "high", "ttl": 0, "channel": "garage"},
        **QUESTION,
    )

    (question,) = _questions(aioclient_mock, ANNE)
    assert question["title"] == "Garage"
    assert question["message"] == "The garage door is still open. Close it?"

    data = question["data"]
    assert data["priority"] == "high"
    assert data["ttl"] == 0
    assert data["channel"] == "garage"
    assert data["tag"].startswith("spook_ask_")
    assert [button["title"] for button in data["actions"]] == ["Close it", "Leave it"]

    await _stop(hass, task)


async def test_two_questions_have_their_own_ids(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a tap on one question does not answer another one."""
    first = await _start_asking(hass, device_id=phones[ANNE], **QUESTION)
    second = await _start_asking(hass, device_id=phones[ANNE], **QUESTION)

    to_first, to_second = _questions(aioclient_mock, ANNE)
    assert to_first["data"]["tag"] != to_second["data"]["tag"]

    _tap(hass, to_second["data"]["actions"][0]["action"])
    await hass.async_block_till_done()

    assert second.done()
    assert not first.done(), "a tap on the second question answered the first"
    assert not _errors(caplog), "the first question choked on the tap"

    await _stop(hass, first)


async def test_a_tap_on_something_else_is_not_an_answer(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test only a tap on one of the question's own buttons counts."""
    task = await _start_asking(hass, device_id=phones[ANNE], **QUESTION)

    _tap(hass, "CONFIRM_somebody_elses")
    hass.bus.async_fire("mobile_app_notification_action", {})
    await hass.async_block_till_done()

    assert not task.done()
    assert not _errors(caplog), "the question choked on the tap"

    _tap(hass, _button(aioclient_mock, ANNE, "Leave it"))

    assert (await task)["answer"] == "Leave it"


async def test_only_the_first_tap_counts(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test a second tap, right behind the first, does not change the answer."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)

    _tap(hass, _button(aioclient_mock, BOB, "Close it"))
    _tap(hass, _button(aioclient_mock, ANNE, "Leave it"))

    assert await task == {
        "answer": "Close it",
        "device_id": phones[BOB],
        "timed_out": False,
    }
    assert not _errors(caplog), "the second tap was taken as an answer too"


async def test_a_tap_before_the_send_returns_is_not_missed(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test an answer faster than the push service still counts."""

    async def _answer_right_away(
        method: str, url: Any, data: dict[str, Any]
    ) -> AiohttpClientMockResponse:
        """Tap the first button while the question is still on its way."""
        if data["message"] != "clear_notification":
            _tap(hass, data["data"]["actions"][0]["action"])
        return AiohttpClientMockResponse(method, url, json={})

    aioclient_mock.clear_requests()
    aioclient_mock.post(f"{PUSH}/{ANNE}", side_effect=_answer_right_away)

    response = await asyncio.wait_for(
        _ask(hass, device_id=phones[ANNE], **QUESTION), timeout=5
    )

    assert response == {
        "answer": "Close it",
        "device_id": phones[ANNE],
        "timed_out": False,
    }


async def test_nobody_answering_times_out_after_ten_minutes(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    phones: dict[str, str],
) -> None:
    """Test the default timeout answers with nothing, and is no error."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)

    await async_pass(hass, freezer, timedelta(minutes=9, seconds=59))
    assert not task.done(), "it gave up before ten minutes"

    await async_pass(hass, freezer, timedelta(seconds=1))
    assert task.done()
    assert task.result() == {"answer": None, "device_id": None, "timed_out": True}
    assert not _listening(hass), "it still listens for a tap"


async def test_a_timeout_of_its_own(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    phones: dict[str, str],
) -> None:
    """Test the timeout given is the one waited for."""
    task = await _start_asking(
        hass, device_id=phones[ANNE], timeout={"seconds": 30}, **QUESTION
    )

    await async_pass(hass, freezer, timedelta(seconds=30))

    assert task.done()
    assert task.result()["timed_out"] is True


async def test_a_timeout_takes_the_question_away_everywhere(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    freezer: FrozenDateTimeFactory,
    phones: dict[str, str],
) -> None:
    """Test nobody is left with a question nobody waits for."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)
    (question,) = _questions(aioclient_mock, ANNE)

    await async_pass(hass, freezer, timedelta(minutes=10))
    await task

    assert _clears(aioclient_mock, ANNE) == [question["data"]["tag"]]
    assert _clears(aioclient_mock, BOB) == [question["data"]["tag"]]


async def test_an_answer_takes_the_question_away_from_the_others(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the phone that answered keeps its own, the app clears that one."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)
    (question,) = _questions(aioclient_mock, ANNE)

    _tap(hass, _button(aioclient_mock, BOB, "Close it"))
    await task
    await hass.async_block_till_done()

    assert _clears(aioclient_mock, ANNE) == [question["data"]["tag"]]
    assert _clears(aioclient_mock, BOB) == []


async def test_stopping_the_run_takes_the_question_away_everywhere(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test an automation stopped while it waits leaves no question behind."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)
    (question,) = _questions(aioclient_mock, ANNE)

    await _stop(hass, task)
    with pytest.raises(asyncio.CancelledError):
        await task
    await hass.async_block_till_done()

    assert _clears(aioclient_mock, ANNE) == [question["data"]["tag"]]
    assert _clears(aioclient_mock, BOB) == [question["data"]["tag"]]

    assert not _listening(hass), "it still listens for a tap"


async def test_a_phone_that_cannot_be_cleared_is_logged_and_left(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test taking the question away failing does not take the answer with it."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)

    # Anne's app is removed while the question waits, so her notify action
    # is gone by the time Spook would take the question away from her.
    (anne,) = [
        entry
        for entry in hass.config_entries.async_entries("mobile_app")
        if entry.title == ANNE
    ]
    assert await hass.config_entries.async_unload(anne.entry_id)
    await hass.async_block_till_done()

    with caplog.at_level(logging.WARNING):
        _tap(hass, _button(aioclient_mock, BOB, "Close it"))
        assert (await task)["answer"] == "Close it"
        await hass.async_block_till_done()

    assert f"Could not take the question away from device {phones[ANNE]}" in (
        caplog.text
    )


async def test_the_notification_goes_out_with_the_callers_context(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the logbook can tell who asked, for the question and the clearing."""
    calls: list[Event] = []
    hass.bus.async_listen(EVENT_CALL_SERVICE, calls.append)
    context = Context()

    task = await _start_asking(
        hass, context, device_id=[phones[ANNE], phones[BOB]], **QUESTION
    )
    _tap(hass, _button(aioclient_mock, ANNE, "Close it"))
    await task
    await hass.async_block_till_done()

    notified = [call for call in calls if call.data["domain"] == "notify"]
    # The question to both, sent at once, and taking it away from Bob.
    assert sorted(call.data["service"] for call in notified) == [
        "mobile_app_anne",
        "mobile_app_bob",
        "mobile_app_bob",
    ]
    assert all(call.context is context for call in notified)


async def test_a_phone_named_twice_is_asked_once(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the same device given twice gets one notification."""
    task = await _start_asking(hass, device_id=[phones[ANNE], phones[ANNE]], **QUESTION)

    assert len(_questions(aioclient_mock, ANNE)) == 1

    await _stop(hass, task)


async def test_a_phone_that_cannot_be_reached_fails_and_clears_the_rest(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test a failed send fails the action, without a question left behind."""
    with pytest.raises(HomeAssistantError, match="not connected"):
        await _ask_to_be_refused(
            hass, device_id=[phones[ANNE], phones[TABLET]], **QUESTION
        )
    await hass.async_block_till_done()

    (question,) = _questions(aioclient_mock, ANNE)
    assert _clears(aioclient_mock, ANNE) == [question["data"]["tag"]]

    assert not _listening(hass), "it still listens for a tap"


async def test_a_push_turned_down_is_only_logged_by_the_mobile_app(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test a push the push service turns down does not fail the action.

    The mobile app logs that, and does not raise, for any notification. So
    to Spook, Bob's phone got the question, and just never answers.
    """
    aioclient_mock.clear_requests()
    aioclient_mock.post(f"{PUSH}/{ANNE}", json={})
    aioclient_mock.post(
        f"{PUSH}/{BOB}", status=HTTPStatus.INTERNAL_SERVER_ERROR, json={}
    )

    task = await _start_asking(hass, device_id=[phones[ANNE], phones[BOB]], **QUESTION)
    assert not task.done(), "a push turned down failed the action"
    assert len(_questions(aioclient_mock, BOB)) == 1, "Bob was never asked"

    _tap(hass, _button(aioclient_mock, ANNE, "Close it"))
    assert (await task)["answer"] == "Close it"


@pytest.mark.parametrize(
    ("device", "translation_key"),
    [
        ("nowhere", "mobile_app_ask_unknown_device"),
        ("lamp", "mobile_app_ask_not_a_mobile_app"),
        (QUIET, "mobile_app_ask_no_push"),
    ],
)
async def test_what_cannot_be_asked(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    device: str,
    translation_key: str,
) -> None:
    """Test a device that is not a phone that takes notifications is refused."""
    entry = MockConfigEntry(domain="lights")
    entry.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("lights", "lamp")}
    )
    device_ids = {**phones, "lamp": lamp.id, "nowhere": "0123456789abcdef"}

    with pytest.raises(ServiceValidationError) as raised:
        await _ask_to_be_refused(
            hass, device_id=[phones[ANNE], device_ids[device]], **QUESTION
        )

    assert raised.value.translation_key == translation_key
    assert raised.value.translation_placeholders == {"device_id": device_ids[device]}
    assert _pushed(aioclient_mock, ANNE) == [], "it asked before it refused"


async def test_the_same_answer_twice_is_refused(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test there is no telling two buttons with the same text apart."""
    with pytest.raises(ServiceValidationError) as raised:
        await _ask_to_be_refused(
            hass,
            device_id=phones[ANNE],
            message="Close it?",
            answers=["Yes", " Yes "],
        )

    assert raised.value.translation_key == "mobile_app_ask_duplicate_answers"
    assert _pushed(aioclient_mock, ANNE) == []


@pytest.mark.parametrize("key", ["actions", "tag"])
async def test_data_that_is_spooks_is_refused(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
    key: str,
) -> None:
    """Test the buttons and the tag are not the caller's to set."""
    with pytest.raises(ServiceValidationError) as raised:
        await _ask_to_be_refused(
            hass,
            device_id=phones[ANNE],
            data={key: "mine", "priority": "high"},
            **QUESTION,
        )

    assert raised.value.translation_key == "mobile_app_ask_reserved_data"
    assert raised.value.translation_placeholders == {"keys": key}
    assert _pushed(aioclient_mock, ANNE) == []


@pytest.mark.parametrize(
    "data",
    [
        {"answers": []},
        {"answers": ["One", "Two", "Three", "Four"]},
        {"answers": ["Yes", "  "]},
        {"timeout": {"seconds": 0}},
        {"timeout": {"days": 1, "seconds": 1}},
        {"device_id": []},
    ],
)
async def test_what_the_schema_refuses(
    hass: HomeAssistant,
    phones: dict[str, str],
    data: dict[str, Any],
) -> None:
    """Test no answers, too many, a blank one, or a timeout out of bounds."""
    with pytest.raises(vol.Invalid):
        await _ask_to_be_refused(
            hass, **{"device_id": phones[ANNE], **QUESTION, **data}
        )


async def test_three_answers_and_a_day_are_fine(
    hass: HomeAssistant,
    aioclient_mock: AiohttpClientMocker,
    phones: dict[str, str],
) -> None:
    """Test the limits themselves are allowed."""
    task = await _start_asking(
        hass,
        device_id=phones[ANNE],
        message="Which one?",
        answers=["One", "Two", "Three"],
        timeout={"days": 1},
    )

    (question,) = _questions(aioclient_mock, ANNE)
    assert [button["title"] for button in question["data"]["actions"]] == [
        "One",
        "Two",
        "Three",
    ]

    await _stop(hass, task)
