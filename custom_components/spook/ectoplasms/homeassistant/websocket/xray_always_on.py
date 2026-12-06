"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from ....websocket import AbstractSpookWebSocketCommand
from ....xray_always_on import always_on_answer, async_always_on, async_meant_on
from ....xray_energy import async_get_xray_energy

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Show what is always on in X-ray: the home, its rooms and its devices.

    For administrators only, like the overview it goes with.
    """

    command = "spook/xray/always_on"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with what never goes off, in W, from a week of statistics.

        Always on is the median of the lowest hour of each of the last seven
        full local days, `days`, oldest first. Only what the energy settings
        count, each meter once: a meter's power when the energy settings
        name one and its statistics cover the week, else its energy. A
        source is never a user. The recorder is asked once a day.

        `home`, each room and each device have the same answer: `watts`,
        `kwh_a_day` (`watts` times 24 hours, in kWh), `lows` (the lowest hour of each of
        `days`, null for a day that did not count), `reason` (null with a
        number) and `from` (the date it can tell, for `too_new` only).
        The reasons: `no_settings`, `no_statistics`, `too_new`, `gaps`
        (fewer than five full days), `unsteady` (the lows differ too much
        from day to day), `coarse` (a meter counting in steps too big for
        an hour), `goes_down` (a meter went down, on too many days) and
        `home_parts_missing` (the home only: `home_missing` names the
        statistics of the sources that miss some hours).

        `placed` is what the meters at the top place, worked out the same
        way over their sum; `not_placed` is what is always on in the home
        beyond what the meters' always on adds up to: `home` minus
        `placed`, two medians, never below 0. Not a rest worked out hour by
        hour. `without_number` lists the counted meters with no number this
        week, by `device` and `statistic`, with their `reason`: when there
        is one, `placed_at_least` and `not_placed_at_most` are true. They
        say a part is missing, not a sure bound: counted, a meter can change
        which days are full, and with them both medians. Each
        room is its own median, so the rooms never add up to `placed`. A
        room where such a meter is says `at_least`.

        `devices` are the devices with a counted meter, by the device they
        stand for: biggest first, then the ones `meant_on` after. Meant to
        be on is somebody's call (`spook/xray/always_on_meant`), or the
        device is on Spook's skip list or has Spook's label. Ask again on a
        tick of `spook/xray/subscribe` that says `energy`.
        """
        energy = await async_get_xray_energy(hass).async_map()
        found = await async_always_on(hass, energy)
        connection.send_result(
            msg["id"], always_on_answer(energy, found, async_meant_on(hass, energy))
        )
