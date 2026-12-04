"""Tests for the spook__zwave_config_parameters tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..conftest import device_id
from .conftest import set_node

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__zwave_config_parameters"
KITCHEN = 3
CONFIGURATION = 112


def _parameter(number: int, label: str, value: Any, **metadata: Any) -> dict[str, Any]:
    """Return a configuration parameter, as Z-Wave JS sends it."""
    return {
        "commandClass": CONFIGURATION,
        "commandClassName": "Configuration",
        "endpoint": 0,
        "property": number,
        "propertyName": label,
        "metadata": {
            "type": "number",
            "readable": True,
            "writeable": True,
            "label": label,
            **metadata,
        },
        "value": value,
    }


# Says what each of its values means.
_LED = _parameter(
    1,
    "LED indicator",
    0,
    description="When the LED lights up",
    min=0,
    max=2,
    default=1,
    states={"0": "Off", "1": "On when off", "2": "Always on"},
)
DELAY_SECONDS = 30
COLOURS = 100

# A number, in a unit: nothing to look up.
_DELAY = _parameter(
    2, "Auto off delay", DELAY_SECONDS, min=0, max=3600, default=0, unit="seconds"
)
# Too many choices to hand out each of them.
_COLOUR = _parameter(
    3,
    "Night light colour",
    7,
    min=0,
    max=99,
    default=0,
    states={str(number): f"Colour {number}" for number in range(COLOURS)},
)


async def test_what_each_value_means(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A value and the default say what they mean, by the parameter's states."""
    set_node(network, KITCHEN, values=[_LED, _DELAY, _COLOUR])

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert not result.error
    data = result.data
    assert data["device_id"] == device_id(hass, KITCHEN)
    assert data["node_id"] == KITCHEN
    assert data["total"] == len(data["parameters"])
    assert "warning" not in data
    assert "zwave_js.set_config_parameter" in data["next"]

    led, delay, colour = data["parameters"]
    assert led == {
        "property": 1,
        "endpoint": 0,
        "label": "LED indicator",
        "description": "When the LED lights up",
        "value": 0,
        "value_meaning": "Off",
        "default": 1,
        "default_meaning": "On when off",
        "min": 0,
        "max": 2,
        "writeable": True,
        "readable": True,
        "states": {"0": "Off", "1": "On when off", "2": "Always on"},
    }
    assert delay["value"] == DELAY_SECONDS
    # Nothing to look up is left out, not told as None.
    assert "value_meaning" not in delay
    assert delay["unit"] == "seconds"
    assert "states" not in delay

    # The meaning is still there, the hundred choices are not.
    assert colour["value_meaning"] == "Colour 7"
    assert "states" not in colour
    assert colour["state_count"] == COLOURS


async def test_search_by_number_or_text(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A number finds that parameter, text finds it in a label or description."""
    set_node(network, KITCHEN, values=[_LED, _DELAY, _COLOUR])
    device = device_id(hass, KITCHEN)

    by_number = await call(_NAME, hass_admin_user, device_id=device, search="2")
    by_label = await call(_NAME, hass_admin_user, device_id=device, search="night")
    by_description = await call(
        _NAME, hass_admin_user, device_id=device, search="lights up"
    )
    nothing = await call(_NAME, hass_admin_user, device_id=device, search="volume")

    assert [row["property"] for row in by_number.data["parameters"]] == [2]
    assert [row["property"] for row in by_label.data["parameters"]] == [3]
    assert [row["property"] for row in by_description.data["parameters"]] == [1]
    assert nothing.data["total"] == 0
    assert "without search" in nothing.data["next"]


async def test_a_number_is_a_parameter_number(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """Searching "1" is parameter 1, not every label with a 1 in it."""
    input_one = _parameter(5, "Input 1 switch type", 0, min=0, max=1, default=0)
    set_node(network, KITCHEN, values=[_LED, _DELAY, input_one])

    result = await call(
        _NAME, hass_admin_user, device_id=device_id(hass, KITCHEN), search="1"
    )

    assert [row["property"] for row in result.data["parameters"]] == [1]


async def test_an_offset_past_the_end_says_so(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """An empty page past the end is not a device without parameters."""
    set_node(network, KITCHEN, values=[_LED, _DELAY, _COLOUR])

    result = await call(
        _NAME, hass_admin_user, device_id=device_id(hass, KITCHEN), offset=10
    )

    assert result.data["parameters"] == []
    assert "offset 10 is past the end: there are 3 parameters" in result.data["next"]


async def test_no_parameters_nothing_to_change(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device without parameters is not pointed at changing one."""
    set_node(network, KITCHEN)

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.data["total"] == 0
    assert "set_config_parameter" not in result.data["next"]
    assert "knows no configuration parameters" in result.data["next"]


async def test_page_by_page(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """The next page is named, until there is none."""
    set_node(network, KITCHEN, values=[_LED, _DELAY, _COLOUR])
    device = device_id(hass, KITCHEN)

    first = await call(_NAME, hass_admin_user, device_id=device, limit=2)
    rest = await call(_NAME, hass_admin_user, device_id=device, limit=2, offset=2)

    assert [row["property"] for row in first.data["parameters"]] == [1, 2]
    assert "an offset of 2 for the rest of the 3 parameters" in first.data["next"]
    assert [row["property"] for row in rest.data["parameters"]] == [3]
    assert "offset" not in rest.data["next"]


async def test_an_unfinished_interview_is_not_trusted(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """The values are shown, with a warning not to trust them."""
    set_node(network, KITCHEN, ready=False, values=[_LED])

    result = await call(_NAME, hass_admin_user, device_id=device_id(hass, KITCHEN))

    assert result.data["total"] == 1
    assert "not complete" in result.data["warning"]


async def test_a_node_the_network_lost_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
) -> None:
    """A device left behind by a node that is gone has nothing to read."""
    device = device_id(hass, KITCHEN)
    network.runtime_data.client.driver.controller.nodes.pop(KITCHEN)

    result = await call(_NAME, hass_admin_user, device_id=device)

    assert result.error
    assert "does not know the node" in result.data["error"]
