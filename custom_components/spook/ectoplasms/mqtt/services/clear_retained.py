"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN
from ....services import AbstractSpookAdminService
from ..retained import (
    DEFAULT_WAIT,
    MAX_WAIT,
    MQTT_DOMAIN,
    async_clear_retained,
    valid_topic_filter,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse

# The topics an error names at most, of the ones left: there can be
# thousands.
_NAMED = 10


class SpookService(AbstractSpookAdminService):
    """MQTT service to clear the retained messages under a topic filter.

    What `mosquitto_sub --retained-only | mosquitto_pub -n -r` does on the
    command line, from an automation or script, through Home Assistant's
    own connection to the broker. An admin action: clearing a discovery
    topic removes what it set up from Home Assistant.
    """

    domain = MQTT_DOMAIN
    service = "clear_retained"
    schema = {
        vol.Required("topic"): vol.All(
            cv.ensure_list, vol.Length(min=1), [valid_topic_filter]
        ),
        vol.Optional("wait", default=DEFAULT_WAIT): vol.All(
            cv.positive_time_period,
            vol.Range(min=timedelta(0), min_included=False, max=MAX_WAIT),
        ),
        vol.Optional("dry_run", default=False): cv.boolean,
    }
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        Fails when a topic still holds its retained message after clearing:
        the action did not do what it says.
        """
        retained = await async_clear_retained(
            self.hass,
            call.data["topic"],
            wait=call.data["wait"],
            dry_run=call.data["dry_run"],
        )

        if retained.not_cleared:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="mqtt_clear_retained_not_cleared",
                translation_placeholders={
                    "count": str(len(retained.not_cleared)),
                    "total": str(len(retained.topics)),
                    "topics": ", ".join(retained.not_cleared[:_NAMED]),
                },
            )

        if not call.return_response:
            return None

        return {
            "topics": retained.topics,
            "cleared": retained.cleared,
            "skipped": retained.skipped,
        }
