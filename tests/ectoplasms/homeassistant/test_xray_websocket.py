"""Tests for the X-ray commands: overview, area, focus and subscribe."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components import websocket_api
from homeassistant.const import EntityCategory
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.setup import async_setup_component
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.llm import LLMContext
from homeassistant.util import dt as dt_util
import pytest

from custom_components.spook.xray.device_availability import SETTLE_AFTER_START
from custom_components.spook.ectoplasms.homeassistant.tools.automation_reach import (
    SpookTool as AutomationReachTool,
)

from custom_components.spook.xray.model import (
    async_area,
    async_get_xray,
    async_focus,
    async_integration_names,
    async_overview,
    async_read_model,
)
from custom_components.spook.xray.unreachable import BACK_AFTER
from custom_components.spook.xray.usage import async_get_xray_usage, async_reach
from tests.bare_spook_helpers import bare_spook

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

OVERVIEW = "spook/xray/overview"
AREA = "spook/xray/area"
FOCUS = "spook/xray/focus"
IMPACT = "spook/xray/impact"
REACH = "spook/xray/reach"
USAGE_COUNTS = "spook/xray/usage_counts"
SUBSCRIBE = "spook/xray/subscribe"

# Past the wait before a tick.
_PAST_TICK = timedelta(seconds=2)


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


def _lamp_in_the_kitchen(hass: HomeAssistant) -> tuple[str, str]:
    """Put a lamp in the kitchen, and return the kitchen's and the lamp's ID."""
    kitchen = ar.async_get(hass).async_create("Kitchen")
    entry = MockConfigEntry(domain="deconz")
    entry.add_to_hass(hass)
    registry = dr.async_get(hass)
    lamp = registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("deconz", "lamp")}, name="Lamp"
    )
    registry.async_update_device(lamp.id, area_id=kitchen.id)
    return kitchen.id, lamp.id


async def _call(client: MockHAClientWebSocket, **message: Any) -> dict[str, Any]:
    """Send a command, and return its response."""
    await client.send_json_auto_id(message)
    return await client.receive_json()


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way.

    A ping goes after it, answered in order: an event that never comes fails
    on the pong, instead of waiting forever with time frozen.
    """
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def _nothing_sent(client: MockHAClientWebSocket) -> bool:
    """Return whether nothing was sent since the last message read."""
    await client.send_json_auto_id({"type": "ping"})
    return (await client.receive_json())["type"] == "pong"


