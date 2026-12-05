"""Fixtures for the tests of Spook's energy actions.

The same house as the energy tools: Home Assistant's own energy dashboard
and recorder, a grid connection and the fridge on it, and the sensors of
the house on their devices.
"""

# pylint: disable=unused-import
from tests.ectoplasms.energy.tools.conftest import (  # noqa: F401
    auto_enable_custom_integrations,
    call,
    energy,
    sensors,
    spook_tools,
)
