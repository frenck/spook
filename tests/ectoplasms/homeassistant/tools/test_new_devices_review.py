"""Tests for the spook__new_devices_review tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.components.config.llm import _resolve_short_flow_id
from homeassistant.components.homeassistant.exposed_entities import (
    async_expose_entity,
)
from homeassistant.config_entries import SOURCE_ZEROCONF, ConfigFlow
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools.config_entries import find_flow
from custom_components.spook.xray.model import DATA_XRAY, async_get_xray
from custom_components.spook.xray.usage import DATA_XRAY_USAGE
import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.config_entries import ConfigFlowResult
    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__new_devices_review"

# The devices added lately that are not disabled: bare, desk and weather.
_NEW_DEVICES = 3
# The entities of the bare lamp: a light, a sensor and a disabled one.
_BARE_ENTITIES = 3
# What nothing uses: the bare lamp, and the weather service.
_NOT_USED = 2

# Everything there is to do for a device, in the order the tool lists it.
_ALL_TODO = [
    "no_area",
    "default_name",
    "not_used",
    "not_exposed",
    "entities_unavailable",
    "entities_disabled_by_integration",
]


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


class _House:
    """Makes devices the way integrations and the person would."""

    def __init__(self, hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
        """Start with an integration that has devices."""
        self.hass = hass
        self.freezer = freezer
        self.entry = MockConfigEntry(domain="hue", title="Hue bridge")
        self.entry.add_to_hass(hass)

    def device(self, name: str, **settings: Any) -> dr.DeviceEntry:
        """Make a device, a minute after the one before."""
        self.freezer.tick(timedelta(minutes=1))
        return dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={("hue", name)},
            name=name,
            **settings,
        )

    def entity(
        self, entity_id: str, device: dr.DeviceEntry, state: str = "on", **settings: Any
    ) -> str:
        """Make an entity of a device, with a state."""
        domain, object_id = entity_id.split(".")
        entry = er.async_get(self.hass).async_get_or_create(
            domain,
            "hue",
            object_id,
            suggested_object_id=object_id,
            config_entry=self.entry,
            device_id=device.id,
            **settings,
        )
        if entry.disabled_by is None:
            self.hass.states.async_set(entry.entity_id, state)
        return entry.entity_id


@pytest.fixture
async def house(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> dict[str, str]:
    """Set up a house with a few devices added lately, and one long ago.

    A bare lamp with everything still to do, a desk lamp that is done, a
    weather service, and a disabled device.
    """
    builder = _House(hass, freezer)
    kitchen = ar.async_get(hass).async_create("Kitchen")

    freezer.tick(timedelta(days=-30))
    old = builder.device("Old lamp")
    freezer.tick(timedelta(days=30))

    bare = builder.device("Bare lamp")
    bare_light = builder.entity("light.bare", bare)
    async_expose_entity(hass, "conversation", bare_light, should_expose=False)
    gone = builder.entity("sensor.bare_power", bare, state=STATE_UNAVAILABLE)
    hidden = builder.entity(
        "sensor.bare_signal",
        bare,
        entity_category=er.EntityCategory.DIAGNOSTIC,
        disabled_by=er.RegistryEntryDisabler.INTEGRATION,
    )

    desk = builder.device("Desk")
    dr.async_get(hass).async_update_device(
        desk.id, area_id=kitchen.id, name_by_user="Desk lamp"
    )
    builder.entity("light.desk", desk)

    weather = builder.device("Weather account", entry_type=dr.DeviceEntryType.SERVICE)
    builder.device("Off", disabled_by=dr.DeviceEntryDisabler.USER)

    # The desk lamp is used through its room, never by its name.
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "alias": "Kitchen on",
                    "triggers": [{"trigger": "homeassistant", "event": "start"}],
                    "actions": [
                        {
                            "action": "light.turn_on",
                            "target": {"area_id": kitchen.id},
                        }
                    ],
                }
            ]
        },
    )
    await hass.async_block_till_done()

    return {
        "old": old.id,
        "bare": bare.id,
        "bare_light": bare_light,
        "gone": gone,
        "hidden": hidden,
        "desk": desk.id,
        "weather": weather.id,
    }


def _todo(row: dict[str, Any]) -> list[str]:
    """Return the kinds of what is still to do for a device."""
    return [todo["kind"] for todo in row["todo"]]


async def test_what_is_left_to_do_per_new_device(
    call: CallTool, hass_admin_user: MockUser, house: dict[str, str]
) -> None:
    """Test each new device says what is left, newest first, the old one left out."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert result.data["total"] == _NEW_DEVICES
    assert result.data["left_out"] == {"disabled": 1}
    weather, desk, bare = result.data["devices"]
    assert [weather["device_id"], desk["device_id"], bare["device_id"]] == [
        house["weather"],
        house["desk"],
        house["bare"],
    ]

    # Everything still to do, each with the tool that does it.
    assert _todo(bare) == _ALL_TODO
    todo = {item["kind"]: item for item in bare["todo"]}
    assert todo["not_exposed"]["entity_ids"] == [house["bare_light"]]
    assert todo["entities_unavailable"]["entity_ids"] == [house["gone"]]
    assert todo["entities_disabled_by_integration"]["entity_ids"] == [house["hidden"]]
    assert todo["no_area"]["next"].startswith("config__update_device_settings")
    assert todo["not_exposed"]["next"] == "spook__set_exposure"
    assert bare["area"] is None
    assert bare["entities"] == _BARE_ENTITIES
    assert bare["integration_name"] == "Philips Hue"
    assert "needs_no_area" not in bare

    # Placed, named, used through its room and exposed: nothing left.
    assert desk["todo"] == []
    assert desk["name"] == "Desk lamp"
    assert desk["area"] == "Kitchen"

    # A service needs no room, and keeps the name it came with.
    assert _todo(weather) == ["not_used"]
    assert "integration" in weather["needs_no_area"]

    assert result.data["counts"] == {
        "no_area": 1,
        "default_name": 1,
        "not_used": _NOT_USED,
        "not_exposed": 1,
        "entities_unavailable": 1,
        "entities_disabled_by_integration": 1,
    }
    assert list(result.data["kinds"]) == _ALL_TODO
    assert result.data["assist_exposes_new_entities"] is True
    assert result.data["not_read"]
    assert result.data["discovered"] == []
    assert "spook__network_devices" in result.data["what_else"]
    assert "next" not in result.data


