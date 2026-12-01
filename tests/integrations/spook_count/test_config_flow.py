"""Tests for the Spook count config and options flow."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import config_entries
from homeassistant.const import ATTR_ENTITY_ID, CONF_NAME, STATE_OFF, STATE_ON
from homeassistant.data_entry_flow import FlowResultType

from custom_components.spook.integrations.spook_count.const import (
    CONF_DOMAINS,
    CONF_NUMBER,
    CONF_RULE,
    CONF_STATES,
    CONF_TARGET,
    DOMAIN,
    RULE_ABOVE,
    RULE_BELOW,
    RULE_STATE,
    RULE_UNAVAILABLE,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_the_config_flow_creates_the_helper(hass: HomeAssistant) -> None:
    """Test the flow creates an entry, and both entities come up counting."""
    hass.states.async_set("light.desk", STATE_ON)
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            CONF_NAME: "Lights on",
            CONF_DOMAINS: ["light"],
            CONF_RULE: RULE_STATE,
            CONF_STATES: [STATE_ON],
        },
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "Lights on"
    assert result["options"] == {
        CONF_NAME: "Lights on",
        CONF_DOMAINS: ["light"],
        CONF_RULE: RULE_STATE,
        CONF_STATES: [STATE_ON],
    }
    assert hass.states.get("sensor.lights_on").state == "1"
    assert hass.states.get("binary_sensor.lights_on").state == STATE_ON


async def test_the_form_offers_the_domains_and_device_classes_there_are(
    hass: HomeAssistant,
) -> None:
    """Test the pick lists hold what this home has."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("binary_sensor.bedroom", STATE_ON, {"device_class": "window"})
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )

    schema = result["data_schema"].schema
    selectors = {str(key): value for key, value in schema.items()}
    assert selectors[CONF_DOMAINS].config["options"] == ["binary_sensor", "light"]
    assert selectors["device_classes"].config["options"] == ["window"]


@pytest.mark.parametrize(
    ("user_input", "error"),
    [
        ({CONF_RULE: RULE_UNAVAILABLE}, "nothing_to_count"),
        ({CONF_TARGET: {}, CONF_RULE: RULE_UNAVAILABLE}, "nothing_to_count"),
        ({CONF_DOMAINS: ["light"], CONF_RULE: RULE_STATE}, "states_needed"),
        ({CONF_DOMAINS: ["sensor"], CONF_RULE: RULE_ABOVE}, "number_needed"),
        ({CONF_DOMAINS: ["sensor"], CONF_RULE: RULE_BELOW}, "number_needed"),
    ],
)
async def test_the_config_flow_asks_for_what_is_missing(
    hass: HomeAssistant, user_input: dict[str, Any], error: str
) -> None:
    """Test a selection without anything in it, or a rule without its value."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {CONF_NAME: "Counted", **user_input}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": error}


async def test_the_options_flow_changes_what_is_counted(hass: HomeAssistant) -> None:
    """Test the options change the selection and rule, and the count follows."""
    hass.states.async_set("light.desk", STATE_ON)
    hass.states.async_set("light.ceiling", STATE_OFF)
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Lights",
        options={
            CONF_NAME: "Lights",
            CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk", "light.ceiling"]},
            CONF_RULE: RULE_STATE,
            CONF_STATES: [STATE_ON],
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.lights").state == "1"

    result = await hass.config_entries.options.async_init(entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "init"

    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_TARGET: {ATTR_ENTITY_ID: ["light.desk", "light.ceiling"]},
            CONF_RULE: RULE_STATE,
            CONF_STATES: [STATE_OFF],
        },
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options[CONF_STATES] == [STATE_OFF]
    assert hass.states.get("sensor.lights").attributes["entities"] == ["light.ceiling"]


async def test_the_options_flow_drops_a_cleared_field(hass: HomeAssistant) -> None:
    """Test switching to unavailable lets go of the states."""
    hass.states.async_set("light.desk", STATE_ON)
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Lights",
        options={
            CONF_NAME: "Lights",
            CONF_DOMAINS: ["light"],
            CONF_RULE: RULE_STATE,
            CONF_STATES: [STATE_ON],
            CONF_NUMBER: 3,
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {CONF_DOMAINS: ["light"], CONF_RULE: RULE_UNAVAILABLE}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options == {
        CONF_NAME: "Lights",
        CONF_DOMAINS: ["light"],
        CONF_RULE: RULE_UNAVAILABLE,
    }
    assert hass.states.get("sensor.lights").state == "0"
