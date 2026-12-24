"""Spook - Your homie. A page for one dashboard draft of Spook for VS Code.

The dashboard panel of Home Assistant itself, at an address that no dashboard
has. The page asks for the dashboard at its own address, and Spook's code on
that page answers with the draft. Home Assistant knows nothing at that
address: asked for it, or asked to save there, it says it is not found.

Every preview has an address of its own, only there while VS Code shows it. It
lives in memory: nothing is left of it after a restart.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.components import frontend
from homeassistant.core import callback

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# The code on the page finds its session in the address, so it survives a
# reload and every view somebody goes to.
DRAFT_URL_PREFIX: Final = "spook-draft-"

# The quick bar of Home Assistant lists every page, also one that is not in the
# sidebar. A name, the same in every language.
DRAFT_TITLE: Final = "Spook for VS Code"
DRAFT_ICON: Final = "spook:ghost"


@callback
def async_show_draft_panel(hass: HomeAssistant, session: str) -> CALLBACK_TYPE:
    """Add the page for this session. Returns what takes it away again."""
    url_path = f"{DRAFT_URL_PREFIX}{session}"
    frontend.async_register_built_in_panel(
        hass,
        "lovelace",
        DRAFT_TITLE,
        DRAFT_ICON,
        frontend_url_path=url_path,
        # Stored in Home Assistant, as far as the page knows: only then can
        # somebody edit in it.
        config={"mode": "storage"},
        require_admin=True,
        show_in_sidebar=False,
    )

    @callback
    def remove() -> None:
        """Take the page away."""
        frontend.async_remove_panel(hass, url_path)

    return remove
