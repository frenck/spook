"""An integration that sets up the way a test says, and asks to log in again."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Protocol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult
from pytest_homeassistant.common import (
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant


class FlakyBehaviour(Protocol):
    """What a test hands over to decide how the integration sets up."""

    async def async_setup_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Set up, or fail the way the test says."""

    async def async_unload_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Unload, or fail the way the test says."""


@contextmanager
def mock_flaky_integration(
    hass: HomeAssistant, domain: str, behaviour: FlakyBehaviour
) -> Iterator[None]:
    """Provide an integration that sets up the way the test says.

    Its config flow asks to log in again, so a test can put an entry in the
    state Home Assistant gives one that needs it.
    """
    mock_integration(
        hass,
        MockModule(
            domain,
            async_setup_entry=behaviour.async_setup_entry,
            async_unload_entry=behaviour.async_unload_entry,
        ),
    )
    mock_platform(hass, f"{domain}.config_flow", None)

    class _Flow(ConfigFlow, domain=domain):
        """A config flow that asks to log in again."""

        VERSION = 1

        async def async_step_reauth(self, _: dict[str, Any]) -> ConfigFlowResult:
            """Ask to log in again."""
            return await self.async_step_reauth_confirm()

        async def async_step_reauth_confirm(
            self, _: dict[str, Any] | None = None
        ) -> ConfigFlowResult:
            """Show the form that asks for it."""
            return self.async_show_form(step_id="reauth_confirm")

    with mock_config_flow(domain, _Flow):
        yield
