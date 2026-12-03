"""Tests for the spook__update_helper tool on a helper with an options flow."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__update_helper"


async def test_a_threshold_with_one_limit_keeps_the_other_empty(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """The empty limit is not sent back as a limit of nothing.

    The options form shows it empty, and refuses nothing as a number. Sent
    back as it was stored, the change failed with "expected float".
    """
    hass.states.async_set("sensor.bathroom_humidity", "50")
    entry = MockConfigEntry(
        domain="threshold",
        title="Damp",
        minor_version=2,
        options={
            "name": "Damp",
            "entity_id": "sensor.bathroom_humidity",
            "hysteresis": 0.0,
            "lower": None,
            "upper": 60.0,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    result = await call(
        _NAME,
        hass_admin_user,
        entity_id="binary_sensor.damp",
        options={"hysteresis": 1},
    )
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "updated"
    assert result.data["changed"] == ["hysteresis"]
    assert dict(entry.options) == {
        "name": "Damp",
        "entity_id": "sensor.bathroom_humidity",
        "hysteresis": 1.0,
        "lower": None,
        "upper": 60.0,
    }
    assert not hass.config_entries.options.async_progress()
