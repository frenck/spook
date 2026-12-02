"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

import voluptuous as vol

from homeassistant.const import CONF_NAME, Platform
from homeassistant.core import callback
from homeassistant.helpers import selector
from homeassistant.helpers.schema_config_entry_flow import (
    SchemaCommonFlowHandler,
    SchemaConfigFlowHandler,
    SchemaFlowError,
    SchemaFlowFormStep,
    SchemaOptionsFlowHandler,
    entity_selector_without_own_entities,
)
from homeassistant.util import dt as dt_util

from .const import (
    CONF_INTERVAL,
    CONF_LAST_DONE,
    CONF_REPEAT,
    CONF_SOURCE,
    DOMAIN,
    REPEAT_AFTER_DONE,
    REPEAT_EVERY,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

# The max keeps a due day on the calendar Python knows, which ends in the
# year 9999. 100000 is still some 270 years.
_INTERVAL_SELECTOR = selector.NumberSelector(
    selector.NumberSelectorConfig(
        min=1, max=100000, step=1, mode=selector.NumberSelectorMode.BOX
    )
)
_REPEAT_SELECTOR = selector.SelectSelector(
    selector.SelectSelectorConfig(
        options=[REPEAT_AFTER_DONE, REPEAT_EVERY],
        mode=selector.SelectSelectorMode.LIST,
        translation_key=CONF_REPEAT,
    )
)


def _task_schema(source: selector.EntitySelector) -> dict[vol.Marker, Any]:
    """Return the fields of the task, shared by both flows."""
    return {
        vol.Required(CONF_INTERVAL): _INTERVAL_SELECTOR,
        vol.Required(CONF_REPEAT, default=REPEAT_AFTER_DONE): _REPEAT_SELECTOR,
        vol.Optional(CONF_SOURCE): source,
        vol.Optional(CONF_LAST_DONE): selector.DateSelector(),
    }


async def options_schema(handler: SchemaCommonFlowHandler) -> vol.Schema:
    """Return the options: everything, without the task's own sensor as source."""
    return vol.Schema(
        _task_schema(
            entity_selector_without_own_entities(
                cast(SchemaOptionsFlowHandler, handler.parent_handler),
                selector.EntitySelectorConfig(domain=Platform.SENSOR),
            )
        )
    )


async def validate_task(
    _handler: SchemaCommonFlowHandler, user_input: dict[str, Any]
) -> dict[str, Any]:
    """Refuse a day it was done on that has yet to come."""
    if (done_on := user_input.get(CONF_LAST_DONE)) and (
        (day := dt_util.parse_date(done_on)) is None or day > dt_util.now().date()
    ):
        error = "last_done_in_the_future"
        raise SchemaFlowError(error)
    return user_input


CONFIG_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_NAME): selector.TextSelector(),
        **_task_schema(
            selector.EntitySelector(
                selector.EntitySelectorConfig(domain=Platform.SENSOR)
            )
        ),
    },
)

CONFIG_FLOW = {
    "user": SchemaFlowFormStep(CONFIG_SCHEMA, validate_user_input=validate_task),
}
OPTIONS_FLOW = {
    "init": SchemaFlowFormStep(options_schema, validate_user_input=validate_task),
}


class SpookRecurringTaskConfigFlowHandler(SchemaConfigFlowHandler, domain=DOMAIN):
    """Handle config flow for the Spook recurring task helper."""

    VERSION = 1
    MINOR_VERSION = 1

    config_flow = CONFIG_FLOW
    options_flow = OPTIONS_FLOW

    @callback
    def async_config_entry_title(self, options: Mapping[str, Any]) -> str:
        """Return config entry title."""
        return cast(str, options.get(CONF_NAME, ""))