async def test_a_name_use_counts_as_used(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
) -> None:
    """Test a scene that sets the bare lamp makes it used."""
    assert await async_setup_component(
        hass,
        "scene",
        {"scene": [{"name": "Dinner", "entities": {house["bare_light"]: "on"}}]},
    )
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    bare = next(
        row for row in result.data["devices"] if row["device_id"] == house["bare"]
    )
    assert "not_used" not in _todo(bare)


async def test_a_use_added_while_the_model_is_read_counts(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    house: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the places are read after the model, not from before it.

    A scene that sets the bare lamp, made while the model is built, is
    seen: the lamp is not called unused.
    """
    xray = async_get_xray(hass)
    build = xray.async_index

    async def _build_while_a_scene_comes() -> Any:
        assert await async_setup_component(
            hass,
            "scene",
            {"scene": [{"name": "Dinner", "entities": {house["bare_light"]: "on"}}]},
        )
        return await build()

    monkeypatch.setattr(xray, "async_index", _build_while_a_scene_comes)

    result = await call(_NAME, hass_admin_user)

    bare = next(
        row for row in result.data["devices"] if row["device_id"] == house["bare"]
    )
    assert "not_used" not in _todo(bare)


@pytest.mark.usefixtures("house")
async def test_the_window_and_the_pages(
    call: CallTool, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """Test the window narrows to hours, and counts cover every page."""
    freezer.tick(timedelta(hours=3))

    result = await call(_NAME, hass_admin_user, since_hours=2)
    assert result.data["total"] == 0
    assert result.data["devices"] == []

    result = await call(_NAME, hass_admin_user, since_hours=4, limit=1)
    assert result.data["total"] == _NEW_DEVICES
    assert len(result.data["devices"]) == 1
    assert result.data["counts"]["not_used"] == _NOT_USED
    assert "offset 1" in result.data["next"]

    result = await call(_NAME, hass_admin_user, since_days=1, offset=2)
    assert [row["name"] for row in result.data["devices"]] == ["Bare lamp"]

    result = await call(_NAME, hass_admin_user, since_days=1, since_hours=1)
    assert result.error
    assert "not both" in result.data["error"]


class _GadgetFlow(ConfigFlow):
    """A config flow that finds gadgets, and waits to be confirmed."""

    VERSION = 1

    async def async_step_zeroconf(self, discovery_info: dict[str, Any]) -> Any:
        """Note what the gadget told about itself, and wait on somebody."""
        await self.async_set_unique_id(discovery_info["serial"])
        self.context["title_placeholders"] = {"name": discovery_info["name"]}
        return await self.async_step_confirm()

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Wait for somebody to fill in the form."""
        return await self.async_step_confirm(user_input)

    async def async_step_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Wait for somebody to set the gadget up."""
        del user_input
        return self.async_show_form(step_id="confirm")


@pytest.fixture
def gadget(hass: HomeAssistant) -> Iterator[None]:
    """Provide an integration that discovers gadgets."""
    mock_integration(hass, MockModule("gadget"))
    mock_platform(hass, "gadget.config_flow", None)
    with mock_config_flow("gadget", _GadgetFlow):
        yield


@pytest.mark.usefixtures("gadget")
async def test_discoveries_that_wait(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a discovery waiting to be set up is listed, one somebody started is not."""
    found = await hass.config_entries.flow.async_init(
        "gadget",
        context={"source": SOURCE_ZEROCONF},
        data={"serial": "AB12", "name": "Desk gadget"},
    )
    await hass.config_entries.flow.async_init("gadget", context={"source": "user"})
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert result.data["total"] == 0
    assert result.data["discovered"] == [
        {
            "flow_id": f"gadget:{found['flow_id'][-4:]}",
            "integration": "gadget",
            "integration_name": "gadget",
            "title": "Desk gadget",
            "source": SOURCE_ZEROCONF,
        }
    ]
    assert "spook__ignore_discovery" in result.data["discovered_next"]

    # The short ID is one config__configure_flow and spook__ignore_discovery
    # take, and it is this discovery.
    short_id = result.data["discovered"][0]["flow_id"]
    _, flow = _resolve_short_flow_id(hass, short_id)
    assert flow["flow_id"] == found["flow_id"]
    ignorable = find_flow(hass, short_id)
    assert ignorable is not None
    assert ignorable["flow_id"] == found["flow_id"]
    # Asking sets nothing up, and closes nothing.
    assert {
        flow["context"]["source"]
        for flow in hass.config_entries.flow.async_progress_by_handler("gadget")
    } == {SOURCE_ZEROCONF, "user"}
