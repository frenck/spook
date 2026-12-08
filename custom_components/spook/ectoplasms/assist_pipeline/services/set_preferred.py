"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....assist.tools import find_pipeline, set_preferred_pipeline
from ....const import DOMAIN
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookAdminService):
    """Assist pipeline service to pick the preferred pipeline.

    Only Settings > Voice assistants can pick it, an automation cannot: not
    to go local when the internet is down, nor to switch languages for a
    guest. Admin only, like the command behind that page.
    """

    # Not imported from Assist: its modules need libraries that are only
    # there once Assist is, and Spook loads its actions on every Home Assistant.
    domain = "assist_pipeline"
    service = "set_preferred"
    # Optional, so a missing one gets an error people can act on. The
    # pipeline picker of the editor opens on "Preferred pipeline", which
    # stores nothing at all.
    schema = {vol.Optional("pipeline"): cv.string}
    supports_response = SupportsResponse.OPTIONAL

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call.

        The pipeline selector hands over the ID; in YAML, the name shown on
        the voice assistants page is easier to find, so both are taken.
        """
        if not (wanted := call.data.get("pipeline", "").strip()):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="assist_pipeline_preferred_not_picked",
            )

        if (pipeline := find_pipeline(self.hass, wanted)) is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="assist_pipeline_not_found",
                translation_placeholders={"pipeline": wanted},
            )

        return set_preferred_pipeline(self.hass, pipeline)