async def test_the_overview_is_the_model_s(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the overview answers with what the model says, nothing else."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=OVERVIEW)

    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    assert response["result"] == async_overview(hass, model)
    assert response["result"]["devices"][0]["integration_name"] == "deCONZ"
    assert response["result"]["areas"][0]["id"] == kitchen_id
    assert response["result"]["areas"][0]["devices"] == [lamp_id]


async def test_an_area_and_no_room(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test one area, the devices in no room yet, and an area that is not there."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=AREA, area_id=kitchen_id)
    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    assert response["result"] == async_area(hass, model, kitchen_id)
    assert [device["id"] for device in response["result"]["devices"]] == [lamp_id]

    response = await _call(client, type=AREA, area_id=None)
    assert response["success"], response
    assert response["result"]["area"] is None
    assert response["result"]["devices"] == []

    response = await _call(client, type=AREA, area_id="nowhere")
    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND


async def test_one_thing_in_focus(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a device or an entity in focus, and one that is not there."""
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("deconz")[0]
    light = er.async_get(hass).async_get_or_create(
        "light", "deconz", "lamp", config_entry=entry, device_id=lamp_id
    )
    client = await hass_ws_client(hass)

    response = await _call(client, type=FOCUS, device_id=lamp_id)
    assert response["success"], response
    model = async_read_model(hass, await async_integration_names(hass))
    # No network X-ray reads knows the lamp: no real route.
    assert response["result"] == {
        **async_focus(hass, model, device_id=lamp_id),
        "route": [],
        "route_known": False,
        "links": [],
        "route_sources": [],
        "route_tried": [],
        "signals": [],
        "listen_only": False,
    }
    assert response["result"]["area"]["id"] == kitchen_id

    response = await _call(client, type=FOCUS, entity_id=light.entity_id)
    assert response["success"], response
    assert response["result"]["entity"]["entity_id"] == light.entity_id
    assert response["result"]["device"]["id"] == lamp_id

    for message, code in (
        ({"device_id": "nothing"}, websocket_api.ERR_NOT_FOUND),
        ({"entity_id": "light.nothing"}, websocket_api.ERR_NOT_FOUND),
        ({}, websocket_api.ERR_INVALID_FORMAT),
        (
            {"device_id": lamp_id, "entity_id": light.entity_id},
            websocket_api.ERR_INVALID_FORMAT,
        ),
    ):
        response = await _call(client, type=FOCUS, **message)
        assert not response["success"], message
        assert response["error"]["code"] == code, message


async def _lamp_an_automation_names(hass: HomeAssistant) -> tuple[str, str, str]:
    """Put the lamp in the kitchen, with a light an automation switches on.

    Returns the IDs of the kitchen, the lamp and its light.
    """
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("deconz")[0]
    light = (
        er.async_get(hass)
        .async_get_or_create(
            "light", "deconz", "lamp", config_entry=entry, device_id=lamp_id
        )
        .entity_id
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "lamp_on",
                "alias": "Lamp on",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "actions": [
                    {"action": "light.turn_on", "target": {"entity_id": light}}
                ],
            }
        },
    )
    await hass.async_block_till_done()
    return kitchen_id, lamp_id, light


async def test_who_uses_one_thing(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test what uses a device or an entity, the counts, and one that is not there."""
    await set_up_spook()
    kitchen_id, lamp_id, light = await _lamp_an_automation_names(hass)
    client = await hass_ws_client(hass)

    response = await _call(client, type=IMPACT, device_id=lamp_id)
    assert response["success"], response
    (row,) = response["result"]["uses"]["automation"]
    assert row["id"] == "automation.lamp_on"
    assert row["entities"] == [light]
    assert row["edit_url"] == "/config/automation/edit/lamp_on"

    response = await _call(client, type=IMPACT, entity_id=light)
    assert response["success"], response
    assert response["result"]["thing"] == {"device_id": lamp_id, "entity_id": light}

    response = await _call(client, type=USAGE_COUNTS)
    assert response["success"], response
    one_automation = {"direct": 1, "through": 0, "kinds": {"automation": 1}}
    assert response["result"]["things"] == {lamp_id: one_automation}
    assert response["result"]["areas"] == {kitchen_id: one_automation}
    assert response["result"]["kinds"] == {"automation": 1}

    for message, code in (
        ({"device_id": "nothing"}, websocket_api.ERR_NOT_FOUND),
        ({"entity_id": "light.nothing"}, websocket_api.ERR_NOT_FOUND),
        ({}, websocket_api.ERR_INVALID_FORMAT),
    ):
        response = await _call(client, type=IMPACT, **message)
        assert not response["success"], message
        assert response["error"]["code"] == code, message


async def test_what_one_automation_reaches(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the reach of an automation is the tool's, with roles and the scripts it calls.

    One rule: the command and `spook__automation_reach` answer from the same
    reading. A script that is gone is called all the same, by its ID.
    """
    await set_up_spook()
    _kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    light = (
        er.async_get(hass)
        .async_get_or_create(
            "light",
            "deconz",
            "lamp",
            config_entry=hass.config_entries.async_entries("deconz")[0],
            device_id=lamp_id,
        )
        .entity_id
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "wake_up": {"alias": "Wake up", "sequence": []},
                "again": {
                    "sequence": [{"action": "script.again"}],
                },
            }
        },
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "morning",
                "alias": "Morning",
                "triggers": [{"trigger": "homeassistant", "event": "start"}],
                "conditions": [
                    {"condition": "state", "entity_id": light, "state": "off"}
                ],
                "actions": [
                    {"action": "script.wake_up"},
                    {"action": "script.gone"},
                    {
                        "action": "script.turn_on",
                        "target": {"entity_id": "script.again"},
                    },
                    {"action": "script.{{ states('input_text.which') }}"},
                ],
            }
        },
    )
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)

    response = await _call(client, type=REACH, place="automation.morning")
    assert response["success"], response
    reach = response["result"]
    assert reach["place"]["id"] == "automation.morning"
    # The script a template picks is not a call: it is unsure.
    assert reach["place"]["unsure"] == ["calls_worked_out"]
    assert reach["calls"] == [
        {"id": "script.again", "name": "again", "known": True},
        {"id": "script.gone", "name": None, "known": False},
        {"id": "script.wake_up", "name": "Wake up", "known": True},
    ]
    (light_row,) = [row for row in reach["entities"] if row["entity_id"] == light]
    assert light_row["roles"] == ["checks"]
    assert reach["devices"][lamp_id] == {
        "how": ["entity"],
        "roles": ["checks"],
        "hubs": [],
    }
    assert "not_read" in reach

    usages = await async_get_xray_usage(hass).async_usages()
    model = await async_get_xray(hass).async_index()
    assert {key: value for key, value in reach.items() if key != "not_read"} == (
        async_reach(hass, model, usages, ("automation", "automation.morning"))
    )
    # pylint: disable-next=protected-access
    told = await AutomationReachTool()._async_run(  # noqa: SLF001
        hass,
        {"automation": "automation.morning", "limit": 10},
        LLMContext(
            platform="test",
            context=None,
            language=None,
            assistant=None,
            device_id=None,
        ),
    )
    assert told.data is not None
    assert told.data["calls"] == reach["calls"]

    # A script that calls itself is one call, and nothing loops.
    response = await _call(client, type=REACH, place="script.again")
    assert response["success"], response
    assert response["result"]["calls"] == [
        {"id": "script.again", "name": "again", "known": True}
    ]

    for place in ("automation.nothing", "light.not_a_place", "nothing"):
        response = await _call(client, type=REACH, place=place)
        assert not response["success"], place
        assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND, place


async def test_a_changed_place_ticks_once_somebody_asked(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a helper that changes what it names ticks with `usages`.

    Not before anybody asked what uses what: then nothing is read, and
    there is nothing to say changed.
    """
    await set_up_spook()
    _kitchen_id, lamp_id, light = await _lamp_an_automation_names(hass)
    words = MockConfigEntry(
        domain="template",
        title="Lamp in words",
        options={"template_type": "sensor", "name": "Words", "state": "{{ 1 }}"},
    )
    words.add_to_hass(hass)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    hass.config_entries.async_update_entry(
        words, options={**words.options, "state": "{{ 2 }}"}
    )
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert await _nothing_sent(client)

    assert (await _call(client, type=IMPACT, device_id=lamp_id))["success"]
    hass.config_entries.async_update_entry(
        words, options={**words.options, "state": "{{ states('" + light + "') }}"}
    )
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"changed": ["usages"], "areas": []}
    response = await _call(client, type=IMPACT, device_id=lamp_id)
    assert {row["id"] for row in response["result"]["uses"]["template"]} == {
        words.entry_id
    }


async def test_what_changes_an_answer_ticks_too(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a tick when only why a place is off changes, or an ask got there first.

    Switching an automation off, or disabling a helper, changes no place,
    only its `off`. And a change an ask read before the tick is still told:
    the other subscribers did not ask. A group given other members is such
    a change that says nothing else.
    """
    await set_up_spook()
    _kitchen_id, lamp_id, light = await _lamp_an_automation_names(hass)
    assert await async_setup_component(
        hass, "group", {"group": {"lamps": {"entities": ["light.elsewhere"]}}}
    )
    await hass.async_block_till_done()
    words = MockConfigEntry(
        domain="template",
        title="Lamp in words",
        options={"template_type": "sensor", "name": "Words", "state": "{{ 1 }}"},
    )
    words.add_to_hass(hass)
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]
    assert (await _call(client, type=IMPACT, device_id=lamp_id))["success"]

    async def tick() -> None:
        for _ in range(2):
            freezer.tick(_PAST_TICK)
            async_fire_time_changed(hass)
            await hass.async_block_till_done()

    await hass.services.async_call(
        "group", "set", {"object_id": "lamps", "entities": [light]}, blocking=True
    )
    response = await _call(client, type=IMPACT, device_id=lamp_id)
    assert [row["id"] for row in response["result"]["uses"]["group"]] == ["group.lamps"]
    await tick()
    assert await _next_event(client, msg_id) == {"changed": ["usages"], "areas": []}

    hass.config_entries.async_update_entry(
        words, options={**words.options, "state": "{{ states('" + light + "') }}"}
    )
    await tick()
    assert await _next_event(client, msg_id) == {"changed": ["usages"], "areas": []}

    await hass.services.async_call(
        "automation", "turn_off", {"entity_id": "automation.lamp_on"}, blocking=True
    )
    await tick()
    assert await _next_event(client, msg_id) == {"changed": ["usages"], "areas": []}

    await hass.config_entries.async_set_disabled_by(
        words.entry_id, ConfigEntryDisabler.USER
    )
    await tick()
    assert await _next_event(client, msg_id) == {"changed": ["usages"], "areas": []}

    # Hidden, no area or label reaches it any more.
    er.async_get(hass).async_update_entity(light, hidden_by=er.RegistryEntryHider.USER)
    await tick()
    # The model says the entity changed too, in an event of its own.
    await client.send_json_auto_id({"type": "ping"})
    changed: set[str] = set()
    while (message := await client.receive_json())["type"] == "event":
        changed.update(message["event"]["changed"])
    assert message["type"] == "pong"
    assert changed == {"entities", "usages"}

    # Shown again, but as a setting: an area leaves those out too.
    er.async_get(hass).async_update_entity(light, hidden_by=None)
    await tick()
    await client.send_json_auto_id({"type": "ping"})
    while (message := await client.receive_json())["type"] == "event":
        pass
    er.async_get(hass).async_update_entity(light, entity_category=EntityCategory.CONFIG)
    await tick()
    await client.send_json_auto_id({"type": "ping"})
    changed = set()
    while (message := await client.receive_json())["type"] == "event":
        changed.update(message["event"]["changed"])
    assert message["type"] == "pong"
    assert "usages" in changed


async def _changed(client: MockHAClientWebSocket) -> set[str]:
    """Return what the events on their way say changed, up to a ping."""
    await client.send_json_auto_id({"type": "ping"})
    changed: set[str] = set()
    while (message := await client.receive_json())["type"] == "event":
        changed.update(message["event"]["changed"])
    assert message["type"] == "pong"
    return changed


async def test_a_hub_or_a_disabled_entity_ticks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a tick when a device goes behind a hub, or an entity is disabled.

    Behind a hub, the hub's answer has more behind it. A disabled one is no
    longer read.
    """
    await set_up_spook()
    _kitchen_id, lamp_id, light = await _lamp_an_automation_names(hass)
    hub = dr.async_get(hass).async_get_or_create(
        config_entry_id=hass.config_entries.async_entries("deconz")[0].entry_id,
        identifiers={("deconz", "bridge")},
        name="Bridge",
    )
    client = await hass_ws_client(hass)
    await _call(client, type=SUBSCRIBE)
    assert (await _call(client, type=IMPACT, device_id=lamp_id))["success"]

    async def tick() -> None:
        for _ in range(2):
            freezer.tick(_PAST_TICK)
            async_fire_time_changed(hass)
            await hass.async_block_till_done()

    await tick()
    await _changed(client)

    dr.async_get(hass).async_update_device(lamp_id, via_device_id=hub.id)
    await tick()
    assert "usages" in await _changed(client)

    er.async_get(hass).async_update_entity(
        light, disabled_by=er.RegistryEntryDisabler.USER
    )
    await tick()
    assert "usages" in await _changed(client)


async def test_since_when_a_thing_in_focus_is_not_reachable(  # pylint: disable=too-many-locals
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the device in focus and the others say since when they are not reachable.

    Spook added to a home that runs waits before it notes anything: until
    then nobody knows since when. A device that went after is exact, one
    that reports says nothing. Not on the overview.
    """
    _kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("deconz")[0]
    registry = dr.async_get(hass)
    bridge_id = registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("deconz", "bridge")},
        name="Bridge",
    ).id
    registry.async_update_device(lamp_id, via_device_id=bridge_id)
    entities = er.async_get(hass)
    light = entities.async_get_or_create(
        "light", "deconz", "lamp", config_entry=entry, device_id=lamp_id
    ).entity_id
    bridge = entities.async_get_or_create(
        "binary_sensor", "deconz", "bridge", config_entry=entry, device_id=bridge_id
    ).entity_id
    hass.states.async_set(light, "on")
    hass.states.async_set(bridge, "unavailable")
    await set_up_spook()
    client = await hass_ws_client(hass)

    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["device"]["unavailable_since"] is None
    assert focus["others"][bridge_id]["unavailable_since"] == {
        "at": None,
        "exact": False,
    }

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    settled_at = dt_util.utcnow()
    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["others"][bridge_id]["unavailable_since"] == {
        "at": settled_at.isoformat(),
        "exact": False,
    }

    freezer.tick(BACK_AFTER)
    hass.states.async_set(light, "unavailable")
    await hass.async_block_till_done()
    went = dt_util.utcnow()
    focus = (await _call(client, type=FOCUS, device_id=lamp_id))["result"]
    assert focus["device"]["unavailable_since"] == {
        "at": went.isoformat(),
        "exact": True,
    }

    overview = (await _call(client, type=OVERVIEW))["result"]
    assert all("unavailable_since" not in row for row in overview["devices"])


async def test_a_moment_known_at_settling_ticks(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test settling ticks where a device got its moment.

    No state changed: without the tick, a page in focus would keep saying
    nobody knows since when.
    """
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    entry = hass.config_entries.async_entries("deconz")[0]
    light = er.async_get(hass).async_get_or_create(
        "light", "deconz", "lamp", config_entry=entry, device_id=lamp_id
    )
    hass.states.async_set(light.entity_id, "unavailable")
    await set_up_spook()
    client = await hass_ws_client(hass)
    assert (await _call(client, type=FOCUS, device_id=lamp_id))["success"]
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {
        "changed": ["states"],
        "areas": [kitchen_id],
    }


@pytest.mark.parametrize(
    "message",
    [
        {"type": OVERVIEW},
        {"type": AREA, "area_id": None},
        {"type": FOCUS, "device_id": "lamp"},
        {"type": IMPACT, "device_id": "lamp"},
        {"type": REACH, "place": "automation.lamp_on"},
        {"type": USAGE_COUNTS},
        {"type": SUBSCRIBE},
    ],
)
async def test_it_is_for_administrators_only(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
    message: dict[str, Any],
) -> None:
    """Test how a home hangs together is for administrators only."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _call(client, **message)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


async def test_a_change_ticks_with_what_changed(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a move ticks once, a moment later, saying what and where.

    Subscribed before anything asked for the overview, it still hears.
    """
    await set_up_spook()
    kitchen_id, lamp_id = _lamp_in_the_kitchen(hass)
    client = await hass_ws_client(hass)
    response = await _call(client, type=SUBSCRIBE)
    assert response["success"], response
    msg_id = response["id"]

    hall = ar.async_get(hass).async_create("Hall")
    dr.async_get(hass).async_update_device(lamp_id, area_id=hall.id)
    await hass.async_block_till_done()
    assert await _nothing_sent(client)

    freezer.tick(_PAST_TICK)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {
        "changed": ["areas", "devices"],
        "areas": sorted([kitchen_id, hall.id]),
    }
    assert await _nothing_sent(client)


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    The commands refuse until Spook is back.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = (await _call(client, type=SUBSCRIBE))["id"]

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await _next_event(client, msg_id) == {"not_loaded": True}
    for message in ({"type": OVERVIEW}, {"type": FOCUS, "device_id": "lamp"}):
        response = await _call(client, **message)
        assert response["error"]["code"] == "not_loaded"
