"""Tests for spook/template/check: Spook in Home Assistant's code editor.

What is found, and where, is held in `tests/writing/test_template_checking.py`.
These pin what the editor is handed, and who may ask.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.base.websocket import async_setup_websocket_commands
from custom_components.spook.ectoplasms.spook.websocket import template_check

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

COMMAND = "spook/template/check"


@pytest.fixture(autouse=True)
async def commands(hass: HomeAssistant) -> None:
    """Answer Spook's websocket commands, the way a loaded Spook does."""
    assert await async_setup_component(hass, "websocket_api", {})
    await async_setup_websocket_commands(hass)


async def test_answers_with_findings_and_where_they_are(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test each finding comes with its place, its string and what goes in it."""
    text = "value: \"{{ states('light.gone') }}\""

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": COMMAND, "text": text, "mode": "yaml"})
    response = await client.receive_json()

    assert response["success"]
    assert response["result"] == {
        "findings": [
            {
                "from": text.index("light.gone"),
                "to": text.index("light.gone") + len("light.gone"),
                "severity": "warning",
                "kind": "unknown_entity",
                "key": "unknown_entity",
                "placeholders": {"entity_id": "light.gone"},
            }
        ]
    }


async def test_places_are_in_utf16_like_the_editor(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a place is counted the way the editor counts: an emoji is two."""
    text = "👻 {{ states('light.gone') }}"

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": COMMAND, "text": text, "mode": "jinja2"})
    response = await client.receive_json()

    [finding] = response["result"]["findings"]
    in_utf16 = text.encode("utf-16-le")
    marked = in_utf16[finding["from"] * 2 : finding["to"] * 2].decode("utf-16-le")
    assert marked == "light.gone"


async def test_places_after_several_emoji(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test every place is counted the way the editor counts, however many."""
    text = "👻 {{ states('light.gone') }} 🎃 {{ states('light.away') }}"

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": COMMAND, "text": text, "mode": "jinja2"})
    response = await client.receive_json()

    in_utf16 = text.encode("utf-16-le")
    assert [
        in_utf16[finding["from"] * 2 : finding["to"] * 2].decode("utf-16-le")
        for finding in response["result"]["findings"]
    ] == ["light.gone", "light.away"]


async def test_places_a_reference_written_out_in_utf16(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a reference outside of a template is counted the way the editor counts."""
    text = (
        "alias: 👻 Haunted\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.kitchen, light.gone\n"
    )
    hass.states.async_set("light.kitchen", "on")
    hass.services.async_register("light", "turn_on", lambda _call: None)

    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": COMMAND,
            "text": text,
            "mode": "yaml",
            "context": {"kind": "automation"},
        }
    )
    response = await client.receive_json()

    in_utf16 = text.encode("utf-16-le")
    assert [
        (
            finding["key"],
            in_utf16[finding["from"] * 2 : finding["to"] * 2].decode("utf-16-le"),
        )
        for finding in response["result"]["findings"]
    ] == [("unknown_entity", "light.gone")]


def test_counts_utf16_in_one_go() -> None:
    """Test the places are counted in one go, each one asked for once."""
    text = "a👻b🎃c"

    # pylint: disable-next=protected-access
    assert template_check._in_utf16(text, {0, 1, 2, 4, 5}) == {  # noqa: SLF001
        0: 0,
        1: 1,
        2: 3,
        4: 6,
        5: 7,
    }


async def test_knows_the_tools_page(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the tools in the settings are a page it knows, by their new name."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": COMMAND,
            "text": "{{ 1 }}",
            "mode": "jinja2",
            "context": {"kind": "tools"},
        }
    )

    assert (await client.receive_json())["success"]


async def test_takes_what_the_page_knows(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the role and the variables of the page are used."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": COMMAND,
            "text": "{{ 'on' if mine(1) }}",
            "mode": "jinja2",
            "context": {"role": "condition", "variables": ["mine"]},
        }
    )
    response = await client.receive_json()

    assert response["success"]
    assert [finding["kind"] for finding in response["result"]["findings"]] == [
        "never_true"
    ]


async def test_refuses_a_mode_it_does_not_read(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test only Jinja and YAML are read."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": COMMAND, "text": "x", "mode": "json"})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == "invalid_format"


async def test_is_for_every_user(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Test a user who is no administrator gets the same, like render_template."""
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id(
        {"type": COMMAND, "text": "{{ state('x') }}", "mode": "jinja2"}
    )
    response = await client.receive_json()

    assert response["success"]
    assert response["result"]["findings"][0]["kind"] == "unknown_function"
