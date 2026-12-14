"""Tests for spook/batteries/subscribe.

What the batteries card and badge show: the batteries that count, with
what Spook's list and label keep out already left out, so a frontend never
gets the list itself.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import pytest

from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.auth.permissions import PermissionLookup
from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)

from custom_components.spook.base.settings import async_get_settings
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.websocket.batteries_subscribe import (
    _device_area_changed,
    _entity_changed,
)
from custom_components.spook.issues.exclusions import async_label_id

from tests.bare_spook_helpers import bare_spook
from tests.battery_device_helpers import BatteryDeviceParts, add_battery_device

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.core import HomeAssistant

COMMAND = "spook/batteries/subscribe"

# Past the moment Spook works the list out again after a change.
_PAST_COOLDOWN = timedelta(seconds=2)

_BATTERY = {"device_class": "battery"}

# What counts in the house of the `house` fixture, before anything changes.
_COUNTED = ["binary_sensor.lock_low", "sensor.door", "sensor.no_registry"]


def _battery(
    hass: HomeAssistant,
    object_id: str,
    *,
    domain: str = "sensor",
    device_id: str | None = None,
    platform: str = "test",
) -> str:
    """Add a battery to the registry and the states, and return its entity ID."""
    entry = er.async_get(hass).async_get_or_create(
        domain, platform, object_id, suggested_object_id=object_id, device_id=device_id
    )
    hass.states.async_set(entry.entity_id, "5", _BATTERY)
    return entry.entity_id


@pytest.fixture(name="house")
async def fixture_house(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
    freezer: FrozenDateTimeFactory,
) -> dict[str, str]:
    """Set Spook up bare, in a house with batteries kept out every way there is.

    Returns the IDs of what a test changes.
    """
    _ = skip_dependency_setup, freezer
    await bare_spook(hass, monkeypatch)()
    label_id = async_label_id(hass)
    assert label_id is not None

    config_entry = MockConfigEntry(domain="test")
    config_entry.add_to_hass(hass)
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    settings = async_get_settings(hass)

    def device(name: str, area_id: str | None = None) -> str:
        device_id = devices.async_get_or_create(
            config_entry_id=config_entry.entry_id,
            identifiers={("test", name)},
            name=name,
        ).id
        if area_id is not None:
            devices.async_update_device(device_id, area_id=area_id)

        return device_id

    door = device("Door")
    _battery(hass, "door", device_id=door)
    _battery(hass, "lock_low", domain="binary_sensor")
    hass.states.async_set("sensor.no_registry", "5", _BATTERY)
    hass.states.async_set("sensor.temperature", "21", {"device_class": "temperature"})

    # Spook's label, on the entity, and on a device.
    entities.async_update_entity(_battery(hass, "labelled"), labels={label_id})
    labelled_device = device("Labelled")
    devices.async_update_device(labelled_device, labels={label_id})
    _battery(hass, "on_labelled_device", device_id=labelled_device)

    # On Spook's list in its panel: the entity, its device, and its area.
    settings.async_add_exclusion("entity", _battery(hass, "skipped"))
    skipped_device = device("Skipped")
    settings.async_add_exclusion("device", skipped_device)
    _battery(hass, "on_skipped_device", device_id=skipped_device)
    shed = ar.async_get(hass).async_create("Shed").id
    settings.async_add_exclusion("area", shed)
    _battery(hass, "in_skipped_area", device_id=device("Shed motion", shed))

    # Hidden, like in Home Assistant's Maintenance view, and a phone.
    entities.async_update_entity(
        _battery(hass, "hidden"), hidden_by=er.RegistryEntryHider.USER
    )
    _battery(hass, "phone", platform="mobile_app")

    await hass.async_block_till_done()
    return {"door": "sensor.door", "door_device": door, "label_id": label_id}


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription."""
    message = await client.receive_json()

    assert message["id"] == msg_id
    assert message["type"] == "event"
    return message["event"]


async def _let_it_settle(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the wait between two looks pass."""
    freezer.tick(_PAST_COOLDOWN)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


@pytest.mark.usefixtures("house")
async def test_a_user_without_admin_rights_gets_the_batteries_that_count(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Test a dashboard user gets what counts, and nothing of what is kept out.

    Not what carries the label, not what is on the list by itself, its
    device or its area, not a hidden one, and not a phone.
    """
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)

    assert await _next_event(client, msg_id) == {"batteries": _COUNTED}


