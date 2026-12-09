"""Tests for spook/template/format, what the Format button of the code editor asks."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

FORMAT = "spook/template/format"


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


async def _format(client: MockHAClientWebSocket, template: str) -> dict[str, Any]:
    """Ask for a template formatted, and return the response."""
    await client.send_json_auto_id({"type": FORMAT, "template": template})
    return await client.receive_json()


async def test_formats_a_template(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a template comes back in house style, and says it changed."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _format(client, "{{states('sensor.x')|float(0)>20}}")

    assert response["success"], response
    assert response["result"] == {
        "formatted": "{{ states('sensor.x') | float(0) > 20 }}",
        "changed": True,
    }


async def test_a_template_in_house_style_stays(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a template already in house style comes back unchanged."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _format(client, "{{ x }}")

    assert response["result"] == {"formatted": "{{ x }}", "changed": False}


async def test_a_template_that_does_not_parse_says_why(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a template Home Assistant cannot parse comes back as it was, with why."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    response = await _format(client, "{{ x ")

    assert response["result"]["formatted"] == "{{ x "
    assert response["result"]["changed"] is False
    assert response["result"]["error"].startswith("line 1:")


async def test_any_user_may_format(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights may format: it reads and writes nothing."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _format(client, "{{x}}")

    assert response["success"], response
    assert response["result"]["formatted"] == "{{ x }}"
