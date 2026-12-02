"""How Home Assistant renders the template of a markdown card.

The markdown card hands its `content` to the `render_template` websocket
command, exactly as below (`hui-markdown-card.ts`, `_tryConnect`, in the
frontend): the card's own configuration as `config`, the user's name as
`user`, `strict` on, and its `entity_id` option as `entity_ids`. These tests
pin what the dashboard repairs rely on when they read that template, against
a running Home Assistant rather than Spook's reading of it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar

    from tests.typing import WebSocketGenerator


@pytest.fixture(autouse=True)
async def _websocket_api(hass: HomeAssistant) -> None:
    """Set up the websocket API, which the frontend renders the card through."""
    assert await async_setup_component(hass, websocket_api.DOMAIN, {})


async def _async_render_like_the_markdown_card(
    hass_ws_client: WebSocketGenerator,
    content: str,
    entity_ids: list[str] | None = None,
) -> Any:
    """Render a markdown card's content the way the frontend asks for it."""
    client = await hass_ws_client()
    card = {"type": "markdown", "content": content}
    message: dict[str, Any] = {
        "id": 1,
        "type": "render_template",
        "template": content,
        "variables": {"config": card, "user": "Frenck"},
        "strict": True,
        # Off outside the card editor's preview.
        "report_errors": False,
    }
    if entity_ids is not None:
        message["entity_ids"] = entity_ids

    await client.send_json(message)

    subscribed = await client.receive_json()
    assert subscribed["success"], subscribed

    rendered = await client.receive_json()
    assert rendered["type"] == "event", rendered
    assert "error" not in rendered["event"], rendered
    return rendered["event"]["result"]


async def test_an_entity_that_does_not_exist_renders_unknown(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a lookup of an entity that is not there renders, without an error.

    The card shows `unknown`, and nothing tells the user why: the premise of
    reporting it.
    """
    hass.states.async_set("sensor.temperature", "21")

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ states('sensor.temperature') }}/{{ states('sensor.gone') }}",
    )

    assert rendered == "21/unknown"


async def test_no_entity_id_renders_unknown(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a lookup of something that is no entity ID renders unknown too."""
    hass.states.async_set("cover.blind", "open", {"current_position": 40})

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client, "{{ states('cover.blind.current_position') }}"
    )

    assert rendered == "unknown"


async def test_an_entity_id_is_looked_up_in_any_case(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the template finds an entity written with capitals.

    Unlike a card's `entity`, which the frontend looks up exactly as
    written. So a template's entity ID is never reported for its case.
    """
    hass.states.async_set("sensor.temperature", "21")

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client, "{{ states('Sensor.Temperature') }}"
    )

    # Rendered as a native type, like any template: the number.
    assert rendered == 21  # noqa: PLR2004


async def test_an_area_that_does_not_exist_renders_nothing(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test the card has Home Assistant's whole environment, area lookups too.

    An area is found by its ID, name or alias. One that is none of those
    finds nothing, without an error.
    """
    kitchen = area_registry.async_create("Kitchen", aliases={"Cooking"})
    hass.states.async_set("light.ceiling", "on")
    registry = er.async_get(hass)
    entry = registry.async_get_or_create("light", "test", "ceiling")
    registry.async_update_entity(entry.entity_id, area_id=kitchen.id)

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ area_entities('"
        + kitchen.id
        + "') | count }}/{{ area_entities('Kitchen') | count }}"
        "/{{ area_entities('Cooking') | count }}"
        "/{{ area_entities('Attic') | count }}",
    )

    assert rendered == "1/1/1/0"


async def test_entity_ids_of_the_card_change_nothing_it_renders(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the card's `entity_id` option is not what the template looks up.

    Core checks it is entity IDs and leaves it there: what renders is the
    same with or without it.
    """
    hass.states.async_set("sensor.temperature", "21")

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ states('sensor.gone') }}",
        entity_ids=["sensor.temperature"],
    )

    assert rendered == "unknown"


@pytest.mark.usefixtures("hass")
async def test_the_card_hands_its_configuration_and_the_user(
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test `config` and `user` are the card's own names, not Home Assistant's.

    What the template looks up through them is worked out when it renders,
    so the repairs never read it.
    """
    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client, "{{ config.type }} for {{ user }}"
    )

    assert rendered == "markdown for Frenck"


async def test_an_attribute_the_entity_does_not_have_renders_nothing(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test an attribute the entity does not have renders, without an error.

    `state_attr` hands back nothing, so the card shows `None`.
    """
    hass.states.async_set("climate.hall", "heat", {"temperature": 20})

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ state_attr('climate.hall', 'temperature') }}"
        "/{{ state_attr('climate.hall', 'temprature') }}",
    )

    assert rendered == "20/None"


async def test_a_state_the_entity_is_never_in_is_false(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test a state compared in the wrong case is simply false, without an error.

    Unlike the entity ID, the state is held to the text as written.
    """
    hass.states.async_set("light.porch", "on")

    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ is_state('light.porch', 'on') }}/{{ is_state('light.porch', 'On') }}"
        "/{{ states('light.porch') == 'On' }}",
    )

    assert rendered == "True/False/False"


@pytest.mark.usefixtures("hass")
async def test_a_device_that_does_not_exist_renders_nothing(
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Test a lookup of a device that is not there renders, without an error."""
    rendered = await _async_render_like_the_markdown_card(
        hass_ws_client,
        "{{ device_attr('0a1b2c3d4e5f60718293a4b5c6d7e8f9', 'name') }}"
        "/{{ device_entities('0a1b2c3d4e5f60718293a4b5c6d7e8f9') | count }}",
    )

    assert rendered == "None/0"