@pytest.mark.usefixtures("house")
async def test_a_user_gets_only_the_batteries_they_may_read(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a battery this user may not read is left out, first and later.

    The one of the lock counts, and is not theirs to read. A new battery
    they may not read is no news for them either.
    """
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {"sensor.door": True, "sensor.remote": True}}}
    )
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)
    first = await _next_event(client, msg_id)

    hass.states.async_set("sensor.attic", "50", _BATTERY)
    await hass.async_block_till_done()
    hass.states.async_set("sensor.remote", "50", _BATTERY)
    await _let_it_settle(hass, freezer)
    later = await _next_event(client, msg_id)

    assert first == {"batteries": ["sensor.door"]}
    assert later == {"batteries": ["sensor.door", "sensor.remote"]}


@pytest.mark.usefixtures("house")
async def test_a_user_moved_to_another_group_gets_the_batteries_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
) -> None:
    """Test a user who may read more from now on gets those batteries too."""
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {"sensor.door": True}}})
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)
    first = await _next_event(client, msg_id)

    await hass.auth.async_update_user(hass_read_only_user, group_ids=[GROUP_ID_ADMIN])
    await hass.async_block_till_done()

    assert first == {"batteries": ["sensor.door"]}
    assert await _next_event(client, msg_id) == {"batteries": _COUNTED}


async def test_a_device_moved_into_an_area_a_user_may_read_sends_them_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_user: MockUser,
    hass_read_only_access_token: str,
    house: dict[str, str],
) -> None:
    """Test a battery comes along once its device is where this user may read.

    Home Assistant grants reading by area too. Spook keeps nothing out
    here, so its exclusions have nothing to say about the move.
    """
    hall = ar.async_get(hass).async_create("Hall").id
    # Reading by area looks in the registries, which a mock user has not.
    hass_read_only_user.perm_lookup = PermissionLookup(
        er.async_get(hass), dr.async_get(hass)
    )
    hass_read_only_user.mock_policy({"entities": {"area_ids": {hall: True}}})
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)
    first = await _next_event(client, msg_id)

    dr.async_get(hass).async_update_device(house["door_device"], area_id=hall)
    await hass.async_block_till_done()

    assert first == {"batteries": []}
    assert await _next_event(client, msg_id) == {"batteries": ["sensor.door"]}


@pytest.mark.parametrize(
    ("event_data", "moved"),
    [
        ({"action": "update", "changes": {"area_id": None}}, True),
        # Part of another device from now on, whose area it is in then.
        ({"action": "update", "changes": {"parent_device_id": None}}, True),
        ({"action": "update", "changes": {"name_by_user": None}}, False),
        ({"action": "create"}, False),
    ],
)
def test_which_device_changes_count_as_a_move(
    event_data: dict[str, Any],
    moved: bool,  # noqa: FBT001
) -> None:
    """Test only a change of where a device is works the batteries out again."""
    assert _device_area_changed(event_data) is moved


@pytest.mark.parametrize(
    ("event_data", "may_change"),
    [
        # One more or one less next to a level says whether it can be a limit.
        ({"action": "create", "entity_id": "sensor.limit"}, True),
        ({"action": "remove", "entity_id": "sensor.limit"}, True),
        ({"action": "create", "entity_id": "light.desk"}, False),
        *(
            (
                {
                    "action": "update",
                    "entity_id": "sensor.limit",
                    "changes": {changed: None},
                },
                changed != "name",
            )
            for changed in (
                "device_class",
                "device_id",
                "disabled_by",
                "entity_category",
                "hidden_by",
                "name",
                "original_device_class",
                "platform",
                "unit_of_measurement",
            )
        ),
    ],
)
def test_which_entity_changes_can_change_the_batteries(
    event_data: dict[str, Any],
    may_change: bool,  # noqa: FBT001
) -> None:
    """Test everything of an entity that decides works the batteries out again."""
    assert _entity_changed(event_data) is may_change


@pytest.mark.usefixtures("house")
async def test_a_limit_without_a_state_that_goes_sends_them_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the level comes back with the limit gone, without any state change."""
    add_battery_device(hass, BatteryDeviceParts("limits", {"1": "5", "2": "80"}))
    registry = er.async_get(hass)
    level = registry.async_get_entity_id("sensor", "limits", "device-1")
    limit = registry.async_get_entity_id("sensor", "limits", "device-2")
    assert level is not None
    assert limit is not None
    hass.states.async_remove(limit)
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"batteries": _COUNTED}

    registry.async_remove(limit)
    await _let_it_settle(hass, freezer)

    assert await _next_event(client, msg_id) == {
        "batteries": sorted([*_COUNTED, level])
    }


