"""Set the stand-in up with one step, the way the X-ray home's setup does."""

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult


class StandInFlow(ConfigFlow, domain="hue"):
    """Add the Hue Bridge, with nothing to ask."""

    async def async_step_user(self, _user_input: object = None) -> ConfigFlowResult:
        """Add it."""
        return self.async_create_entry(title="Hue Bridge", data={})
