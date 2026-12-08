"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.always_on import async_always_on_kwh_today
from ....xray.energy import async_energy_today, async_get_xray_energy, today_answer

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show what the home used today in X-ray, by room and by device.

    For administrators only, like the overview it goes with.
    """

    command = "spook/xray/energy_today"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the energy used since midnight, in kWh, from statistics.

        `since` is local midnight, `until` the end of the last statistics
        compiled: null when none are compiled today yet, which is not 0 kWh.
        Statistics come by the hour, so in a time zone a half hour off the
        hour, today starts at the first hour after midnight: the first half
        hour is not in it, the way the energy dashboard's day leaves it out.
        The recorder compiles every five minutes, so ask again every five
        minutes, and on a tick of `spook/xray/subscribe` that says `energy`.
        `statistics` is false when the recorder could not answer, busy
        migrating or too slow: then every number is null.

        `home` is what the home used, the way the energy dashboard works it
        out from the grid, the sun, the batteries or a home meter; null
        without one of those, with nothing compiled today yet, or when not
        one of them has a row today. The energy dashboard says 0 kWh then;
        X-ray says it does not know.
        `home_missing` names the statistics of the sources without a row
        today, like solar panels before the sun is up: counted as 0, the way
        the energy dashboard counts them. `placed` is
        what the meters add up to, each once, `placed_at_least` true when
        one of them has no statistics today. `not_placed` is what the home
        used that no meter places, never below zero; `over` is true when
        the meters place more than the home used. All null without energy
        settings (`set_up` false).

        `meters`: by energy statistic, `kwh` it measured and `rest`, what is
        left after its parts, never below zero, and null when it or one of
        its parts has no statistics today: `parts_over` is true when its
        parts measured more than it did. `areas`: what the meters in
        each room place, by `area` (null for no room yet), `value` in kWh,
        `at_least` when a meter there has no statistics today, and
        `parts_over` when the parts of a meter there measured more than it:
        then the rooms add up to more than `placed`. `devices`: by device,
        what its meters measured in all (not their rest), a meter
        inside another one of the same device once. Twins are one device,
        by the twin that stands for them (`twin_of` in the overview). A room, a device
        or `placed` where not one meter has statistics today is null, never
        0 kWh. `sensors`: energy
        sensors the energy settings do not name, by entity, shown and never
        added up; null without statistics today.

        `always_on_kwh` is what is always on in the home (see
        `spook/xray/always_on`) times the hours since local midnight, in
        kWh: the part of today that never goes off. Null when the home has
        no always-on number, and while the week is not read yet: today
        never waits for it. The read starts then, so ask again in a moment.
        """
        xray_energy = async_get_xray_energy(hass)
        energy = await xray_energy.async_map()
        today = await async_energy_today(hass, energy)
        connection.send_result(
            msg["id"],
            {
                **today_answer(energy, today),
                "always_on_kwh": async_always_on_kwh_today(hass, energy, today.since),
            },
        )
