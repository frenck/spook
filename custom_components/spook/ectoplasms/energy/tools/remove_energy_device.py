"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....energy_dashboard.devices import async_remove_devices
from ....energy_dashboard.tools import (
    DEVICE_PLACES,
    ENERGY_DOMAIN,
    async_preferences,
    on_dashboard,
    place_words,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Take an individual device off the energy dashboard."""

    domain = ENERGY_DOMAIN
    name = "spook__remove_energy_device"
    group = ToolGroup.ENERGY
    icon = "spook:smart-plug"
    title = "Take a device off the energy dashboard"
    description = (
        "Take one individual device off the energy dashboard of Home "
        "Assistant, for electricity, water or gas, the way deleting it in the "
        "energy settings does: the appliance that was replaced, sold or broke. "
        "Use it when someone wants to remove, delete or stop tracking an "
        "appliance on the energy dashboard. Its statistics stay, with their "
        "history, and so does everything else on the dashboard. Devices that "
        "were part of it stay on, and stop saying so. A device that is not on "
        "it is told, and nothing changes. Not for the grid, solar, a battery, "
        "or the gas or water meter of the house: those are changed by the user "
        "under Settings > Dashboards > Energy. spook__energy_validate lists "
        "what is on the dashboard."
    )
    # It takes something off the dashboard, which only comes back by
    # adding it again. Asked twice, the second time changes nothing.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description=(
                    "The energy sensor of the device, by its entity ID, like "
                    "'sensor.old_fridge_energy'. Or the statistic ID it is on "
                    "the dashboard by, for one without an entity."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Take the device off, the way the energy.remove_device action does."""
        statistic_id = args["entity_id"].strip().lower()
        done = await async_remove_devices(hass, [statistic_id], DEVICE_PLACES)

        if done.removed:
            return ToolResult(
                data={
                    "action": "removed",
                    "changed": True,
                    "entity_id": statistic_id,
                    "no_longer_part_of": done.no_longer_part_of,
                    "note": (
                        f"{statistic_id} is off the energy dashboard. Its "
                        "statistics stay, so adding it again brings its "
                        "history back."
                    ),
                }
            )

        note = (
            f"{statistic_id} is not on the energy dashboard as an individual "
            "device. Nothing changed."
        )
        if places := on_dashboard(await async_preferences(hass)).get(statistic_id):
            where = " and ".join(sorted(place_words(place) for place in places))
            note = (
                f"{statistic_id} is not on the energy dashboard as an "
                f"individual device, but as {where}. That is changed under "
                "Settings > Dashboards > Energy. Nothing changed."
            )

        return ToolResult(
            data={
                "action": "not_on_dashboard",
                "changed": False,
                "entity_id": statistic_id,
                "note": note,
            }
        )
