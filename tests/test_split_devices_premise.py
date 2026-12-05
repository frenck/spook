"""What Home Assistant does with the ID of a device it split.

The split device repairs say two things: an event trigger on the old ID
never fires, and everything else naming it still works for now. Both are
about Home Assistant, not about Spook, so these pin them against Home
Assistant itself. Should either change, the wording of a repair is wrong.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from pytest_homeassistant.common import async_capture_events, async_mock_service

from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from homeassistant.setup import async_setup_component

from tests.device_registry_helpers import OLD_DEVICE_ID as OLD_ID, split_device

if TYPE_CHECKING:
    import pytest

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, entity_registry as er


async def test_an_event_trigger_on_the_old_id_never_fires(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test an event from the split device does not run the automation.

    The integration fires its event with the ID of the device it has now.
    An automation filtering on the old ID never hears it, while one on the
    new ID does. Home Assistant only says so in its log.
    """
    split = split_device(hass, device_registry)
    ran = async_capture_events(hass, "spook_ran")

    with caplog.at_level(logging.WARNING):
        assert await async_setup_component(
            hass,
            "automation",
            {
                "automation": [
                    {
                        "id": "old",
                        "triggers": [
                            {
                                "trigger": "event",
                                "event_type": "hue_event",
                                "event_data": {"device_id": OLD_ID},
                            }
                        ],
                        "actions": [
                            {"event": "spook_ran", "event_data": {"by": "old"}}
                        ],
                    },
                    {
                        "id": "new",
                        "triggers": [
                            {
                                "trigger": "event",
                                "event_type": "hue_event",
                                "event_data": {"device_id": split.id},
                            }
                        ],
                        "actions": [
                            {"event": "spook_ran", "event_data": {"by": "new"}}
                        ],
                    },
                ]
            },
        )
        await hass.async_block_till_done()

    assert "the trigger can no longer fire" in caplog.text

    hass.bus.async_fire("hue_event", {"device_id": split.id})
    await hass.async_block_till_done()

    assert [event.data["by"] for event in ran] == ["new"]


async def test_an_action_on_the_old_id_still_reaches_the_split_device(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a target naming the old ID still reaches the entities of the new device.

    Home Assistant passes the old ID on to the devices it was split into,
    until 2027.8. That is why the other repair says "will stop working".
    """
    split = split_device(hass, device_registry)
    lamp = entity_registry.async_get_or_create(
        "light", "hue", "kitchen-lamp", device_id=split.id
    )
    hass.states.async_set(lamp.entity_id, "off")

    selected = async_extract_referenced_entity_ids(
        hass, TargetSelection({"device_id": OLD_ID})
    )
    assert selected.indirectly_referenced == {lamp.entity_id}
    assert not selected.missing_devices

    # And through a real call of an action, the way an automation makes it.
    assert await async_setup_component(hass, "homeassistant", {})
    turned_on = async_mock_service(hass, "light", "turn_on")
    await hass.services.async_call(
        "homeassistant", "turn_on", target={"device_id": OLD_ID}, blocking=True
    )

    assert [call.data["entity_id"] for call in turned_on] == [[lamp.entity_id]]
