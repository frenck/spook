"""Tests for the spook__device_automations tool.

A remote of a made-up integration: two buttons that only fire events, and
a switch for the lamp it controls. The buttons are what only a device
trigger can do. The switch is Home Assistant's own toggle entity
automations, asked through the switch domain the way the editor does.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_integration,
    mock_platform,
)
import probatio

from homeassistant.helpers import device_registry as dr, entity_registry as er

import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__device_automations"
_REMOTE = "remote_hub"
_SWITCH = "switch.lamp"

# The extra field of a button, the way the editor gets it.
_PRESSES = [{"name": "presses", "required": False, "optional": True, "type": "integer"}]


class _Remote:
    """What the remote's integration answers, and where it breaks."""

    def __init__(self) -> None:
        """Answer everything, until a test says otherwise."""
        self.capabilities_fail = False
        self.actions_fail = False
        #: The registry ID of the lamp's switch, once it is there.
        self.lamp_id: str | None = None

    async def async_get_triggers(
        self, _hass: HomeAssistant, device_id: str
    ) -> list[dict[str, Any]]:
        """Return the lamp running hot, then the two buttons.

        The lamp comes first, the way an integration can list them: the
        buttons are still to come first in the answer.
        """
        overheated = {
            "platform": "device",
            "domain": _REMOTE,
            "device_id": device_id,
            "entity_id": self.lamp_id,
            "type": "overheated",
        }
        return [overheated] + [
            {
                "platform": "device",
                "domain": _REMOTE,
                "device_id": device_id,
                "type": "remote_button_short_press",
                "subtype": subtype,
            }
            for subtype in ("button_1", "button_2")
        ]

    async def async_get_trigger_capabilities(
        self, _hass: HomeAssistant, config: dict[str, Any]
    ) -> dict[str, Any]:
        """Return how often a press counts, or break on the second button."""
        if self.capabilities_fail and config.get("subtype") == "button_2":
            msg = "the remote is asleep"
            raise RuntimeError(msg)
        return {
            "extra_fields": probatio.Schema(
                {probatio.Optional("presses"): probatio.All(int)}
            )
        }

    async def async_get_actions(
        self, _hass: HomeAssistant, device_id: str
    ) -> list[dict[str, Any]]:
        """Return the remote's beep, or break."""
        if self.actions_fail:
            msg = "no actions today"
            raise RuntimeError(msg)
        return [{"domain": _REMOTE, "device_id": device_id, "type": "beep"}]


@pytest.fixture
def remote() -> _Remote:
    """Return what the remote's integration answers."""
    return _Remote()


@pytest.fixture
async def device(hass: HomeAssistant, remote: _Remote) -> dr.DeviceEntry:
    """Set up the remote, with its buttons and the switch of the lamp."""
    mock_integration(hass, MockModule(_REMOTE))
    mock_platform(
        hass,
        f"{_REMOTE}.device_trigger",
        SimpleNamespace(
            async_get_triggers=remote.async_get_triggers,
            async_get_trigger_capabilities=remote.async_get_trigger_capabilities,
        ),
    )
    mock_platform(
        hass,
        f"{_REMOTE}.device_action",
        SimpleNamespace(async_get_actions=remote.async_get_actions),
    )

    entry = MockConfigEntry(domain=_REMOTE, title="Remote")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(_REMOTE, "remote")},
        name="Living room remote",
    )
    lamp = er.async_get(hass).async_get_or_create(
        "switch",
        _REMOTE,
        "lamp",
        suggested_object_id="lamp",
        config_entry=entry,
        device_id=device.id,
    )
    remote.lamp_id = lamp.id
    hass.states.async_set(_SWITCH, "off")
    return device


def _configs(section: dict[str, Any]) -> list[dict[str, Any]]:
    """Return the configs of a section, in its order."""
    return [item["config"] for item in section["items"]]


