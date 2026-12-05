"""Tests for what a dry run says of a notification that is a state.

A notification with one identity, sent while something is true and taken
away once it is not, is safe to repeat. A persistent notification lives in
Home Assistant, so whether it is shown is known. What a phone shows is not.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from homeassistant.components import persistent_notification
from homeassistant.setup import async_setup_component

from .conftest import automation, dry_run
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

_LEAK = {"message": "Water!", "title": "Leak", "notification_id": "leak"}


@pytest.fixture(autouse=True)
async def notifications(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own notifications, and two phones."""
    assert await async_setup_component(hass, "persistent_notification", {})
    async_mock_service(hass, "notify", "mobile_app_pixel")
    async_mock_service(hass, "notify", "mobile_app_iphone")
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "Pixel", "os_name": "Android"}
    ).add_to_hass(hass)
    MockConfigEntry(
        domain="mobile_app", data={"device_name": "iPhone", "os_name": "iOS"}
    ).add_to_hass(hass)


async def _verdict(hass: HomeAssistant, step: dict[str, Any]) -> dict[str, Any]:
    """Return the dry run of one step, and its row."""
    answer = await dry_run(hass, automation(step))
    return {"row": answer["steps"][0], "changes_nothing": answer["changes_nothing"]}


async def test_a_persistent_notification_shown_already_changes_nothing(
    hass: HomeAssistant,
) -> None:
    """Test the same notification by the same ID, shown now, is already there."""
    step = {"action": "persistent_notification.create", "data": _LEAK}

    first = await _verdict(hass, step)
    assert first["row"]["verdict"] == {"changes": {"notification": [None, "Water!"]}}
    assert first["changes_nothing"] is False

    persistent_notification.async_create(
        hass, "Water!", title="Leak", notification_id="leak"
    )
    again = await _verdict(hass, step)
    assert again["row"]["verdict"] == "already"
    assert again["changes_nothing"] is True


async def test_dismissing_what_is_not_shown_changes_nothing(
    hass: HomeAssistant,
) -> None:
    """Test taking away a notification that is not there is already done."""
    step = {
        "action": "persistent_notification.dismiss",
        "data": {"notification_id": "leak"},
    }

    assert (await _verdict(hass, step))["changes_nothing"] is True

    persistent_notification.async_create(hass, "Water!", notification_id="leak")
    shown = await _verdict(hass, step)
    assert shown["row"]["verdict"] == {"changes": {"notification": ["Water!", None]}}


async def test_a_later_step_sees_what_an_earlier_one_did(
    hass: HomeAssistant,
) -> None:
    """Test a dismiss after a create in the same run takes that one away."""
    answer = await dry_run(
        hass,
        automation(
            {"action": "persistent_notification.create", "data": _LEAK},
            {
                "action": "persistent_notification.dismiss",
                "data": {"notification_id": "leak"},
            },
            {"action": "persistent_notification.create", "data": _LEAK},
        ),
    )

    created, dismissed, again = answer["steps"]
    assert created["verdict"] == {"changes": {"notification": [None, "Water!"]}}
    assert dismissed["verdict"] == {"changes": {"notification": ["Water!", None]}}
    assert again["verdict"] == {"changes": {"notification": [None, "Water!"]}}


async def test_a_number_and_its_text_are_the_same_notification(
    hass: HomeAssistant,
) -> None:
    """Test an ID given as a number is the same one as that number as text."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "persistent_notification.create",
                "data": {"message": "Water!", "notification_id": 1},
            },
            {
                "action": "persistent_notification.dismiss",
                "data": {"notification_id": "1"},
            },
        ),
    )

    assert answer["steps"][1]["verdict"] == {
        "changes": {"notification": ["Water!", None]}
    }


async def test_a_number_as_message_is_the_text_shown(hass: HomeAssistant) -> None:
    """Test a message given as a number is the same as that number shown as text."""
    persistent_notification.async_create(hass, "42", notification_id="count")
    step = {
        "action": "persistent_notification.create",
        "data": {"message": 42, "notification_id": "count"},
    }

    assert (await _verdict(hass, step))["row"]["verdict"] == "already"


async def test_dismissing_leaves_the_house_known(hass: HomeAssistant) -> None:
    """Test a dismiss changes no state, so what comes after is still known."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "persistent_notification.dismiss",
                "data": {"notification_id": "leak"},
            },
            {
                "action": "switch.turn_on",
                "target": {"entity_id": "switch.coffee"},
            },
        ),
    )

    assert answer["steps"][1]["entities"] == {
        "switch.coffee": {"changes": {"state": ["off", "on"]}}
    }


