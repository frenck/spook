"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

import voluptuous as vol

from homeassistant.const import ATTR_DEVICE_CLASS, CONF_NAME
from homeassistant.core import callback
from homeassistant.helpers import selector
from homeassistant.helpers.schema_config_entry_flow import (
    SchemaCommonFlowHandler,
    SchemaConfigFlowHandler,
    SchemaFlowError,
    SchemaFlowFormStep,
)
from homeassistant.helpers.target import TargetSelection

from .const import (
    CONF_DEVICE_CLASSES,
    CONF_DOMAINS,
    CONF_NUMBER,
    CONF_RULE,
    CONF_STATES,
    CONF_TARGET,
    DOMAIN,
    RULE_ABOVE,
    RULE_BELOW,
    RULE_STATE,
    RULES,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

_STATES_SELECTOR = selector.TextSelector(selector.TextSelectorConfig(multiple=True))

# Any number, typed in: a slider has no business choosing a threshold.
_NUMBER_SELECTOR = selector.NumberSelector(
    selector.NumberSelectorConfig(mode=selector.NumberSelectorMode.BOX, step="any")
)

_RULE_SELECTOR = selector.SelectSelector(
    selector.SelectSelectorConfig(
        options=RULES,
        mode=selector.SelectSelectorMode.LIST,
        translation_key=CONF_RULE,
    )
)


def _pick_from(options: list[str]) -> selector.SelectSelector:
    """Return a list to pick several from, that takes what is not on it too."""
    return selector.SelectSelector(
        selector.SelectSelectorConfig(
            options=options,
            multiple=True,
            custom_value=True,
            sort=True,
            mode=selector.SelectSelectorMode.DROPDOWN,
        )
    )


async def _count_schema(handler: SchemaCommonFlowHandler) -> dict[vol.Marker, Any]:
    """Return the fields of what to count and when, for both flows.

    The domains and device classes on offer are the ones this home has, read
    once when the form opens. Anything else can still be typed in, for an
    entity that is not there yet.
    """
    hass = handler.parent_handler.hass
    states = hass.states.async_all()
    domains = sorted({state.domain for state in states})
    device_classes = sorted(
        {
            device_class
            for state in states
            if isinstance(device_class := state.attributes.get(ATTR_DEVICE_CLASS), str)
        }
    )

    return {
        vol.Optional(CONF_TARGET): selector.TargetSelector(),
        vol.Optional(CONF_DOMAINS): _pick_from(domains),
        vol.Optional(CONF_DEVICE_CLASSES): _pick_from(device_classes),
        vol.Required(CONF_RULE, default=RULE_STATE): _RULE_SELECTOR,
        vol.Optional(CONF_STATES): _STATES_SELECTOR,
        vol.Optional(CONF_NUMBER): _NUMBER_SELECTOR,
    }


async def config_schema(handler: SchemaCommonFlowHandler) -> vol.Schema:
    """Generate config schema."""
    return vol.Schema(
        {
            vol.Required(CONF_NAME): selector.TextSelector(),
            **await _count_schema(handler),
        }
    )


async def options_schema(handler: SchemaCommonFlowHandler) -> vol.Schema:
    """Generate options schema."""
    return vol.Schema(await _count_schema(handler))


async def validate_input(
    handler: SchemaCommonFlowHandler,  # noqa: ARG001  # pylint: disable=unused-argument
    user_input: dict[str, Any],
) -> dict[str, Any]:
    """Make sure there is something to count, and a rule that can match."""
    target = TargetSelection(user_input.get(CONF_TARGET) or {})
    if not target.has_any_target and not user_input.get(CONF_DOMAINS):
        error = "nothing_to_count"
        raise SchemaFlowError(error)

    rule = user_input[CONF_RULE]
    if rule == RULE_STATE and not user_input.get(CONF_STATES):
        error = "states_needed"
        raise SchemaFlowError(error)
    if rule in (RULE_ABOVE, RULE_BELOW) and user_input.get(CONF_NUMBER) is None:
        error = "number_needed"
        raise SchemaFlowError(error)

    return user_input


CONFIG_FLOW = {
    "user": SchemaFlowFormStep(config_schema, validate_user_input=validate_input)
}
OPTIONS_FLOW = {
    "init": SchemaFlowFormStep(options_schema, validate_user_input=validate_input)
}


class SpookCountConfigFlowHandler(SchemaConfigFlowHandler, domain=DOMAIN):
    """Handle config flow for the Spook count helper."""

    VERSION = 1
    MINOR_VERSION = 1

    config_flow = CONFIG_FLOW
    options_flow = OPTIONS_FLOW

    @callback
    def async_config_entry_title(self, options: Mapping[str, Any]) -> str:
        """Return config entry title."""
        return cast(str, options.get(CONF_NAME, ""))
