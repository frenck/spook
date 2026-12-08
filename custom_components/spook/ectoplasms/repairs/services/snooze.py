"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.repairs import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.timed_states import a_stretch_of_time
from ....issues.ignoring import (
    DATA_REPAIR_SNOOZES,
    IgnoreError,
    async_issue_to_ignore,
    snooze_end,
)
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_DURATION = "duration"
CONF_UNTIL = "until"


class SpookService(AbstractSpookAdminService):
    """Repairs service that ignores an issue for a while, not for good.

    Ignoring is the only way to quiet an issue somebody cannot act on yet,
    like one about an integration whose fix is due in the next release, and
    an issue ignored stays ignored: past the release, past the fix that did
    not come, until somebody happens to look. This one comes back by itself.
    """

    domain = DOMAIN
    service = "snooze"
    schema = {
        # Issue IDs are only unique within the integration that raised them,
        # which is why Home Assistant asks for both.
        vol.Required("domain"): cv.string,
        vol.Required("issue_id"): cv.string,
        vol.Exclusive(CONF_DURATION, "end"): a_stretch_of_time,
        vol.Exclusive(CONF_UNTIL, "end"): cv.datetime,
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        domain: str = call.data["domain"]
        issue_id: str = call.data["issue_id"]

        placeholders = {"domain": domain, "issue_id": issue_id}

        try:
            async_issue_to_ignore(self.hass, domain, issue_id)
        except IgnoreError as err:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                # Written out, so a test sees every one of them has text.
                translation_key=(
                    "repairs_snooze_unknown_issue"
                    if err.code == "unknown_issue"
                    else "repairs_snooze_is_fixable"
                    if err.code == "is_fixable"
                    else "repairs_snooze_own_dialog"
                ),
                translation_placeholders=placeholders,
            ) from err

        try:
            until = snooze_end(
                duration=call.data.get(CONF_DURATION),
                until=call.data.get(CONF_UNTIL),
            )
        except IgnoreError as err:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key=(
                    "repairs_snooze_in_the_past"
                    if err.code == "in_the_past"
                    else "repairs_snooze_nonexistent_time"
                    if err.code == "nonexistent_time"
                    else "repairs_snooze_no_end"
                ),
                translation_placeholders=placeholders,
            ) from err

        # Set up with Spook, before its actions are.
        self.hass.data[DATA_REPAIR_SNOOZES].async_snooze(domain, issue_id, until)
