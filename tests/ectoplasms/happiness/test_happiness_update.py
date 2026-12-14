"""Tests for spook/happiness/update."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.components import websocket_api

from custom_components.spook.base.settings import async_get_settings

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

COMMAND = "spook/happiness/update"


async def _switch(client: Any, checks: dict[str, Any]) -> dict[str, Any]:
    """Return the answer to switching these checks."""
    await client.send_json_auto_id({"type": COMMAND, "checks": checks})
    return await client.receive_json()


async def test_checks_are_switched_off_and_on(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test several go off at once, and one comes back on its own."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _switch(
        client, {"automatic_backup_on": False, "low_batteries": False}
    )
    assert response["success"]
    assert response["result"] is None
    settings = async_get_settings(hass)
    assert settings.happiness_checks_off == {"automatic_backup_on", "low_batteries"}

    assert (await _switch(client, {"low_batteries": True}))["success"]
    assert settings.happiness_checks_off == {"automatic_backup_on"}


@pytest.mark.parametrize(
    "refused",
    [
        "a_check_of_tomorrow",
        # It has an issue to ignore.
        "leaked_password",
        # One of Spook's own rules: it has a switch of its own.
        "unused_labels",
    ],
)
async def test_one_that_cannot_be_switched_switches_none(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    refused: str,
) -> None:
    """Test it is all or nothing."""
    await set_up_spook()

    response = await _switch(
        await hass_ws_client(hass), {"low_batteries": False, refused: False}
    )

    assert not response["success"]
    assert response["error"] == {
        "code": "cannot_switch",
        "message": f"Spook cannot switch {refused}.",
    }
    assert async_get_settings(hass).happiness_checks_off == frozenset()


@pytest.mark.parametrize("checks", [{}, {"low_batteries": "off"}])
async def test_what_is_no_switch_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    checks: dict[str, Any],
) -> None:
    """Test nothing to switch, and something else than on or off."""
    await set_up_spook()

    response = await _switch(await hass_ws_client(hass), checks)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


async def test_switching_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    await set_up_spook()

    response = await _switch(
        await hass_ws_client(hass, hass_read_only_access_token),
        {"low_batteries": False},
    )

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
    assert async_get_settings(hass).happiness_checks_off == frozenset()
