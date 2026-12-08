"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import automation

from ....issues.state_change_wakes import async_listen_automation_turned_on_or_off
from ....repairs import AbstractSpookEntityComponentUnknownReferencesRepair

if TYPE_CHECKING:
    from homeassistant.core import Event


class AbstractSpookAutomationReferencesRepair(
    AbstractSpookEntityComponentUnknownReferencesRepair
):
    """Base for the repairs that look for unknown references in automations.

    An automation somebody turned off is left alone. It does nothing while it
    is off, so nothing in it can go wrong yet, and it was often turned off
    exactly because something in it is broken: being told about that again
    and again is noise. The moment it is turned back on is the moment it
    matters, so that is when it is looked at again. #1725.
    """

    def _should_inspect_entity(self, entity: Any) -> bool:
        """Look only at automations that are on.

        One that failed to load is not off, it is broken, and some of these
        repairs exist to say exactly why. That is not somebody's choice to
        leave it alone, so it is still looked at.
        """
        if not isinstance(entity, automation.AutomationEntity):
            return True
        return bool(entity.is_on)

    async def async_activate(self) -> None:
        """Look again whenever an automation is turned on or off.

        Turned on, it is reported straight away rather than at the next look.
        Turned off, what was reported for it is cleared then too.
        """
        await super().async_activate()

        async def _look_again(_: Event) -> None:
            await self.inspect_debouncer.async_call()

        self._event_subs.add(
            async_listen_automation_turned_on_or_off(self.hass, _look_again)
        )
