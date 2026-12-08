"""Spook - Your homie. What the energy dashboard says about a period.

The energy dashboard draws every number from the long-term statistics of the
meters it is set up with, and does its sums in the browser. This does the
same sums here, from the same statistics, so an assistant can answer "what
did we use yesterday" without anyone opening the dashboard.

Every total is what a meter's running total grew by over the period, the
same "change" the dashboard asks the recorder for. A meter without
statistics is said to be missing, never counted as zero: a made-up zero
reads just like a real one.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.recorder.statistics import (
    get_display_unit,
    get_metadata,
    statistic_during_period,
)
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import EnergyConverter, VolumeConverter

from .energy_tools import ENERGY_DOMAIN

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant

# The periods by name, the way the date picker of the energy dashboard
# offers most of them.
PERIODS: Final = (
    "today",
    "yesterday",
    "this_week",
    "last_week",
    "this_month",
    "last_month",
    "last_30_days",
)

# What totals are converted to, where Home Assistant can convert them. The
# energy dashboard asks for kWh too. Its water and gas follow the unit system,
# which a model does not need: one unit per kind keeps the sums simple.
ENERGY_UNIT: Final = "kWh"
VOLUME_UNIT: Final = "m³"
_UNITS: Final = {
    EnergyConverter.UNIT_CLASS: ENERGY_UNIT,
    VolumeConverter.UNIT_CLASS: VOLUME_UNIT,
}

# A battery measured per direction, from the battery's point of view. Taken
# from Home Assistant 2026.12 on; before that, a battery has totals only.
_CHARGE_DIRECTIONS: Final = ("stat_energy_from_grid", "stat_energy_from_solar")
_DISCHARGE_DIRECTIONS: Final = ("stat_energy_to_home", "stat_energy_to_grid")


def period_bounds(name: str, now: datetime) -> tuple[datetime, datetime]:
    """Return the start and end of a named period, in the house's time zone.

    A week starts on Monday, as Home Assistant's own statistics take it
    without being told otherwise. A period that runs up to today ends now.
    """
    today = dt_util.as_local(now).date()
    monday = today - timedelta(days=today.weekday())
    first_of_month = today.replace(day=1)
    first_of_last_month = (first_of_month - timedelta(days=1)).replace(day=1)

    # The first day of each period, and the day after its last. None for a
    # period that runs until now.
    days: dict[str, tuple[date, date | None]] = {
        "today": (today, None),
        "yesterday": (today - timedelta(days=1), today),
        "this_week": (monday, None),
        "last_week": (monday - timedelta(weeks=1), monday),
        "this_month": (first_of_month, None),
        "last_month": (first_of_last_month, first_of_month),
        "last_30_days": (today - timedelta(days=29), None),
    }
    first, after = days[name]

    return (
        dt_util.start_of_local_day(first),
        now if after is None else dt_util.start_of_local_day(after),
    )


@dataclass(slots=True, frozen=True)
class Answer:
    """What one statistic did over the period, in the unit it is given in.

    `change` is what its running total grew by, `low` and `high` the lowest
    and highest of a measurement, like a state of charge.
    """

    unit: str | None
    change: float | None = None
    low: float | None = None
    high: float | None = None


def read_statistics(
    hass: HomeAssistant,
    start: datetime,
    end: datetime,
    wanted: Mapping[str, set[str]],
) -> dict[str, Answer]:
    """Return what each statistic did over the period. Runs in the recorder.

    Asked one statistic at a time, the way the dashboard's statistic cards
    ask: the database adds up the period itself, so a month costs no more
    than a day. A statistic the recorder has never heard of is left out.
    """
    metadata = get_metadata(hass, statistic_ids=set(wanted))
    answers: dict[str, Answer] = {}

    for statistic_id, types in wanted.items():
        if statistic_id not in metadata:
            continue

        meta = metadata[statistic_id][1]
        # The recorder takes UTC: it splits off a part hour by the minute,
        # and local midnight in India is half past the hour in UTC.
        found = statistic_during_period(
            hass,
            dt_util.as_utc(start),
            dt_util.as_utc(end),
            statistic_id,
            types,
            dict(_UNITS),
        )
        answers[statistic_id] = Answer(
            unit=_unit(
                hass, statistic_id, meta["unit_class"], meta["unit_of_measurement"]
            ),
            change=found.get("change"),
            low=found.get("min"),
            high=found.get("max"),
        )

    return answers


def _unit(
    hass: HomeAssistant,
    statistic_id: str,
    unit_class: str | None,
    statistic_unit: str | None,
) -> str | None:
    """Return the unit the recorder hands a statistic back in.

    Energy and volume come in the units asked for. Anything else in the
    unit Home Assistant shows it in, which is what the recorder converts it
    to when nobody asks.
    """
    if statistic_unit in EnergyConverter.VALID_UNITS:
        return ENERGY_UNIT
    if statistic_unit in VolumeConverter.VALID_UNITS:
        return VOLUME_UNIT
    return get_display_unit(hass, statistic_id, unit_class, statistic_unit)


# One list per kind of meter reads plainer than a nest of dictionaries.
@dataclass(slots=True)
class Meters:  # pylint: disable=too-many-instance-attributes
    """The statistics on the energy dashboard, by what they measure."""

    grid_import: list[str] = field(default_factory=list)
    grid_export: list[str] = field(default_factory=list)
    solar: list[str] = field(default_factory=list)
    home: list[str] = field(default_factory=list)
    gas: list[str] = field(default_factory=list)
    water: list[str] = field(default_factory=list)

    # Batteries with totals, and those measured per direction.
    battery_charge: list[str] = field(default_factory=list)
    battery_discharge: list[str] = field(default_factory=list)
    grid_to_battery: list[str] = field(default_factory=list)
    solar_to_battery: list[str] = field(default_factory=list)
    battery_to_home: list[str] = field(default_factory=list)
    battery_to_grid: list[str] = field(default_factory=list)

    # The name of each battery with a state of charge, and its statistic.
    state_of_charge: list[tuple[str | None, str]] = field(default_factory=list)

    # The individual devices of electricity, as the dashboard lists them.
    devices: list[Mapping[str, Any]] = field(default_factory=list)

    # Every meter that can carry a cost: what it is, its energy statistic,
    # and its settings for the price.
    priced: list[tuple[str, str, Mapping[str, Any]]] = field(default_factory=list)

    @property
    def has_battery(self) -> bool:
        """Return whether a battery is on the dashboard."""
        return bool(
            self.battery_charge or self.battery_discharge or self.measured_battery
        )

    @property
    def measured_battery(self) -> bool:
        """Return whether a battery is measured per direction."""
        return bool(
            self.grid_to_battery
            or self.solar_to_battery
            or self.battery_to_home
            or self.battery_to_grid
        )

    def wanted(self) -> dict[str, set[str]]:
        """Return each statistic to read, and what of it."""
        wanted: dict[str, set[str]] = {}
        for statistic_id in (
            *self.grid_import,
            *self.grid_export,
            *self.solar,
            *self.home,
            *self.gas,
            *self.water,
            *self.battery_charge,
            *self.battery_discharge,
            *self.grid_to_battery,
            *self.solar_to_battery,
            *self.battery_to_home,
            *self.battery_to_grid,
            *(device["stat_consumption"] for device in self.devices),
        ):
            wanted[statistic_id] = {"change"}

        for _name, statistic_id in self.state_of_charge:
            wanted.setdefault(statistic_id, set()).update({"min", "max"})

        return wanted


def meters_of(preferences: Mapping[str, Any]) -> Meters:
    """Return the statistics of the energy dashboard, sorted by what they measure."""
    meters = Meters()

    for source in preferences.get("energy_sources") or []:
        kind = source.get("type")
        if kind == "grid":
            _grid(meters, source)
        elif kind == "solar":
            meters.solar.append(source["stat_energy_from"])
        elif kind == "home":
            meters.home.append(source["stat_energy_to"])
        elif kind == "battery":
            _battery(meters, source)
        elif kind in ("gas", "water"):
            getattr(meters, kind).append(source["stat_energy_from"])
            meters.priced.append((kind, source["stat_energy_from"], source))

    meters.devices = [
        device
        for device in preferences.get("device_consumption") or []
        if device.get("stat_consumption")
    ]
    return meters


def _grid(meters: Meters, source: Mapping[str, Any]) -> None:
    """Sort a grid connection's meters in."""
    if stat_energy_from := source.get("stat_energy_from"):
        meters.grid_import.append(stat_energy_from)
        meters.priced.append(("grid_import", stat_energy_from, source))

    if stat_energy_to := source.get("stat_energy_to"):
        meters.grid_export.append(stat_energy_to)
        # The export prices have names of their own, handed to the cost
        # sensor under the import names, the way the energy integration does.
        meters.priced.append(
            (
                "grid_export",
                stat_energy_to,
                {
                    "stat_cost": source.get("stat_compensation"),
                    "entity_energy_price": source.get("entity_energy_price_export"),
                    "number_energy_price": source.get("number_energy_price_export"),
                },
            )
        )


