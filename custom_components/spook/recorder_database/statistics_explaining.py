"""Spook - Your homie. What explains a jump in a meter, before it is undone.

A jump in the grid meter is often real: the car charged 12 kWh in an hour.
Undoing that throws away what was used, for good. So each jump is put next
to what else counted in the same hours: the devices on the energy dashboard
and the other meters of the house. When one of those counted it too, the
jump is explained. Only a jump nothing explains, and that looks like a
reset or a misread, gets undo_jump suggested.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.recorder.statistics import (
    get_metadata,
    statistics_during_period,
)
from homeassistant.components.sensor import (
    SensorEntityCapabilityAttribute,
    SensorStateClass,
)
from homeassistant.helpers import entity_registry as er

from ..energy_dashboard.core_format import DEVICE_LISTS
from ..energy_dashboard.tools import DEVICE_PLACES, on_dashboard, shown_name
from ..ui_helpers.sources import async_helper_sources

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant

#: What a jump is, once put next to what else counted then.
EXPLAINED: Final = "explained"
LOOKS_LIKE_A_GLITCH: Final = "looks_like_a_glitch"
UNCLEAR: Final = "unclear"
WITHIN_TYPICAL: Final = "within_typical"

#: How many times a typical hour an hour can be and still be an ordinary
#: busy one, with nothing to fix.
_BUSY_HOUR: Final = 3

#: How much of what a jump is above typical one other meter has to have
#: counted to explain it, or the devices on the dashboard between them.
_EXPLAINS: Final = 0.5

#: How much of it a meter has to have counted to be named at all.
_TAKES_PART: Final = 0.1

#: How many of the meters that took part are named, biggest first.
_NAMED_AT_MOST: Final = 5

#: How much of a jump one five minutes holds for it to be a single misread
#: rather than something running: nothing in a home uses an hour's worth
#: in five minutes.
_ALL_AT_ONCE: Final = 0.9

#: How many times the typical change a jump that came all at once has to
#: be. A kettle can do most of a quiet hour in five minutes.
_FAR_FROM_TYPICAL: Final = 10

#: How close a drop and a leap have to be in size, and in time, to be a
#: meter that fell back and came back.
_SAME_SIZE: Final = 0.1
_BACK_WITHIN: Final = timedelta(days=1)

_HOUR: Final = timedelta(hours=1)

#: The places on the dashboard that make, store or bring energy in: their
#: meters move with the grid meter by what they are, and explain nothing.
_SOURCE_PLACES: Final = frozenset({"grid", "solar", "battery", "gas", "water"})

#: What each place on the dashboard counts. Heat and gas can be in kWh too,
#: so the unit alone does not keep them apart from electricity.
_RESOURCES_OF_PLACES: Final = {
    "grid": "electricity",
    "solar": "electricity",
    "battery": "electricity",
    "home": "electricity",
    "device": "electricity",
    "gas": "gas",
    "gas_device": "gas",
    "water": "water",
    "water_device": "water",
    "heat": "heat",
    "heat_device": "heat",
}


@dataclass(frozen=True, slots=True)
class Window:
    """The hours one jump covers, from the first to the end of its own."""

    start: datetime
    end: datetime


def window_of(jump: Mapping[str, Any]) -> Window:
    """Return the hours a jump covers: its own, and those missing before it."""
    end = datetime.fromisoformat(jump["start"]) + _HOUR
    return Window(end - _HOUR * jump.get("hours_covered", 1), end)


def read_alongside(
    hass: HomeAssistant,
    meter: str,
    statistic: Mapping[str, Any],
    windows: list[Window],
) -> dict[str, Any]:
    """Return what every other meter like this one counted in each window.

    In the recorder. Each meter of the same kind, by its sum, in the unit
    the jumps are in. Per window, by statistic ID, what it counted then.
    """
    unit_class = statistic["unit_class"]
    others = {
        statistic_id: metadata
        for statistic_id, (_, metadata) in get_metadata(
            hass, statistic_type="sum"
        ).items()
        if statistic_id != meter
        and metadata["unit_class"] == unit_class
        # Without a unit class nothing converts: only the very same unit.
        and (
            unit_class is not None
            or metadata["unit_of_measurement"] == statistic["statistic_unit"]
        )
    }
    if not others:
        return {"sources": {}, "counted": [{} for _ in windows]}

    units = {unit_class: statistic["unit"]} if unit_class is not None else None
    counted: list[dict[str, float]] = []
    for window in windows:
        before = window.start - _HOUR
        rows = statistics_during_period(
            hass, before, window.end, set(others), "hour", units, {"sum"}
        )
        counted.append(
            {
                statistic_id: change
                for statistic_id, found in rows.items()
                if (change := _counted_in(found, before)) is not None
            }
        )

    return {
        "sources": {
            statistic_id: metadata["source"]
            for statistic_id, metadata in others.items()
        },
        "counted": counted,
    }


def _counted_in(rows: list[Any], before: datetime) -> float | None:
    """Return what a meter counted after the hour before a window, None if unknown.

    From the sum of that hour on. Not Home Assistant's own change of the
    first row: that reaches back to whatever row came before, which can be
    days earlier, or to nothing, for a meter that started in the window.
    Then it counts more than the window, and explains a jump it had no
    part in.
    """
    sums = [row.get("sum") for row in rows]
    if (
        len(rows) < 2  # noqa: PLR2004
        or rows[0]["start"] != before.timestamp()
        or None in sums
    ):
        return None
    return sums[-1] - sums[0]


@dataclass(frozen=True, slots=True)
class _Other:
    """Another meter a jump is put next to."""

    statistic_id: str
    name: str
    #: An individual device on the energy dashboard, not inside another one.
    top_device: bool
    on_dashboard: bool


def _resources(places: Iterable[str]) -> set[str]:
    """Return what the meters in these places on the dashboard count."""
    return {
        _RESOURCES_OF_PLACES[place] for place in places if place in _RESOURCES_OF_PLACES
    }


def _counting_else(meter: str, preferences: Mapping[str, Any]) -> set[str]:
    """Return the meters on the dashboard that count what this one does not.

    Only of a meter on the dashboard: one off it can count anything. Heat
    on its own supply, in kWh like electricity, explains no grid jump.
    """
    found = on_dashboard(preferences)
    resources = _resources(found.get(meter, ()))
    if len(resources) != 1:
        return set()

    return {
        statistic_id
        for statistic_id, places in found.items()
        if (counts := _resources(places)) and not counts & resources
    }


def _devices(
    hass: HomeAssistant, meter: str, preferences: Mapping[str, Any]
) -> dict[str, _Other]:
    """Return the individual devices on the energy dashboard, by statistic ID.

    One inside the meter itself is a top one: the meter is what is
    explained, so it is not compared with.
    """
    # A meter on the dashboard is compared with the devices of what it
    # counts only: a heat pump on its own supply is no electrical load.
    resources = _resources(on_dashboard(preferences).get(meter, ()))
    items = [
        item
        for key, resource in DEVICE_LISTS.items()
        if len(resources) != 1 or resource in resources
        # Gas devices only since Home Assistant 2026.12, heat since 2027.1.
        for item in preferences.get(key) or []
    ]

    devices: dict[str, _Other] = {}
    on_it = {item.get("stat_consumption") for item in items} - {meter}
    for item in items:
        if not isinstance(statistic_id := item.get("stat_consumption"), str):
            continue
        devices[statistic_id] = _Other(
            statistic_id,
            shown_name(hass, item),
            # One counted inside another is in that one's number already.
            top_device=item.get("included_in_stat") not in on_it,
            on_dashboard=True,
        )
    return devices


def _left_out(
    hass: HomeAssistant, meter: str, preferences: Mapping[str, Any]
) -> set[str]:
    """Return the meters that move with this one by what they are.

    The sources on the dashboard, and every meter of their devices, like
    the inverter of the solar panels. Every other meter of the device of
    this one, like the total next to the tariffs of a P1 meter. A helper
    that counts from this one, like a utility meter of it.
    """
    entity_registry = er.async_get(hass)
    sources = {
        statistic_id
        for statistic_id, places in on_dashboard(preferences).items()
        if places & _SOURCE_PLACES and not places & DEVICE_PLACES
    }

    devices = {
        entry.device_id
        for statistic_id in (*sources, meter)
        if (entry := entity_registry.async_get(statistic_id)) is not None
        and entry.device_id is not None
    }
    left_out = sources | {
        entry.entity_id
        for device_id in devices
        for entry in er.async_entries_for_device(entity_registry, device_id)
    }
    # A heat source is left out too, but not the device it is on: that is
    # often a heat pump, and what it draws is real electrical load.
    left_out |= {
        statistic_id
        for statistic_id, places in on_dashboard(preferences).items()
        if "heat" in places and not places & DEVICE_PLACES
    }

    for config_entry in hass.config_entries.async_entries():
        counts_from = {
            er.async_resolve_entity_id(entity_registry, value)
            for value in async_helper_sources(config_entry)
        }
        if meter in counts_from:
            left_out.update(
                helper.entity_id
                for helper in er.async_entries_for_config_entry(
                    entity_registry, config_entry.entry_id
                )
            )
    return left_out


def _others(
    hass: HomeAssistant,
    meter: str,
    preferences: Mapping[str, Any],
    sources: Mapping[str, str],
) -> dict[str, _Other]:
    """Return the meters a jump is put next to, by statistic ID.

    The devices on the energy dashboard, and every other meter Home
    Assistant keeps statistics of itself. Not one an integration imports,
    like the totals of an energy supplier: those count the grid meter over.
    """
    devices = _devices(hass, meter, preferences)
    # A device on the dashboard always counts, also one that shares its
    # device with a source, like a charger that measures the grid too.
    left_out = (
        _left_out(hass, meter, preferences) | _counting_else(meter, preferences)
    ) - devices.keys()

    others: dict[str, _Other] = {}
    for statistic_id, source in sources.items():
        if statistic_id in left_out:
            continue
        if (device := devices.get(statistic_id)) is not None:
            others[statistic_id] = device
        elif source == "recorder":
            state = hass.states.get(statistic_id)
            others[statistic_id] = _Other(
                statistic_id,
                state.name if state is not None else statistic_id,
                top_device=False,
                on_dashboard=False,
            )
    return others


def _expected(jump: Mapping[str, Any]) -> float:
    """Return what a jump would have been on a typical day."""
    return jump.get(
        "typical_change_over_hours_covered", jump["typical_change_in_window"]
    )


def _came_back(
    jump: Mapping[str, Any], jumps: Iterable[Mapping[str, Any]]
) -> str | None:
    """Return the start of a jump the other way of about the same size, close by."""
    change = jump["change"]
    start = datetime.fromisoformat(jump["start"])
    for other in jumps:
        if other is jump or (other["change"] < 0) == (change < 0):
            continue
        if abs(other["change"] + change) > _SAME_SIZE * abs(change):
            continue
        if abs(datetime.fromisoformat(other["start"]) - start) <= _BACK_WITHIN:
            return other["start"]
    return None


def _glitch(
    jump: Mapping[str, Any],
    jumps: Iterable[Mapping[str, Any]],
    *,
    only_rises: bool = True,
) -> str | None:
    """Return why a jump nothing explains looks like a reset or a misread.

    `only_rises` for a meter that only counts up. One with a state class
    of total can go down for real, like a net meter while the sun shines.
    """
    change = jump["change"]
    if (back := _came_back(jump, jumps)) is not None:
        return (
            f"It goes with the jump at {back}, the other way and about as "
            "big: the meter fell back and came back, or the other way round."
        )

    if change < 0 and only_rises:
        return (
            "The meter went down. A meter that counts what is used only does "
            "that when it reset or misread."
        )

    expected = _expected(jump)
    five_minutes = jump.get("five_minute_change")
    if (
        five_minutes is not None
        and change > 0
        and five_minutes >= _ALL_AT_ONCE * change
        and (expected <= 0 or change >= _FAR_FROM_TYPICAL * expected)
    ):
        return (
            "Almost all of it came in one five minutes, far beyond a typical "
            "hour: a misread or a reset, not something that ran."
        )
    return None


def _within_typical(change: float, expected: float) -> bool:
    """Return whether a change is an ordinary busy hour, the way the meter goes.

    A net meter can go down by the hour as a rule, while the sun shines:
    then an hour that goes down as much is as ordinary.
    """
    if expected < 0:
        return _BUSY_HOUR * expected <= change <= 0
    return 0 <= change <= _BUSY_HOUR * expected


def _explain(
    jump: dict[str, Any],
    jumps: list[dict[str, Any]],
    others: Mapping[str, _Other],
    counted: Mapping[str, float],
    *,
    only_rises: bool,
) -> None:
    """Put one jump next to what else counted then, and say what it is."""
    excess = jump["change"] - _expected(jump)
    took_part = sorted(
        (
            (others[statistic_id], change)
            for statistic_id, change in counted.items()
            if statistic_id in others and excess > 0 and change >= _TAKES_PART * excess
        ),
        key=lambda found: found[1],
        reverse=True,
    )
    if took_part:
        jump["counted_too"] = [
            {
                "statistic_id": other.statistic_id,
                "name": other.name,
                "change": round(change, 6),
                "on_energy_dashboard": other.on_dashboard,
            }
            for other, change in took_part[:_NAMED_AT_MOST]
        ]

    # Every device on the dashboard adds up, also the ones too small to
    # name: six of them can count most of it between them.
    devices = sum(
        change
        for statistic_id, change in counted.items()
        if (other := others.get(statistic_id)) is not None
        and other.top_device
        and change > 0
    )
    biggest = took_part[0][1] if took_part else 0.0
    if excess > 0 and max(devices, biggest) >= _EXPLAINS * excess:
        names = (
            ", ".join(other.name for other, _ in took_part[:_NAMED_AT_MOST])
            or "the devices on the energy dashboard together"
        )
        jump["verdict"] = EXPLAINED
        jump["why"] = (
            f"Explained by {names}: counted most of it in the same hours. "
            "It is real use, not an error. Do not undo it."
        )
        return

    expected = _expected(jump)
    if _within_typical(jump["change"], expected):
        jump["verdict"] = WITHIN_TYPICAL
        jump["why"] = (
            f"At most {_BUSY_HOUR} times a typical hour: a busy hour, or a "
            "quiet one, with nothing to fix."
        )
        return

    if (why := _glitch(jump, jumps, only_rises=only_rises)) is not None:
        jump["verdict"] = LOOKS_LIKE_A_GLITCH
        jump["why"] = f"Nothing else counted it. {why}"
        jump["suggested_adjustment"] = "undo_jump"
        return

    jump["verdict"] = UNCLEAR
    jump["why"] = (
        "Nothing else counted it, but it does not look like a reset or a "
        "misread either: it may be something that is not metered on its "
        "own. Ask the person what ran then before changing anything."
    )


def explain_jumps(
    hass: HomeAssistant,
    meter: str,
    jumps: list[dict[str, Any]],
    preferences: Mapping[str, Any],
    read: Mapping[str, Any] | str,
) -> dict[str, Any]:
    """Say of each jump what it is, and return what they were put next to.

    `read` is what `read_alongside` handed over, or why it could not be
    read: then nothing is told apart, and nothing is suggested.
    """
    if isinstance(read, str):
        for jump in jumps:
            jump["verdict"] = UNCLEAR
            jump["why"] = (
                "Spook could not read what else counted then. Ask the person "
                "what ran then before changing anything."
            )
        return {"compared_with": None, "not_compared_because": read}

    others = _others(hass, meter, preferences, read["sources"])
    # Without a state to tell by, it may be one that goes down for real.
    state = hass.states.get(meter)
    only_rises = (
        state is not None
        and state.attributes.get(SensorEntityCapabilityAttribute.STATE_CLASS)
        == SensorStateClass.TOTAL_INCREASING
    )
    for jump, counted in zip(jumps, read["counted"], strict=True):
        _explain(jump, jumps, others, counted, only_rises=only_rises)

    return {
        "compared_with": {
            "energy_dashboard_devices": sum(
                other.on_dashboard for other in others.values()
            ),
            "other_meters": sum(not other.on_dashboard for other in others.values()),
        }
    }