async def test_a_persistent_notification_without_an_id_is_every_run(
    hass: HomeAssistant,
) -> None:
    """Test a notification without an ID adds one on every run."""
    step = {"action": "persistent_notification.create", "data": {"message": "Hi"}}

    assert (await _verdict(hass, step))["row"]["verdict"] == "every_run"


@pytest.mark.parametrize(
    ("action", "data"),
    [
        ("notify.mobile_app_pixel", {"message": "clear_notification"}),
        ("notify.mobile_app_iphone", {"message": "clear_notification"}),
        ("notify.mobile_app_pixel", {"message": "Water!", "alert_once": True}),
    ],
    ids=["clear_android", "clear_ios", "alert_once_android"],
)
async def test_a_phone_notification_safe_to_repeat_is_not_known(
    hass: HomeAssistant, action: str, data: dict[str, Any]
) -> None:
    """Test a clear, or one an Android phone alerts about once, is safe to repeat.

    Whether the phone shows it now, Home Assistant does not know: unknown,
    never every_run.
    """
    alert_once = data.pop("alert_once", None)
    inner = {"tag": "leak"} | ({"alert_once": True} if alert_once else {})
    checked = await _verdict(hass, {"action": action, "data": {**data, "data": inner}})

    assert "unknown" in checked["row"]["verdict"]
    assert "A second run changes nothing" in checked["row"]["verdict"]["unknown"]
    assert checked["changes_nothing"] is None


@pytest.mark.parametrize(
    "action", ["notify.mobile_app_iphone", "notify.mobile_app_pixel"]
)
async def test_a_tagged_phone_notification_still_alerts_again(
    hass: HomeAssistant, action: str
) -> None:
    """Test a tag replaces the notification, and the phone alerts all the same.

    An iPhone reads no alert_once, and the Pixel was not told to.
    """
    alert_once = action == "notify.mobile_app_iphone"
    checked = await _verdict(
        hass,
        {
            "action": action,
            "data": {
                "message": "Water!",
                "data": {"tag": "leak", "alert_once": alert_once},
            },
        },
    )

    assert checked["row"]["verdict"] == "every_run"
    assert "still alerts again" in checked["row"]["note"]
    assert checked["changes_nothing"] is False


async def test_a_notification_with_its_id_but_unknown_text_is_not_known(
    hass: HomeAssistant,
) -> None:
    """Test a notification that replaces itself, with text not known, is not known.

    Without its ID it is a new message on every run, whatever it says.
    """
    persistent_notification.async_create(hass, "Old", notification_id="leak")
    message = "{{ trigger.to_state.name }}"

    with_id = await _verdict(
        hass,
        {
            "action": "persistent_notification.create",
            "data": {"message": message, "notification_id": "leak"},
        },
    )
    assert "replaces itself" in with_id["row"]["verdict"]["unknown"]

    without_id = await _verdict(
        hass,
        {"action": "persistent_notification.create", "data": {"message": message}},
    )
    assert without_id["row"]["verdict"] == "every_run"


async def test_a_notification_shown_with_unknown_text_is_shown_for_later_steps(
    hass: HomeAssistant,
) -> None:
    """Test a notification shown with text that is not known is still shown.

    Not shown now, dismissing it later in the run takes away the one the
    run showed. Shown again with known text, whether that is new is not
    known.
    """
    shown = {
        "action": "persistent_notification.create",
        "data": {"message": "{{ trigger.to_state.name }}", "notification_id": "leak"},
    }
    answer = await dry_run(
        hass,
        automation(
            shown,
            {
                "action": "persistent_notification.dismiss",
                "data": {"notification_id": "leak"},
            },
        ),
    )
    assert answer["steps"][1]["verdict"] == {"changes": {"notification": [None, None]}}

    answer = await dry_run(
        hass,
        automation(shown, {"action": "persistent_notification.create", "data": _LEAK}),
    )
    assert "text that is not known" in answer["steps"][1]["verdict"]["unknown"]
