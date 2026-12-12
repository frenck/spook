"""Tests for what the code editor says of entities that are always a number."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from custom_components.spook.writing.template_checking import (
    Context,
    async_check_text,
)
from tests.entity_objects import NumericSensor, give_entity_objects

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


@pytest.mark.usefixtures("recorder_mock")
async def test_text_a_numeric_sensor_is_held_to_is_marked(hass: HomeAssistant) -> None:
    """Test the text is marked, with a message of its own."""
    give_entity_objects(hass, "sensor.fans", kind=NumericSensor)
    hass.states.async_set("sensor.fans", "5")
    await async_wait_recording_done(hass)
    text = """{{ to_pause | count > 0 }}
{% if states("sensor.fans") == "Henk" %}

{% endif %}"""

    (found,) = await async_check_text(hass, text, "jinja2", Context())

    assert text[found.start : found.end] == "Henk"
    assert found.kind == "unknown_state"
    assert found.key == "unknown_state_always_a_number"
    assert found.placeholders == {"entity_id": "sensor.fans", "state": "Henk"}


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize("written", ['== "5"', '!= "Henk"', 'in ["Henk", "unknown"]'])
async def test_what_can_hold_is_not_marked(hass: HomeAssistant, written: str) -> None:
    """Test a number, a guard and a list that can match are left alone."""
    give_entity_objects(hass, "sensor.fans", kind=NumericSensor)
    hass.states.async_set("sensor.fans", "5")
    await async_wait_recording_done(hass)

    text = f'{{{{ states("sensor.fans") {written} }}}}'

    assert not await async_check_text(hass, text, "jinja2", Context())
