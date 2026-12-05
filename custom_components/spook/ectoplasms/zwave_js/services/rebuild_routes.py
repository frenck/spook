"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, cast

import voluptuous as vol

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_CONFIG_ENTRY_ID
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN, LOGGER
from ....services import AbstractSpookAdminService
from ..nodes import (
    CONNECTION_DROPPED,
    NOT_CONNECTED_REASONS,
    ZWAVE_JS_DOMAIN,
    async_connected_client,
    async_connection,
    caller_cancelled,
)

NOT_LOADED: Final = "The Z-Wave JS network is no longer loaded"

if TYPE_CHECKING:
    from zwave_js_server.model.driver import Driver

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import ServiceCall


class SpookService(AbstractSpookAdminService):
    """Z-Wave JS service to rebuild the routes of the whole network.

    What Rebuild on the Z-Wave settings page does, from an automation. It
    starts the rebuild and returns: Z-Wave JS works through the network on
    its own, which takes from minutes to hours.

    An admin action: Home Assistant keeps the command behind it to admins.
    """

    domain = ZWAVE_JS_DOMAIN
    service = "rebuild_routes"
    schema = {vol.Optional(ATTR_CONFIG_ENTRY_ID): cv.string}

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call.

        Every network gets its turn, also after one before it failed to
        start. The failures are raised at the end.
        """
        # pylint: disable-next=import-outside-toplevel
        from zwave_js_server.exceptions import BaseZwaveJSServerError  # noqa: PLC0415

        failures: list[str] = []

        for entry in self._async_networks(call):
            # Loaded when the networks were picked, but one can unload while
            # the one before it waits for its answer, and take its runtime
            # data with it.
            if entry.state is not ConfigEntryState.LOADED:
                failures.append(f"{entry.title} ({NOT_LOADED})")
                continue

            if (client := async_connected_client(entry)) is None:
                reason = NOT_CONNECTED_REASONS[async_connection(entry)]
                failures.append(f"{entry.title} ({reason})")
                continue

            # Never None: a connected client is one with a driver.
            driver = cast("Driver", client.driver)

            # Already under way is what was asked for. Starting it again
            # would only be refused.
            if driver.controller.is_rebuilding_routes:
                continue

            try:
                # Answered as soon as the rebuild started, not once it is done.
                # Z-Wave JS answers False when one is already under way, which
                # is just as good.
                await driver.controller.async_begin_rebuilding_routes()
            # The client cancels what it waits for when its connection drops.
            except asyncio.CancelledError:
                if caller_cancelled():
                    raise
                failures.append(f"{entry.title} ({CONNECTION_DROPPED})")
            # pylint: disable-next=broad-exception-caught
            except Exception as err:  # noqa: BLE001
                if not isinstance(err, BaseZwaveJSServerError):
                    LOGGER.exception("Rebuilding the routes of %s failed", entry.title)
                failures.append(f"{entry.title} ({str(err) or type(err).__name__})")

        if failures:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="zwave_js_rebuild_routes_failed",
                translation_placeholders={"failures": ", ".join(failures)},
            )

    def _async_networks(self, call: ServiceCall) -> list[ConfigEntry[Any]]:
        """Return the Z-Wave networks to rebuild, as their config entries.

        The one asked for, or every one that is loaded. One that is not a
        Z-Wave network, or is not loaded, is refused.
        """
        if (entry_id := call.data.get(ATTR_CONFIG_ENTRY_ID)) is None:
            entries = self.hass.config_entries.async_loaded_entries(ZWAVE_JS_DOMAIN)
            if not entries:
                raise HomeAssistantError(
                    translation_domain=DOMAIN,
                    translation_key="zwave_js_no_networks_loaded",
                )
            return entries

        entry = self.hass.config_entries.async_get_entry(entry_id)
        if entry is None or entry.domain != ZWAVE_JS_DOMAIN:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="zwave_js_not_a_network",
                translation_placeholders={"config_entry_id": entry_id},
            )

        if entry.state is not ConfigEntryState.LOADED:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="zwave_js_network_not_loaded",
                translation_placeholders={"title": entry.title},
            )

        return [entry]