def _battery(meters: Meters, source: Mapping[str, Any]) -> None:
    """Sort a battery's meters in, by totals or per direction."""
    if any(source.get(key) for key in (*_CHARGE_DIRECTIONS, *_DISCHARGE_DIRECTIONS)):
        for key, found in (
            ("stat_energy_from_grid", meters.grid_to_battery),
            ("stat_energy_from_solar", meters.solar_to_battery),
            ("stat_energy_to_home", meters.battery_to_home),
            ("stat_energy_to_grid", meters.battery_to_grid),
        ):
            if statistic_id := source.get(key):
                found.append(statistic_id)
    else:
        if stat_energy_to := source.get("stat_energy_to"):
            meters.battery_charge.append(stat_energy_to)
        if stat_energy_from := source.get("stat_energy_from"):
            meters.battery_discharge.append(stat_energy_from)

    if stat_soc := source.get("stat_soc"):
        meters.state_of_charge.append((source.get("name"), stat_soc))


class Report:
    """The sums of the energy dashboard over one period, with notes on the gaps."""

    def __init__(
        self,
        hass: HomeAssistant,
        meters: Meters,
        answers: Mapping[str, Answer],
    ) -> None:
        """Hold what was read, and start without notes."""
        self._hass = hass
        self._meters = meters
        self._answers = answers
        self.notes: list[str] = []

    def as_data(self, cost_sensors: Mapping[str, str], limit: int) -> dict[str, Any]:
        """Return the whole report, with its notes last."""
        electricity = self.electricity()
        top_consumers, devices_total, untracked = self.devices(
            electricity["consumption"], limit
        )
        electricity["devices_total"] = devices_total
        electricity["untracked"] = untracked

        data: dict[str, Any] = {
            "electricity": electricity,
            "top_consumers": top_consumers,
            "devices_total_count": len(self._meters.devices),
            "battery": self.battery(),
            "gas": self.usage(self._meters.gas, VOLUME_UNIT),
            "water": self.usage(self._meters.water, VOLUME_UNIT),
            "cost": self.cost(cost_sensors),
        }
        # The same meter missing says so once, however many sums it is in.
        data["notes"] = list(dict.fromkeys(self.notes))
        return data

    def total(self, statistic_ids: Iterable[str], unit: str) -> float | None:
        """Return the sum of what the meters measured, None when none of them did.

        A meter without statistics in the period, or in a unit that does not
        add up with the others, gets a note and is left out.
        """
        found: float | None = None
        for statistic_id in statistic_ids:
            if (value := self.change(statistic_id, unit)) is not None:
                found = (found or 0.0) + value
        return found

    def change(self, statistic_id: str, unit: str | None) -> float | None:
        """Return what one meter measured, or None with a note on why not."""
        answer = self._answers.get(statistic_id)
        if answer is None or answer.change is None:
            self.notes.append(
                f"{statistic_id} has no long-term statistics for this period, "
                "so it is left out."
            )
            return None

        if unit is not None and answer.unit != unit:
            self.notes.append(
                f"{statistic_id} is in {answer.unit}, which does not convert to "
                f"{unit}, so it is left out."
            )
            return None

        return answer.change

    def all_measured(self, statistic_ids: Iterable[str], unit: str) -> bool:
        """Return whether every one of the meters has a number, without notes."""
        return all(
            (answer := self._answers.get(statistic_id)) is not None
            and answer.change is not None
            and answer.unit == unit
            for statistic_id in statistic_ids
        )

    def electricity(self) -> dict[str, Any]:
        """Return the electricity of the house, the way the dashboard adds it up."""
        meters = self._meters
        found: dict[str, Any] = {"unit": ENERGY_UNIT}

        for key, statistic_ids in (
            ("grid_import", meters.grid_import),
            ("grid_export", meters.grid_export),
            ("solar_production", meters.solar),
            ("home_meter", meters.home),
        ):
            if statistic_ids:
                found[key] = _rounded(self.total(statistic_ids, ENERGY_UNIT))

        consumption, measured_by = self._consumption()
        found["consumption"] = _rounded(consumption)
        found["consumption_from"] = measured_by
        found["solar_self_consumption_percent"] = self._self_consumption()
        return found

    def _consumption(self) -> tuple[float | None, str | None]:
        """Return what the house used, and what that number comes from.

        The dashboard's own sum, with each meter at zero at least: from the
        grid, plus solar, plus out of the battery, minus to the grid, minus
        into the battery. A whole-house meter takes its place. A battery
        measured per direction only counts a flow through a meter that is
        on the dashboard: energy from the grid into the battery never
        passed an import meter that is not there.

        Not when one of those meters has no number: leaving it out would
        make the house use more or less than it did.
        """
        meters = self._meters
        if meters.home and self.all_measured(meters.home, ENERGY_UNIT):
            home = self.total(meters.home, ENERGY_UNIT) or 0.0
            return max(home, 0.0), "home_meter"

        if not (meters.grid_import or meters.solar or meters.has_battery):
            return None, None

        # The meters each flow is added up from, and whether it adds or takes.
        into_battery = [
            meters.battery_charge,
            meters.grid_to_battery if meters.grid_import else [],
            meters.solar_to_battery if meters.solar else [],
        ]
        out_of_battery = [
            meters.battery_discharge,
            meters.battery_to_home,
            meters.battery_to_grid if meters.grid_export else [],
        ]
        adds = [meters.grid_import, meters.solar, *out_of_battery]
        takes = [meters.grid_export, *into_battery]

        statistic_ids = [
            statistic_id for flow in (*adds, *takes) for statistic_id in flow
        ]
        if not self.all_measured(statistic_ids, ENERGY_UNIT):
            self.notes.append(
                "What the house used is not given: a meter it is added up "
                "from has no statistics for this period."
            )
            return None, None

        def _flow(statistic_ids: list[str]) -> float:
            return max(self.total(statistic_ids, ENERGY_UNIT) or 0.0, 0.0)

        used = sum(map(_flow, adds)) - sum(map(_flow, takes))
        return used, "grid_solar_battery"

    def _self_consumption(self) -> float | None:
        """Return the share of the solar production the house kept, in percent.

        Production minus what went to the grid, over production. Without a
        battery, that is what the dashboard's gauge shows. A battery measured
        per direction says what of the export came out of it. One with totals
        does not: all export then counts as solar, so the share is at least
        this.
        """
        meters = self._meters
        if not meters.solar:
            return None

        if not self.all_measured(meters.solar, ENERGY_UNIT):
            return None

        production = self.total(meters.solar, ENERGY_UNIT) or 0.0
        if production <= 0:
            self.notes.append(
                "The solar panels produced nothing in this period, so there "
                "is no self-consumption to give."
            )
            return None

        exported = 0.0
        if meters.grid_export:
            if not self.all_measured(meters.grid_export, ENERGY_UNIT):
                return None
            exported = max(self.total(meters.grid_export, ENERGY_UNIT) or 0.0, 0.0)

            # Without what the battery returned, any of the export may have
            # been the battery's: the share is not known.
            if meters.battery_to_grid:
                if not self.all_measured(meters.battery_to_grid, ENERGY_UNIT):
                    return None
                exported -= self.total(meters.battery_to_grid, ENERGY_UNIT) or 0.0
            # Next to one measured per direction, a battery with totals only
            # can have returned some too.
            if meters.battery_charge or meters.battery_discharge:
                self.notes.append(
                    "With a battery that is not measured per direction, energy "
                    "returned to the grid may have come from the battery. It "
                    "all counts as solar here, so the solar self-consumption is "
                    "at least what is given."
                )

        kept = min(max(production - max(exported, 0.0), 0.0), production)
        return round(kept / production * 100, 1)

    def battery(self) -> dict[str, Any] | None:
        """Return what went into and out of the batteries, and their charge."""
        meters = self._meters
        if not meters.has_battery and not meters.state_of_charge:
            return None

        charge = [
            *meters.battery_charge,
            *meters.grid_to_battery,
            *meters.solar_to_battery,
        ]
        discharge = [
            *meters.battery_discharge,
            *meters.battery_to_home,
            *meters.battery_to_grid,
        ]
        found: dict[str, Any] = {
            "unit": ENERGY_UNIT,
            "charge": _rounded(self.total(charge, ENERGY_UNIT)) if charge else None,
            "discharge": (
                _rounded(self.total(discharge, ENERGY_UNIT)) if discharge else None
            ),
            "state_of_charge": [],
        }

        for name, statistic_id in meters.state_of_charge:
            answer = self._answers.get(statistic_id)
            if answer is None or (answer.low is None and answer.high is None):
                self.notes.append(
                    f"{statistic_id} has no long-term statistics for this "
                    "period, so there is no state of charge to give."
                )
                continue

            found["state_of_charge"].append(
                {
                    "battery": name,
                    "statistic_id": statistic_id,
                    "unit": answer.unit,
                    "min": _rounded(answer.low),
                    "max": _rounded(answer.high),
                }
            )

        return found

    def usage(self, statistic_ids: list[str], unit: str) -> dict[str, Any] | None:
        """Return the gas or water used, when the dashboard has a meter for it."""
        if not statistic_ids:
            return None

        # Gas comes in energy or in volume, and the meter says which.
        units = {
            answer.unit
            for statistic_id in statistic_ids
            if (answer := self._answers.get(statistic_id)) is not None
        }
        if len(units) == 1 and None not in units:
            unit = next(iter(units))

        return {"usage": _rounded(self.total(statistic_ids, unit)), "unit": unit}

    def devices(
        self, consumption: float | None, limit: int
    ) -> tuple[list[dict[str, Any]], float | None, float | None]:
        """Return the top consumers, what they add up to, and what is untracked.

        A device inside another one, by `included_in`, is counted in that
        one already. Only the outermost ones are added up, the way the
        dashboard takes the inner ones out of the outer ones.
        """
        devices = self._meters.devices
        statistic_ids = {device["stat_consumption"] for device in devices}

        rows: list[dict[str, Any]] = []
        outermost_total: float | None = None
        for device in devices:
            statistic_id = device["stat_consumption"]
            value = self.change(statistic_id, ENERGY_UNIT)
            if value is None:
                continue

            included_in = device.get("included_in_stat")
            if included_in not in statistic_ids:
                outermost_total = (outermost_total or 0.0) + value
                included_in = None

            rows.append(
                {
                    "statistic_id": statistic_id,
                    "name": self._name(device),
                    "consumption": _rounded(value),
                    "share_percent": (
                        round(value / consumption * 100, 1) if consumption else None
                    ),
                    "included_in": included_in,
                }
            )

        rows.sort(key=lambda row: row["consumption"] or 0.0, reverse=True)

        untracked = None
        if consumption is not None and devices:
            untracked = consumption - (outermost_total or 0.0)
            if untracked < 0:
                self.notes.append(
                    "The individual devices add up to more than the house "
                    "used. Energy may be counted twice: a device inside "
                    "another one without included_in, or a meter of the "
                    "house among the devices."
                )

        return rows[:limit], _rounded(outermost_total), _rounded(untracked)

    def _name(self, device: Mapping[str, Any]) -> str:
        """Return the name a device goes by on the dashboard."""
        if name := device.get("name"):
            return name
        statistic_id = device["stat_consumption"]
        if (state := self._hass.states.get(statistic_id)) is not None:
            return state.name
        return statistic_id

    def cost(self, cost_sensors: Mapping[str, str]) -> dict[str, Any] | None:
        """Return the cost per meter, the way the dashboard reads it.

        A meter's cost is the statistic set for it, or else the cost sensor
        the energy integration made from its price. The dashboard never
        multiplies a price itself, and neither does this: without one of
        those, there is no cost, and a note says why.
        """
        found: dict[str, Any] = {}
        currency: str | None = None

        if not cost_statistics(self._meters, cost_sensors) and not any(
            settings.get("entity_energy_price") or settings.get("number_energy_price")
            for _what, _statistic_id, settings in self._meters.priced
        ):
            self.notes.append(
                "No prices or costs are set on the energy dashboard, so there "
                "is no cost to give."
            )
            return None

        for what, statistic_id, settings in self._meters.priced:
            cost_statistic = settings.get("stat_cost") or cost_sensors.get(statistic_id)
            if cost_statistic is None:
                self.notes.append(_no_cost(what, statistic_id, settings))
                continue

            answer = self._answers.get(cost_statistic)
            if answer is None or answer.change is None:
                self.notes.append(
                    f"The cost of {statistic_id} is in {cost_statistic}, which "
                    "has no long-term statistics for this period, so its cost "
                    "is left out."
                )
                continue

            currency = currency or answer.unit
            found[what] = found.get(what, 0.0) + answer.change

        if not found:
            return None

        total = (
            found.get("grid_import", 0.0)
            - found.get("grid_export", 0.0)
            + found.get("gas", 0.0)
            + found.get("water", 0.0)
        )
        return {
            "currency": currency or self._hass.config.currency,
            **{what: round(amount, 2) for what, amount in found.items()},
            "total": round(total, 2),
        }


