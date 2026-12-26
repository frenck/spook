"""Spook - Your homie. What each device could get on the energy dashboard.

The sensors that could be on the energy dashboard and are not, grouped by
the device they are on: one recommendation per device, the way a person
thinks about it. PowerCalc's energy sensor goes first, always: somebody
set it up for that device on purpose. It is an estimate, and said to be
one. Without PowerCalc, a meter the device has beats energy made from its
power. A device that is part of a source on the dashboard, like an inverter
of the solar panels, is no consumer.

Only what the registries and the states say counts. Nothing here says a
lamp hangs behind a metered plug unless the device registry says it is
connected through it. When unsure, it says nothing.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.const import UnitOfEnergy, UnitOfPower
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util

from ..recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from .findings import async_energy_gaps
from .tools import (
    async_preferences,
    device_bucket,
    integral_helpers,
    is_estimate,
    is_powercalc,
    made_from_powercalc,
    measured_on_device,
    on_dashboard,
    powercalc_energy_off,
    powercalc_not_taken,
    powercalc_pick,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant, State

ADD_EXISTING: Final = "add_existing"
CREATE_INTEGRAL: Final = "create_integral"
TURN_ON_POWERCALC_ENERGY: Final = "turn_on_powercalc_energy"
SKIP: Final = "skip"

# The sources on the dashboard whose devices make, store or bring energy in.
# Their power is not what a device uses.
_SOURCE_PLACES: Final = frozenset({"solar", "battery", "grid"})

# Words in a name that hint at energy made rather than used. Weak: a name is
# what somebody typed. Said to the person as a question, never acted on.
_PRODUCTION_WORDS: Final = (
    "solar",
    "inverter",
    "pv ",
    " pv",
    "photovoltaic",
    "production",
    "yield",
    "generation",
    "feed-in",
    "feed in",
    "returned",
    "export",
)


@dataclass(slots=True)
class DeviceGap:  # pylint: disable=too-many-instance-attributes
    """One device that could be on the energy dashboard, and what to do."""

    #: What the person knows it by: the sensor it is about.
    state: State
    #: What to do: add_existing, create_integral, turn_on_powercalc_energy
    #: or skip.
    recommendation: str
    #: Why, in words.
    reason: str
    #: The energy sensor it would be made from, or the power sensor that
    #: an energy sensor would be made from.
    power_entity_id: str | None = None
    #: The individual device on the dashboard it is part of, when the
    #: device registry says it is connected through that one's device.
    included_in: str | None = None
    #: The other sensors of the device that could go on instead.
    alternatives: list[str] = field(default_factory=list)
    #: Whether it is energy made, not used: part of a source on the dashboard.
    production: bool = False
    #: A question for the person, when a name hints at energy made.
    ask: str | None = None
    #: Whether what goes on is an estimate by PowerCalc.
    estimate: bool = False

    @property
    def entity_id(self) -> str:
        """Return the sensor the recommendation is about."""
        return self.state.entity_id


@dataclass(slots=True)
class _Device:
    """The sensors of one device that are not on the dashboard."""

    energy: list[State] = field(default_factory=list)
    power: list[State] = field(default_factory=list)


def _device_of(entity_registry: er.EntityRegistry, entity_id: str) -> str | None:
    """Return the device of an entity, if it has one."""
    entry = entity_registry.async_get(entity_id)
    return entry.device_id if entry is not None else None


def _devices_on_dashboard(
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    helpers: Mapping[str, list[str]],
) -> tuple[dict[str, dict[str, set[str]]], dict[str, str]]:
    """Return what the devices on the dashboard are there as.

    Per device: each place, with its sensors there. And per device, the
    sensor it is on the dashboard with as an individual device. A group of
    PowerCalc without a device counts as one, by its config entry.
    """
    places: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    individual: dict[str, str] = {}

    # The individual devices in the order of the list, so the first one of
    # a device is the one named.
    for item in preferences.get("device_consumption") or []:
        statistic_id = item.get("stat_consumption")
        if (
            device_id := device_bucket(hass, statistic_id, helpers=helpers)
        ) is not None:
            individual.setdefault(device_id, statistic_id)

    for statistic_id, found in on_dashboard(preferences).items():
        if (device_id := device_bucket(hass, statistic_id, helpers=helpers)) is None:
            continue
        for place in found:
            places[device_id][place].add(statistic_id)

    return places, individual


def _production_hint(hass: HomeAssistant, state: State) -> str | None:
    """Return a question for the person when a name hints at energy made."""
    names = [state.name]
    entry = er.async_get(hass).async_get(state.entity_id)
    if entry is not None and entry.device_id is not None:
        device = dr.async_get(hass).async_get(entry.device_id)
        if device is not None:
            names.append(device.name_by_user or device.name or "")

    folded = " ".join(names).casefold()
    if not any(word in f" {folded} " for word in _PRODUCTION_WORDS):
        return None
    return (
        f"Its name, {state.name!r}, sounds like energy made, like solar panels "
        "or an inverter, rather than used. Ask the person before it goes on "
        "as a device: what a source makes belongs with the sources."
    )


def _upstream(
    hass: HomeAssistant, state: State, individual: Mapping[str, str]
) -> str | None:
    """Return the individual device this one is part of, as the registry says.

    Only a device connected through another device whose energy is on the
    dashboard: a lamp behind a metered plug that the registry knows about.
    A child device, like one socket of a power strip, is part of its parent.
    """
    entity_registry = er.async_get(hass)
    if (device_id := _device_of(entity_registry, state.entity_id)) is None:
        return None

    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        return None

    # A child device has no via_device_id: its parent is what it is part of.
    upstream = (
        device.parent_device_id
        if isinstance(device, dr.ChildDeviceEntry)
        else device.via_device_id
    )
    if upstream is None:
        return None
    return individual.get(upstream)


def _source_skip(state: State, places: Mapping[str, set[str]]) -> DeviceGap | None:
    """Return the skip of a device that is part of a source on the dashboard."""
    sources = sorted(set(places) & _SOURCE_PLACES)
    if not sources:
        return None

    counted = sorted({sensor for place in sources for sensor in places[place]})
    production = "solar" in sources
    what = (
        "what it makes is a solar source, not what a device uses"
        if production
        else "its energy belongs to that source, not to a device"
    )
    return DeviceGap(
        state=state,
        recommendation=SKIP,
        reason=(
            f"Its device is on the energy dashboard as {' and '.join(sources)} "
            f"already, with {', '.join(counted)}: {what}. On it as a device too, "
            "the same energy would count twice."
        ),
        production=production,
    )


def _already_a_device_skip(state: State, counted: str) -> DeviceGap:
    """Return the skip of another meter of a device that is on the dashboard."""
    return DeviceGap(
        state=state,
        recommendation=SKIP,
        reason=(
            f"Its device is on the energy dashboard already, with {counted}. "
            "A second meter of the same device counts its energy twice. Only "
            "when it measures a part of it, like one channel, add it with "
            f"included_in {counted}. Ask the person."
        ),
    )


def _powercalc_gap(
    hass: HomeAssistant, sensors: _Device, helpers: Mapping[str, list[str]]
) -> DeviceGap | None:
    """Return what to do with a device PowerCalc has something for.

    The same pick spook__energy_setup makes: its energy sensor that goes on,
    with the other sensors of the device staying off. Its energy sensor the
    dashboard would not take: said, nothing made around it. Its power only:
    turn its energy sensor on. Never an integral of PowerCalc's power.
    """
    first = (sensors.energy or sensors.power)[0]
    if (pick := powercalc_pick(hass, first.entity_id, helpers=helpers)) is None:
        return None

    others = [
        state
        for state in [*sensors.energy, *sensors.power]
        if state.entity_id not in (pick.energy, pick.power)
    ]

    if pick.energy is not None:
        if (state := hass.states.get(pick.energy)) is None:
            return None
        estimate = is_estimate(hass, pick.energy)
        reason = (
            "PowerCalc is set up for this device, and its energy sensor is the "
            "one that goes on."
        )
        if estimate:
            reason += " It is an estimate: call it one when telling the person."
        stays_off = [
            other.entity_id
            for other in sensors.energy
            if other.entity_id != pick.energy
        ]
        # PowerCalc's own others, and integrals of its power, count the same.
        # A meter of the device may count what PowerCalc does not.
        same = [
            other
            for other in stays_off
            if is_powercalc(hass, other)
            or made_from_powercalc(hass, other, helpers=helpers)
        ]
        if same:
            reason += (
                f" {', '.join(same)} stays off: next to it, the same energy "
                "would count twice."
            )
        if meters := [other for other in stays_off if other not in same]:
            reason += (
                f" {', '.join(meters)} is another meter of this device. When "
                "both count what the device uses, keep PowerCalc's only. When "
                "PowerCalc estimates what the meter does not count, like a "
                "smart plug's own use, both belong on the dashboard. Ask the "
                "person which it is."
            )
        return DeviceGap(
            state=state,
            recommendation=ADD_EXISTING,
            reason=reason,
            alternatives=stays_off,
            estimate=estimate,
        )

    if pick.not_taken:
        return DeviceGap(
            state=first,
            recommendation=SKIP,
            reason=powercalc_not_taken(pick.not_taken),
        )

    if (power := hass.states.get(str(pick.power))) is None:
        return None
    return DeviceGap(
        state=power,
        recommendation=TURN_ON_POWERCALC_ENERGY,
        reason=powercalc_energy_off(power.entity_id),
        power_entity_id=power.entity_id,
        alternatives=[other.entity_id for other in others],
        estimate=is_estimate(hass, power.entity_id),
    )


def _recommend(
    hass: HomeAssistant,
    sensors: _Device,
    made_from: Mapping[str, str],
    helpers: Mapping[str, list[str]],
) -> DeviceGap | None:
    """Return what to do with a device that is not on the dashboard at all.

    PowerCalc first: its energy sensor, or the advice to turn that on. Then
    a meter of its own, then energy made from its power before, then energy
    to make from its power. None when only power sensors are left and its
    device measures energy in a way the dashboard does not take: that one
    is said, rather than made around.
    """
    if (gap := _powercalc_gap(hass, sensors, helpers)) is not None:
        return gap

    # A helper counting from PowerCalc is never offered, also while PowerCalc
    # is down: PowerCalc makes its own energy sensor.
    energy = [
        state
        for state in sensors.energy
        if not made_from_powercalc(hass, state.entity_id, helpers=helpers)
    ]
    measured = [state for state in energy if state.entity_id not in made_from]
    made = [state for state in energy if state.entity_id in made_from]
    if candidates := [*measured, *made]:
        first, *rest = candidates
        reason = (
            "Its device measures its own energy with this sensor."
            if measured
            else (
                f"An energy sensor made from {made_from[first.entity_id]} "
                "already: it counts from when it was made."
            )
        )
        return DeviceGap(
            state=first,
            recommendation=ADD_EXISTING,
            reason=reason,
            power_entity_id=made_from.get(first.entity_id),
            alternatives=[state.entity_id for state in rest],
        )

    return _recommend_power(hass, sensors.power)


def _recommend_power(hass: HomeAssistant, power: list[State]) -> DeviceGap | None:
    """Return what to do with a device that has only power sensors left."""
    if not power:
        return None

    first, *rest = power
    if own := measured_on_device(hass, first.entity_id):
        return DeviceGap(
            state=first,
            recommendation=SKIP,
            reason=(
                f"Its device measures energy itself, with {', '.join(own)}, "
                "which the energy dashboard would not take as it is now. "
                "spook__add_to_energy says why. That one belongs on the "
                "dashboard, not an integral of its power."
            ),
        )
    return DeviceGap(
        state=first,
        recommendation=CREATE_INTEGRAL,
        reason=(
            "Only a power sensor: an integral helper makes its energy, and "
            "counts from when it is made."
        ),
        power_entity_id=first.entity_id,
        alternatives=[state.entity_id for state in rest],
    )


async def async_device_gaps(hass: HomeAssistant) -> list[DeviceGap]:
    """Return one recommendation per device that could be on the dashboard.

    Sorted by name. Sensors without a device are a device each, except a
    group of PowerCalc, which is one with its config entry. A device on
    the dashboard as an individual device already is left out for its power
    sensors, and skipped for a second energy sensor.
    """
    preferences = await async_preferences(hass)
    gaps = await async_energy_gaps(hass)
    # Read once: each read walks every integral helper there is.
    helpers = integral_helpers(hass)
    places, individual = _devices_on_dashboard(hass, preferences, helpers)

    devices: dict[str, _Device] = defaultdict(_Device)
    for state in gaps.energy:
        key = device_bucket(hass, state.entity_id, helpers=helpers) or state.entity_id
        devices[key].energy.append(state)
    for state in gaps.power:
        key = device_bucket(hass, state.entity_id, helpers=helpers) or state.entity_id
        devices[key].power.append(state)

    found: list[DeviceGap] = []
    for key, sensors in devices.items():
        first = (sensors.energy or sensors.power)[0]
        if (skip := _source_skip(first, places.get(key, {}))) is not None:
            found.append(skip)
            continue

        if key in individual:
            # Its power is counted with the energy on the dashboard.
            if sensors.energy:
                found.append(_already_a_device_skip(sensors.energy[0], individual[key]))
            continue

        if (gap := _recommend(hass, sensors, gaps.made_from, helpers)) is None:
            continue
        if gap.recommendation != SKIP:
            gap.included_in = _upstream(hass, gap.state, individual)
            gap.ask = _production_hint(hass, gap.state)
        found.append(gap)

    return sorted(found, key=lambda gap: (gap.state.name.casefold(), gap.entity_id))


# How far back what a device used is read, to rank them.
USED_OVER_DAYS: Final = 30


def _used(rows: list[Any]) -> float | None:
    """Return the kWh a statistic counted over its rows, None without numbers.

    An energy meter keeps a sum, so its change is what it used. A power
    sensor keeps a mean, in kW here, so the mean of each hour times that
    hour is what it used.
    """
    changes = [row["change"] for row in rows if row.get("change") is not None]
    if changes:
        return round(sum(changes), 3)

    used = [
        row["mean"] * (row["end"] - row["start"]) / 3600
        for row in rows
        if row.get("mean") is not None
    ]
    return round(sum(used), 3) if used else None


def _read_used(
    hass: HomeAssistant, start: datetime, wanted: set[str]
) -> dict[str, list[Any]]:
    """Return the rows to count what each sensor used. Runs in the recorder.

    An energy meter by the day: its change is right however much of a day
    there is. A power sensor by the hour: a day row always spans 24 hours,
    also today's and the first one, while its mean only has the hours that
    exist. A sensor added two hours ago would count a whole day.
    """
    units = {"energy": UnitOfEnergy.KILO_WATT_HOUR, "power": UnitOfPower.KILO_WATT}
    rows = statistics_during_period(hass, start, None, wanted, "day", units, {"change"})

    # Read by the hour for having no change at all, not by the unit: a power
    # sensor keeps no sum, so it has no change to count.
    no_change = {
        entity_id
        for entity_id in wanted
        if not any(row.get("change") is not None for row in rows.get(entity_id, []))
    }
    if no_change:
        rows.update(
            statistics_during_period(
                hass, start, None, no_change, "hour", units, {"mean"}
            )
        )
    return rows


async def async_used_recently(
    hass: HomeAssistant, entity_ids: Iterable[str]
) -> dict[str, float | None] | None:
    """Return what each sensor counted over the last 30 days, in kWh.

    From the long-term statistics the recorder keeps: energy meters by the
    day, power sensors by the hour. None when the recorder cannot answer in
    time, or is busy migrating: then nothing is ranked, rather than ranked
    wrong.
    """
    wanted = set(entity_ids)
    if not wanted:
        return {}
    if not recorder_can_answer(hass):
        return None

    start = dt_util.utcnow() - timedelta(days=USED_OVER_DAYS)
    try:
        rows = await async_ask_in_time(hass, partial(_read_used, hass, start, wanted))
    except RecorderDidNotAnswer:
        return None

    return {entity_id: _used(rows.get(entity_id, [])) for entity_id in wanted}
