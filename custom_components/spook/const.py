"""Spook - Your homie."""

import logging
import os
from pathlib import Path
from typing import Final

from homeassistant.const import Platform

DOMAIN: Final = "spook"
LOGGER = logging.getLogger(__package__)

# Where Spook lives, as a folder and as a package. Code that walks Spook's
# own files or imports its modules by path starts here, never from its own
# `__file__`: that one changes when a module moves into a package.
SPOOK_ROOT: Final = Path(__file__).parent
SPOOK_PACKAGE: Final = __package__

# Spook's own API for assistants, the way conversation agents and the MCP
# server list it. The ID is what they keep once somebody selects it.
LLM_API_ID: Final = DOMAIN
LLM_API_NAME: Final = "Spook"

# Only for the screenshots of the website (documentation/screenshots), whose
# Home Assistant sets it. A few things in Spook wait a long while on purpose
# before they speak up, and that home has minutes, not hours. With this on,
# they do not wait. Off unless the environment says otherwise.
SCREENSHOT_HOME: Final = os.environ.get("SPOOK_SCREENSHOT_HOME") == "1"

# How long, in seconds, CPU-bound work reading configurations may hold the
# event loop before it hands the loop back. Reading is done in steps small
# enough for this, so how long a house takes to read does not decide how long
# Home Assistant is held up. #2005.
YIELD_AFTER: Final = 0.005

PLATFORMS: Final = [
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.EVENT,
    Platform.NUMBER,
    Platform.SELECT,
    Platform.SENSOR,
    Platform.SWITCH,
    Platform.TIME,
    Platform.UPDATE,
]
