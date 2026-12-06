"""Tests for the spook__get_states tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__get_states"

_REDACTED = "**REDACTED**"

# The batteries of the house, and the sensors and lights together.
_BATTERIES = 2
_SENSORS_AND_LIGHTS = 5
_LIMIT = 2


@pytest.fixture
def house(hass: HomeAssistant) -> None:
    """Give the house a few batteries, lights and a password helper."""
    hass.states.async_set(
        "sensor.door_battery",
        "80",
        {"friendly_name": "Door battery", "unit_of_measurement": "%"},
    )
    hass.states.async_set("sensor.window_battery", "12", {"unit_of_measurement": "%"})
    hass.states.async_set("sensor.outside_temperature", "7.5")
    hass.states.async_set("light.kitchen", "on", {"brightness": 200})
    hass.states.async_set("light.hall", "off")
    hass.states.async_set("input_text.wifi_password", "hunter22", {"mode": "password"})
    hass.states.async_set(
        "camera.porch",
        "idle",
        {"entity_picture": "/api/camera_proxy/camera.porch?token=abcdef123456"},
    )


@pytest.mark.usefixtures("house")
async def test_by_pattern(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a pattern finds every entity it matches, with what each says."""
    result = await call(_NAME, hass_admin_user, entity_id="sensor.*_battery")

    assert not result.error
    assert result.data["count"] == _BATTERIES
    door, window = result.data["states"]
    assert door["entity_id"] == "sensor.door_battery"
    assert door["name"] == "Door battery"
    assert door["state"] == "80"
    assert door["attributes"] == {"unit_of_measurement": "%"}
    assert door["last_changed"]
    assert door["last_updated"]
    assert window["entity_id"] == "sensor.window_battery"
    assert "more" not in result.data


@pytest.mark.usefixtures("house")
async def test_by_domain_and_id_together(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test domains and entity IDs add up, and a missing ID is said."""
    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=["sensor.outside_temperature", "sensor.gone"],
        domain="light",
    )

    assert [row["entity_id"] for row in result.data["states"]] == [
        "light.hall",
        "light.kitchen",
        "sensor.outside_temperature",
    ]
    assert result.data["states"][1]["attributes"] == {"brightness": 200}
    assert result.data["not_found"] == ["sensor.gone"]


@pytest.mark.usefixtures("house")
async def test_hides_passwords_and_tokens(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a password helper's text and a camera's token do not come out."""
    result = await call(
        _NAME, hass_admin_user, entity_id=["input_text.*", "camera.porch"]
    )

    camera, password = result.data["states"]
    assert password["state"] == _REDACTED
    assert "hunter22" not in str(result.data)
    assert "abcdef123456" not in camera["attributes"]["entity_picture"]


async def test_hides_a_secret_in_the_state_itself(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a token in a state is cleaned like one in an attribute.

    A text helper in normal mode, or a template sensor, can hold one.
    """
    hass.states.async_set(
        "input_text.snapshot_url", "https://example.com/snap?token=abcdef123456"
    )
    hass.states.async_set("sensor.porch", "on")
    hass.states.async_set("input_text.last_lock_call", "user_code=1234")

    result = await call(
        _NAME,
        hass_admin_user,
        entity_id=[
            "input_text.snapshot_url",
            "input_text.last_lock_call",
            "sensor.porch",
        ],
    )

    lock_call, url, porch = result.data["states"]
    assert "1234" not in lock_call["state"]
    assert lock_call["state"].startswith("user_code=")
    assert "abcdef123456" not in url["state"]
    assert url["state"].startswith("https://example.com/snap?token=")
    assert porch["state"] == "on"


@pytest.mark.usefixtures("house")
async def test_limit(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test more than the limit is counted, not returned."""
    result = await call(
        _NAME, hass_admin_user, domain=["sensor", "light"], limit=_LIMIT
    )

    assert result.data["count"] == _SENSORS_AND_LIGHTS
    assert len(result.data["states"]) == _LIMIT
    assert result.data["more"] == _SENSORS_AND_LIGHTS - _LIMIT
    assert "Only the first 2 of 5" in result.data["note"]


async def test_needs_something_to_read(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test every state of the house at once is not offered."""
    result = await call(_NAME, hass_admin_user)

    assert result.error
    assert "not offered" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_needs_a_user(call: CallTool) -> None:
    """Test states, where people are among them, need a signed-in user."""
    result = await call(_NAME, None, domain="light")

    assert result.error