def cost_statistics(
    meters: Meters, cost_sensors: Mapping[str, str]
) -> dict[str, set[str]]:
    """Return the cost statistics to read, for the meters that have one."""
    return {
        cost_statistic: {"change"}
        for _what, statistic_id, settings in meters.priced
        if (
            cost_statistic := settings.get("stat_cost")
            or cost_sensors.get(statistic_id)
        )
    }


def cost_sensors_of(hass: HomeAssistant) -> Mapping[str, str]:
    """Return the cost sensors the energy integration made, by energy statistic.

    Kept by the energy integration for the dashboard, which asks for them
    over the websocket as `energy/info`. There is no other way to them.
    """
    return hass.data.get(ENERGY_DOMAIN, {}).get("cost_sensors", {})


def _no_cost(what: str, statistic_id: str, settings: Mapping[str, Any]) -> str:
    """Return why a meter has no cost."""
    if settings.get("entity_energy_price") or settings.get("number_energy_price"):
        return (
            f"{statistic_id} has a price on the energy dashboard, but no cost "
            "sensor: the energy integration only makes one for an entity, "
            "not for statistics an integration imports. Its cost is left out."
        )
    if what == "grid_export":
        return f"{statistic_id} has no compensation set on the energy dashboard."
    return f"{statistic_id} has no price or cost set on the energy dashboard."


def _rounded(value: float | None) -> float | None:
    """Return a number the way it is worth reading, three decimals."""
    return None if value is None else round(value, 3)
