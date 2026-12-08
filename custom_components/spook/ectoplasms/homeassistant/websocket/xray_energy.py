"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....base.websocket import AbstractSpookWebSocketCommand
from ....xray.energy import async_get_xray_energy, energy_answer

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show what measures power and energy in X-ray, and how it counts.

    For administrators only, like the overview it goes with.
    """

    command = "spook/xray/energy"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with which sensors measure what, where, and how they count.

        No values: what a sensor measures now is its state, which the page
        has already. Read its `unit_of_measurement` there as well: a power
        sensor may say W, kW or mW, so bring each to one unit before adding
        up. A state that is not a number, like `unavailable` or `unknown`,
        is no 0 W: what it is part of is then "at least".

        `set_up` is false when the energy settings hold no source and no
        meter: then nothing is added up, and `sources` and `meters` are
        empty. The totals count only what the energy settings count, each
        meter once, so X-ray never disagrees with the energy dashboard.

        `sources`: the grid, the sun, batteries and a home meter, in the
        order of the energy settings. Never part of a room. Each has `type`,
        `name`, `power` (its power sensor: from the grid and a battery
        discharging are positive), `power_flows` (a battery measured per
        direction: `grid_to_battery`, `solar_to_battery`, `battery_to_home`
        and `battery_to_grid`), `energy` (its statistics, by the part each
        plays) and the `device` and `area` it sits in. What the home uses
        now is what a home meter's power says. Without one: from the grid,
        plus what the sun makes, plus what the batteries give, minus what
        goes to the grid and into the batteries, the way the energy
        dashboard's power view adds it up. A power sensor of a source
        without a number counts as 0 there, so count it as 0 too and say
        which one had none; a home meter without one is left out, and the
        sources are added up instead. When not one grid, sun or home meter
        has a number, the home is not known: the energy dashboard says 0 W
        then, X-ray does not.

        `meters`: the individual devices of the energy settings, each once,
        in their order. `energy` is its statistic, `power` its power sensor
        or null, `included_in` the meter the settings say it is part of. A
        room adds up rests: a meter's power minus the power of the sensors
        in `minus_now` (its parts right now), never below zero: when the
        parts are above it, say so, as the rooms then add up to more than
        the meters at the top. So a part
        counts in its own room, and only the rest at its parent. A meter
        with `energy_only` has no power: right now it counts inside its
        parent, today in its own room. `device` and `area` are where its
        energy sensor is, else its power sensor; null for neither, like
        statistics of an integration that has no entity.

        `sensors`: every power and energy sensor of the home, also the ones
        the energy settings do not name. `kind` is `power` or `energy`.
        `counted` is true for the power and energy of a meter; one that is
        not counted is shown in its room and never added up. `source` is
        true for one of a source. `statistics` says the recorder keeps
        statistics of it.

        `devices`: by device, `its_power` (the power sensors the energy
        settings count, or else all its power sensors, mostly one) and its
        `energy` sensors.

        Ask again on a tick of `spook/xray/subscribe` that says `energy`.
        It never ticks for a value that changed.
        """
        energy = await async_get_xray_energy(hass).async_map()
        connection.send_result(msg["id"], energy_answer(energy))