async def test_buttons_come_first_ready_to_paste(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    device: dr.DeviceEntry,
) -> None:
    """Test the buttons come first, as an automation takes them."""
    result = await call(_NAME, hass_admin_user, device=device.id)

    assert not result.error
    assert result.data["device"] == {
        "device_id": device.id,
        "name": "Living room remote",
    }

    triggers = result.data["triggers"]
    first, second = triggers["items"][:2]
    assert first == {
        "config": {
            "trigger": "device",
            "domain": _REMOTE,
            "device_id": device.id,
            "type": "remote_button_short_press",
            "subtype": "button_1",
        },
        "fields": _PRESSES,
    }
    assert second["config"]["subtype"] == "button_2"

    # The switch follows, by the registry ID the editor saves, and named.
    lamp = er.async_get(hass).async_get(_SWITCH)
    assert lamp is not None
    # The lamp running hot is about an entity too, so it waits its turn.
    switch_items = triggers["items"][2:]
    assert "overheated" in {item["config"]["type"] for item in switch_items}
    for item in switch_items:
        assert item["entity"] == _SWITCH
        assert item["config"]["entity_id"] == lamp.id
        assert item["config"]["trigger"] == "device"
        assert "platform" not in item["config"]
        assert "metadata" not in item["config"]
    turned_on = next(
        item for item in switch_items if item["config"]["type"] == "turned_on"
    )
    assert [field["name"] for field in turned_on["fields"]] == ["for"]
    assert triggers["total"] == len(triggers["items"])

    # Conditions are the switch's only, and keep their condition key.
    conditions = _configs(result.data["conditions"])
    assert {config["type"] for config in conditions} == {"is_on", "is_off"}
    assert all(config["condition"] == "device" for config in conditions)

    actions = _configs(result.data["actions"])
    assert actions[0] == {"domain": _REMOTE, "device_id": device.id, "type": "beep"}
    assert {config["type"] for config in actions[1:]} == {
        "turn_on",
        "turn_off",
        "toggle",
    }

    # There is an entity, so the agent is told a state trigger reads better.
    assert "state" in result.data["hint"]


async def test_one_failing_capability_stays_on_its_item(
    call: CallTool,
    hass_admin_user: MockUser,
    remote: _Remote,
    device: dr.DeviceEntry,
) -> None:
    """Test a capability that fails is noted on its item, the rest answers."""
    remote.capabilities_fail = True

    result = await call(_NAME, hass_admin_user, device=device.id, kinds=["trigger"])

    assert not result.error
    first, second = result.data["triggers"]["items"][:2]
    assert first["fields"] == _PRESSES
    assert "fields" not in second
    assert second["fields_error"] == (
        f"{_REMOTE} could not tell the extra fields: the remote is asleep"
    )


async def test_one_failing_kind_leaves_the_others(
    call: CallTool,
    hass_admin_user: MockUser,
    remote: _Remote,
    device: dr.DeviceEntry,
) -> None:
    """Test a kind that fails to list says so, and the others still answer."""
    remote.actions_fail = True

    result = await call(_NAME, hass_admin_user, device=device.id)

    assert not result.error
    assert result.data["actions"] == {
        "error": "Home Assistant could not list the device actions: no actions today"
    }
    assert result.data["triggers"]["items"]
    assert result.data["conditions"]["items"]


@pytest.mark.usefixtures("device")
async def test_kinds_entity_and_limit_narrow_it_down(
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test only the kinds, the entity and the number asked for come back."""
    result = await call(
        _NAME,
        hass_admin_user,
        device="Living room remote",
        kinds=["trigger"],
        entity=_SWITCH,
        limit=1,
    )

    assert not result.error
    assert set(result.data) == {"device", "triggers", "hint", "credit"}
    triggers = result.data["triggers"]
    assert len(triggers["items"]) == 1
    assert triggers["items"][0]["entity"] == _SWITCH
    assert triggers["total"] > 1
    assert triggers["next"].startswith(f"{triggers['total'] - 1} more triggers.")


async def test_no_hint_without_an_entity(
    call: CallTool,
    hass_admin_user: MockUser,
    device: dr.DeviceEntry,
) -> None:
    """Test only buttons get no advice about state triggers."""
    result = await call(
        _NAME, hass_admin_user, device=device.id, kinds=["trigger"], limit=2
    )

    assert not result.error
    assert "hint" not in result.data


async def test_an_entity_of_another_device_is_refused(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    device: dr.DeviceEntry,
) -> None:
    """Test an entity that is not on the device is refused, not ignored."""
    er.async_get(hass).async_get_or_create(
        "switch", "other", "elsewhere", suggested_object_id="elsewhere"
    )

    result = await call(
        _NAME, hass_admin_user, device=device.id, entity="switch.elsewhere"
    )

    assert result.error
    assert "not an entity of this device" in result.data["error"]


async def test_an_unknown_device_is_refused(
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test a device nobody has is refused, pointing at the search."""
    result = await call(_NAME, hass_admin_user, device="The attic fan")

    assert result.error
    assert "spook__search" in result.data["error"]


async def test_a_bad_kind_does_not_pass(
    call: CallTool,
    hass_admin_user: MockUser,
    device: dr.DeviceEntry,
) -> None:
    """Test a kind that is not one of the three is refused by the schema."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, device=device.id, kinds=["scene"])
