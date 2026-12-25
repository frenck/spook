"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......writing.blueprint_writing import KINDS
from ....editor.blueprints import BlueprintError, async_fill_in
from ....editor.capabilities import FILL_IN_BLUEPRINT
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# In characters. Longer than any blueprint somebody writes.
_LONGEST_BLUEPRINT: Final = 512_000


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Write out what an automation or script of a blueprint does, saving nothing."""

    command = FILL_IN_BLUEPRINT
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(KINDS),
        vol.Required("config"): dict,
        # The text of a blueprint that is not in the home yet.
        vol.Optional("blueprint"): vol.All(str, vol.Length(max=_LONGEST_BLUEPRINT)),
    }

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return the whole of it, and what a save does not keep of that.

        Or what is wrong with the blueprint or its inputs, which is an answer
        too.
        """
        try:
            config, not_kept = await async_fill_in(
                hass, msg["kind"], msg["config"], msg.get("blueprint")
            )
        except BlueprintError as err:
            return {"problem": str(err)}
        return {"config": config, "not_kept": not_kept}