@pytest.mark.usefixtures("house")
async def test_a_level_that_may_be_a_limit_is_not_sent(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the card gets no limits, so it calls low what Spook calls low.

    A home battery keeps its levels: the card hears that it is one, and they
    say whether it went silent. The packs of a lock come along too, and leave
    once the integration says they are no batteries of its own.
    """
    levels = {"1": "0", "2": "81"}
    add_battery_device(hass, BatteryDeviceParts("limits", levels))
    add_battery_device(
        hass, BatteryDeviceParts("inverter", levels, {"battery_power": "power"})
    )
    add_battery_device(
        hass, BatteryDeviceParts("lock", levels, category=EntityCategory.DIAGNOSTIC)
    )
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)

    registry = er.async_get(hass)

    def of(platform: str) -> set[str]:
        return {
            entity_id
            for number in levels
            if (
                entity_id := registry.async_get_entity_id(
                    "sensor", platform, f"device-{number}"
                )
            )
        }

    seen = set((await _next_event(client, msg_id))["batteries"])
    assert seen == {*_COUNTED, *of("inverter"), *of("lock")}

    for entity_id in of("lock"):
        registry.async_update_entity(entity_id, entity_category=None)
    await _let_it_settle(hass, freezer)

    seen = set((await _next_event(client, msg_id))["batteries"])
    assert seen == {*_COUNTED, *of("inverter")}


async def test_the_list_changing_sends_the_batteries_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a battery skipped in the panel goes, and comes back off the list."""
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)
    settings = async_get_settings(hass)

    settings.async_add_exclusion("device", house["door_device"])
    await hass.async_block_till_done()
    skipped = await _next_event(client, msg_id)

    settings.async_remove_exclusion("device", house["door_device"])
    await _let_it_settle(hass, freezer)
    back = await _next_event(client, msg_id)

    assert house["door"] not in skipped["batteries"]
    assert back == {"batteries": _COUNTED}


async def test_the_label_put_on_sends_the_batteries_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
) -> None:
    """Test a battery whose device gets Spook's label goes."""
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    dr.async_get(hass).async_update_device(
        house["door_device"], labels={house["label_id"]}
    )
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {
        "batteries": ["binary_sensor.lock_low", "sensor.no_registry"]
    }


@pytest.mark.usefixtures("house")
async def test_a_battery_that_comes_or_is_hidden_sends_them_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a new battery comes along, and one hidden goes.

    A level that changes is no news: the frontend has the states. So the
    event after it is the one of the new battery.
    """
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    hass.states.async_set("sensor.door", "4", _BATTERY)
    hass.states.async_set("sensor.remote", "50", _BATTERY)
    await hass.async_block_till_done()
    came = await _next_event(client, msg_id)

    er.async_get(hass).async_update_entity(
        "sensor.door", hidden_by=er.RegistryEntryHider.USER
    )
    await _let_it_settle(hass, freezer)
    hidden = await _next_event(client, msg_id)

    assert came == {"batteries": sorted([*_COUNTED, "sensor.remote"])}
    assert hidden == {
        "batteries": ["binary_sensor.lock_low", "sensor.no_registry", "sensor.remote"]
    }


async def test_spook_going_ends_the_subscription(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    house: dict[str, str],
) -> None:
    """Test an unloading Spook says so, so the frontend waits for it."""
    _ = house
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)
    (entry,) = hass.config_entries.async_entries(DOMAIN)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"not_loaded": True}
