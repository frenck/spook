"""Add the cameras, without asking anything."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult


class CamerasConfigFlow(ConfigFlow, domain="screenshots_cameras"):
    """Set up the cameras in one step."""

    async def async_step_user(
        self, _user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Add them."""
        return self.async_create_entry(title="${everyday.cameras}", data={})
