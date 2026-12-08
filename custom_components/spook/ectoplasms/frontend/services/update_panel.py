"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.frontend import DOMAIN
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....frontend.sidebar_items import (
    FIELDS,
    SidebarItemError,
    async_check_sidebar_item_changes,
    async_set_sidebar_item_changes,
)
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall

CONF_URL_PATH = "url_path"


class SpookService(AbstractSpookAdminService):
    """Frontend service that changes a panel in the sidebar, for everybody.

    What editing a dashboard or a panel under Settings > Dashboards does, by
    hand, once. This is the same from an automation: a Halloween dashboard that shows from mid October
    and goes again in November, every year, without anybody remembering to.
    """

    domain = DOMAIN
    service = "update_panel"
    schema = {
        # Named, it has to name something: an empty list from a template
        # that found nothing is a mistake, not a change to no panels.
        vol.Required(CONF_URL_PATH): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        # Empty or null takes Spook's or anybody's change away again, and
        # the panel is what it came with. Icons are checked with the rest,
        # so one the panel has already, from before Home Assistant was this
        # strict about them, can still be given back.
        vol.Optional("title"): vol.Any(None, cv.string),
        vol.Optional("icon"): vol.Any(None, cv.string),
        vol.Optional("show_in_sidebar"): vol.Any(None, cv.boolean),
        vol.Optional("require_admin"): vol.Any(None, cv.boolean),
    }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        changes: dict[str, Any] = {
            field: call.data[field] for field in FIELDS if field in call.data
        }
        if not changes:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="frontend_update_panel_nothing_to_change",
            )

        # Every panel is checked before the first one changes. Half a list
        # done is worse than none: the sidebar ends up in a state nobody
        # asked for, and calling again to finish it does not undo the half.
        checked: dict[str, dict[str, Any]] = {}
        for url_path in call.data[CONF_URL_PATH]:
            try:
                checked[url_path] = async_check_sidebar_item_changes(
                    self.hass, url_path, changes
                )
            except SidebarItemError as err:
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    # Written out, so a test sees every one of them has text.
                    translation_key=(
                        "frontend_update_panel_not_found"
                        if err.code == "not_found"
                        else "frontend_update_panel_fixed"
                        if err.code == "fixed"
                        else "frontend_update_panel_shortcut"
                        if err.code == "shortcut"
                        else "frontend_update_panel_fixed_name"
                        if err.code == "fixed_name"
                        else "frontend_update_panel_invalid_icon"
                    ),
                    translation_placeholders={"url_path": url_path},
                ) from err

        for url_path, tidied in checked.items():
            async_set_sidebar_item_changes(self.hass, url_path, tidied)
