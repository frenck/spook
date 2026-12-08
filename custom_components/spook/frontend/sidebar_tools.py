"""Spook - Your homie. What the tools about the sidebar share.

Kept here rather than in one of the tools, so none of them imports another.
"""

from __future__ import annotations

from typing import Final

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

SHORTCUT_ID_DESCRIPTION: Final = (
    "The shortcut, by its shortcut_id from spook__list_sidebar."
)

SHORTCUT_PATH_DESCRIPTION: Final = (
    "The page it opens, by the path after the address of Home Assistant, "
    "of at least two parts, like 'config/tools' or 'config/logs'."
)

# What to do next, by the code of what is wrong with a shortcut.
SHORTCUT_PROBLEM_HINTS: Final[dict[str, str]] = {
    "invalid": "Give a path of at least two parts, like 'config/tools'.",
    "one_part": "Give a path of at least two parts, like 'config/tools'.",
    "unknown_page": (
        "Open the page in Home Assistant, and give what follows the "
        "address in the address bar."
    ),
    "taken": (
        "spook__list_sidebar lists the items and shortcuts there are, and their paths."
    ),
    "not_found": "spook__list_sidebar lists the shortcuts there are.",
}


def check_icon(icon: str) -> str:
    """Return the icon as Home Assistant takes one, like `mdi:hammer`.

    Raises `ValueError` with why, for one it does not take.
    """
    try:
        return cv.icon(icon.strip())
    except vol.Invalid as err:
        msg = f"{icon!r} is not an icon: give a set and a name, like 'mdi:hammer'"
        raise ValueError(msg) from err
