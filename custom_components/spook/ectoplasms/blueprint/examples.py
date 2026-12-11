"""Spook - Your homie."""

from __future__ import annotations

import os
from typing import Final

# The folder Home Assistant fills with its own example blueprints, three of
# them. Nobody imported them, so Spook does not treat them as somebody's.
HOME_ASSISTANTS_OWN: Final = f"homeassistant{os.sep}"


def is_home_assistants_own(path: str) -> bool:
    """Return if a blueprint, by its path, is one Home Assistant comes with."""
    return path.startswith(HOME_ASSISTANTS_OWN)
