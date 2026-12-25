"""Creating a helper for the editor, under exactly the ID that was typed."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.ui_helpers.managing import async_get_storage_collection
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, CREATE_HELPER, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

GUESTS = "input_boolean.guests"

TAKEN = {"why_not": "taken"}

# The least each kind needs.
NEEDS: dict[str, dict[str, Any]] = {
    "counter": {},
    "input_boolean": {},
    "input_button": {},
    "input_datetime": {"has_date": True, "has_time": False},
    "input_number": {"min": 0, "max": 100},
    "input_select": {"options": ["Home", "Away"]},
    "input_text": {},
    "schedule": {},
    "timer": {},
}


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
) -> MockHAClientWebSocket:
    """Connect an editor to a home that has toggles."""
    _ = editor_home
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"from_yaml": None}}
    )
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def _create(
    client: MockHAClientWebSocket, entity_id: str, **helper: Any
) -> dict[str, Any]:
    """Create a helper the way the editor does."""
    answer = await ask(
        client,
        {**CREATE_HELPER, "entity_id": entity_id, "helper": {"name": "Any", **helper}},
    )
    return answer["result"]


def _stored(hass: HomeAssistant, domain: str = "input_boolean") -> list[dict[str, Any]]:
    """Return the helpers the home keeps of a kind."""
    return list(async_get_storage_collection(hass, domain).data.values())


@pytest.mark.parametrize("domain", NEEDS)
async def test_every_kind(
    hass: HomeAssistant, client: MockHAClientWebSocket, domain: str
) -> None:
    """Every kind the editor offers can be made with only what it asks."""
    assert await async_setup_component(hass, domain, {})
    entity_id = f"{domain}.the_one_i_typed"

    result = await _create(client, entity_id, **NEEDS[domain])
    await hass.async_block_till_done()

    assert result == {"created": entity_id}
    assert (state := hass.states.get(entity_id)) is not None
    assert state.name == "Any"
    assert hass.states.async_entity_ids(domain).count(f"{domain}.any") == 0


@pytest.mark.parametrize(
    "entity_id",
    [
        "input_boolean.Guests",
        "input_boolean._guests",
        "input_boolean.guests__2",
        "input_boolean.",
        "input_boolean",
        f"input_boolean.{'a' * 300}",
        "light.guests",
        "person.guest",
    ],
)
async def test_an_id_that_cannot_be(
    hass: HomeAssistant, client: MockHAClientWebSocket, entity_id: str
) -> None:
    """Nothing is made under an ID that is close to what was typed."""
    result = await _create(client, entity_id)

    assert result == {"why_not": "not_possible"}
    assert not _stored(hass)


async def test_taken(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """One that is there already stays as it is, also when it is disabled."""
    registry = er.async_get(hass)
    assert "created" in await _create(client, GUESTS)
    await hass.async_block_till_done()
    assert await _create(client, GUESTS) == TAKEN

    registry.async_update_entity(GUESTS, disabled_by=er.RegistryEntryDisabler.USER)
    await hass.async_block_till_done()
    assert hass.states.get(GUESTS) is None
    assert await _create(client, GUESTS) == TAKEN

    assert (await _create(client, "input_boolean.from_yaml")) == TAKEN
    assert len(_stored(hass)) == 1


async def test_taken_while_it_is_made(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Somebody else takes the ID in between, so this one is not left behind."""
    collection = async_get_storage_collection(hass, "input_boolean")
    create = collection.async_create_item

    async def slower(data: dict[str, Any]) -> dict[str, Any]:
        item = await create(data)
        er.async_get(hass).async_get_or_create(
            "input_boolean", "other", "1", suggested_object_id="guests"
        )
        return item

    monkeypatch.setattr(collection, "async_create_item", slower)

    assert await _create(client, GUESTS) == TAKEN
    assert not _stored(hass)


async def test_two_at_once(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
) -> None:
    """Of two editors that make the same one, one is told that it is there."""
    other = await hass_ws_client(hass)
    await ask(other, CHECK)

    results = await asyncio.gather(_create(client, GUESTS), _create(other, GUESTS))

    assert TAKEN in results
    assert {"created": GUESTS} in results
    assert len(_stored(hass)) == 1


async def test_no_access_left_when_its_turn_comes(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """What waited for another helper is not made for an editor that is gone."""
    async with hass.data.setdefault("spook_input_boolean_create_lock", asyncio.Lock()):
        await client.send_json_auto_id(
            {**CREATE_HELPER, "entity_id": GUESTS, "helper": {"name": "Any"}}
        )
        # The next answer is there only after the home has seen the first one.
        assert (await ask(client, CHECK))["success"]

    answer = await client.receive_json()

    assert answer["error"]["code"] == "negotiation_required"
    assert not _stored(hass)


async def test_removed_before(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """What somebody did to an earlier one with this name does not come back."""
    registry = er.async_get(hass)
    assert "created" in await _create(client, GUESTS)
    registry.async_update_entity(
        GUESTS,
        name="Nobody",
        hidden_by=er.RegistryEntryHider.USER,
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    await hass.async_block_till_done()
    [item] = _stored(hass)
    await async_get_storage_collection(hass, "input_boolean").async_delete_item(
        item["id"]
    )
    await hass.async_block_till_done()

    result = await _create(client, GUESTS)
    await hass.async_block_till_done()

    assert result == {"created": GUESTS}
    assert (state := hass.states.get(GUESTS)) is not None
    assert state.name == "Any"
    assert (entry := registry.async_get(GUESTS)) is not None
    assert entry.hidden_by is None
    assert len(_stored(hass)) == 1


async def test_refused(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """Home Assistant checks the settings, and says what is wrong with them."""
    assert await async_setup_component(hass, "input_number", {})

    result = await _create(client, "input_number.level", min=10, max=5)

    assert result["why_not"] == "refused"
    assert "greater than" in result["message"]
    assert not _stored(hass, "input_number")


async def test_not_set_up(client: MockHAClientWebSocket) -> None:
    """A home without this kind says so, and does not fail without a word."""
    result = await _create(client, "counter.laundry")

    assert result["why_not"] == "refused"
