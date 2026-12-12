"""Add the hub that does not answer, without asking anything."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult


class HubConfigFlow(ConfigFlow, domain="screenshots_hub"):
    """Set up the hub in one step."""

    async def async_step_user(
        self, _user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Add it."""
        return self.async_create_entry(title="${everyday.garden_hub}", data={})
