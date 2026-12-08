"""Spook - Your homie. A plan for the energy dashboard, shown before it is done.

The energy guide says: show the person the plan first, each device with the
sensor that goes on, measured or estimated, and what it is part of. Then do
it in one go. This works that plan out, without changing anything, and does
it once the person agreed. The plan is worked out again when it is done, and
a confirm token, a fingerprint of the plan, says whether it is still the
plan the person saw.

Each sensor asked for is one device on the plan. PowerCalc goes first,
always: a device with an energy sensor of PowerCalc gets that one, in place
of the sensor asked for. A device with only PowerCalc's power gets the
advice to turn its energy sensor on, never an integral helper: PowerCalc
makes its own. Without PowerCalc, a power sensor gets an energy sensor made
from it, an integral helper, unless it has one, and an energy sensor goes
on as it is.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.const import ATTR_DEVICE_CLASS
from homeassistant.helpers.llm import ToolResult

from .dashboard_tools import fingerprint
from .energy_tools import (
    async_add,
    async_check,
    async_make_integral,
    async_preferences,
    counted_already,
    counted_twice,
    default_name,
    energy_sensors_on_device,
    estimate_next_to_meter,
    integral_helpers,
    is_estimate,
    is_powercalc,
    lookup_sensor,
    made_from_powercalc,
    names_taken,
    new_item,
    on_dashboard,
    place_words,
    power_counted_elsewhere,
    power_refusal,
    power_sensor_of,
    powercalc_energy_off,
    powercalc_goes_first,
    powercalc_not_taken,
    powercalc_pick,
    powercalc_source_of,
    sensor_refusal,
    unique_name,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant, State
    from homeassistant.util.json import JsonObjectType

_PLACE: Final = "device"

MEASURED: Final = "measured"
INTEGRAL: Final = "integral"
ESTIMATE: Final = "estimate"
# PowerCalc's energy that is no estimate of its own: from a power sensor
# that measures, or a group of other sensors. Not measured all the same.
POWERCALC: Final = "powercalc"

WILL_ADD: Final = "will_add"
ADDED: Final = "added"
ALREADY: Final = "already_on_dashboard"
SKIPPED: Final = "skipped"
FAILED: Final = "failed"

#: Why a confirm is refused: the plan is not the one the person saw.
NOT_WHAT_WAS_SHOWN: Final = (
    "This is not the plan the confirm token is of: a sensor, a device on the "
    "energy dashboard or an energy sensor changed since, or the token is of "
    "another plan. Nothing was changed. Ask again without confirm, show the "
    "person that plan, and confirm with its token."
)


@dataclass(slots=True)
class Planned:  # pylint: disable=too-many-instance-attributes
    """One device on the plan: the sensor that goes on, and how."""

    #: The sensor asked for.
    entity_id: str
    status: str = WILL_ADD
    #: measured, integral, estimate or powercalc.
    kind: str | None = None
    power_entity_id: str | None = None
    #: The energy sensor that goes on, None while it is still to be made.
    energy_entity_id: str | None = None
    #: The name of the energy sensor to make, when one is made.
    make: str | None = None
    #: The individual device it is part of, as asked.
    included_in: str | None = None
    #: The name set on the dashboard, None for the name of its sensor.
    name: str | None = None
    #: The name the dashboard shows.
    shows: str | None = None
    reason: str | None = None
    warnings: list[str] = field(default_factory=list)
    made: bool = False

    def skip(self, reason: str) -> None:
        """Take it off the plan, saying why."""
        self.status = SKIPPED
        self.reason = reason

    def own_ids(self) -> set[str]:
        """Return the sensors that name this device on the plan."""
        return {
            entity_id
            for entity_id in (
                self.entity_id,
                self.power_entity_id,
                self.energy_entity_id,
            )
            if entity_id
        }

    def fingerprinted(self) -> list[Any]:
        """Return what the confirm token covers of it.

        Not the warnings: a sensor made minutes ago gets its statistics in
        between, and that changes nothing of the plan.
        """
        return [
            self.entity_id,
            self.status,
            self.kind,
            self.power_entity_id,
            self.energy_entity_id,
            self.make,
            self.included_in,
            self.name,
        ]

    def as_dict(self) -> JsonObjectType:
        """Return it the way the tool hands it over."""
        row: dict[str, Any] = {
            "entity_id": self.entity_id,
            "status": self.status,
            "kind": self.kind,
            "power_entity_id": self.power_entity_id,
            "energy_entity_id": self.energy_entity_id,
            "included_in": self.included_in,
            "name": self.shows,
        }
        if self.make is not None:
            row["energy_sensor_to_make"] = self.make
        row["energy_sensor_made"] = self.made
        if self.reason is not None:
            row["reason"] = self.reason
        if self.warnings:
            row["warnings"] = self.warnings
        return row


@dataclass(slots=True)
class Plan:
    """What the energy dashboard gets, device by device."""

    rows: list[Planned]
    #: The individual devices on the dashboard as the plan was worked out.
    listed: frozenset[str] = frozenset()

    def token(self) -> str:
        """Return the confirm token: the plan, in short."""
        return fingerprint([row.fingerprinted() for row in self.rows])

    def adding(self) -> list[Planned]:
        """Return the devices that go on."""
        return [row for row in self.rows if row.status == WILL_ADD]


def _power(
    hass: HomeAssistant,
    row: Planned,
    state: State,
    helpers: Mapping[str, list[str]],
    preferences: Mapping[str, Any],
) -> None:
    """Plan a power sensor: the energy sensor made from it, or one to make."""
    row.kind = INTEGRAL
    row.power_entity_id = state.entity_id
    dashboard = on_dashboard(preferences)

    # PowerCalc goes first: its energy sensor, or the advice to turn it on.
    # Not when an energy sensor made from this one is on the dashboard
    # already: that one stays, and is said. And not when this power sensor
    # is counted on the dashboard already, unless with PowerCalc's energy.
    made = helpers.get(state.entity_id) or []
    if not any(helper in dashboard for helper in made):
        pick = powercalc_pick(hass, state.entity_id, helpers=helpers)
        if (counted := counted_already(state.entity_id, dashboard)) is not None and (
            pick is None or pick.energy not in dashboard
        ):
            row.skip(counted)
            return
        if _powercalc_first(hass, row, state.entity_id, helpers):
            row.power_entity_id = state.entity_id
            return

    if made:
        # More than one can be made from it. The one on the dashboard, if any.
        made = sorted(made, key=lambda helper: helper not in dashboard)
        row.energy_entity_id = made[0]
        if made[0] in dashboard:
            return
        if (
            counted := power_counted_elsewhere(preferences, state.entity_id, made)
        ) is not None:
            row.skip(f"{made[0]} is not added. {counted}")
            return

    if (counted := counted_already(state.entity_id, dashboard)) is not None:
        row.skip(counted)
        return

    # A device that measures its own energy: that one goes on instead.
    if own := energy_sensors_on_device(hass, state.entity_id):
        row.skip(
            f"Its device measures energy itself, with {', '.join(own)}. That "
            "one belongs on the energy dashboard: ask for it in place of this "
            "power sensor. If it measures something else, "
            "spook__create_energy_sensor makes one anyway."
        )
        return

    if row.energy_entity_id is None:
        row.make = default_name(state)


def _powercalc_first(
    hass: HomeAssistant, row: Planned, entity_id: str, helpers: Mapping[str, list[str]]
) -> bool:
    """Plan what PowerCalc has for the device of the sensor, if it has any.

    The pick spook__energy_gaps makes too: its energy sensor, in place of
    the one asked. One the dashboard would not take: said, nothing made
    around it. Its power alone: the advice to turn its energy sensor on,
    rather than an integral helper.
    """
    if (pick := powercalc_pick(hass, entity_id, helpers=helpers)) is None:
        return False

    if pick.energy is not None:
        _energy(hass, row, pick.energy, helpers)
        if pick.energy != row.entity_id:
            row.warnings.append(
                f"PowerCalc has an energy sensor for this device, {pick.energy}, "
                f"and that one goes on in place of {row.entity_id}: PowerCalc "
                "goes first."
            )
    elif pick.not_taken:
        row.skip(powercalc_not_taken(pick.not_taken))
    else:
        row.skip(powercalc_energy_off(str(pick.power)))
    return True


def _energy(
    hass: HomeAssistant, row: Planned, entity_id: str, helpers: Mapping[str, list[str]]
) -> None:
    """Plan an energy sensor: it goes on as it is."""
    row.energy_entity_id = entity_id
    row.power_entity_id = power_sensor_of(hass, entity_id, helpers=helpers)
    if is_estimate(hass, entity_id):
        row.kind = ESTIMATE
    elif is_powercalc(hass, entity_id):
        row.kind = POWERCALC
    elif row.power_entity_id is not None:
        row.kind = INTEGRAL
    elif made_from_powercalc(hass, entity_id, helpers=helpers):
        # A utility meter of PowerCalc's energy counts what PowerCalc counts.
        row.kind = POWERCALC
    else:
        row.kind = MEASURED


def _plan_energy(
    hass: HomeAssistant,
    row: Planned,
    entity_id: str,
    preferences: Mapping[str, Any],
    helpers: Mapping[str, list[str]],
) -> None:
    """Plan an energy sensor asked for, as it is, or PowerCalc's pick in its place.

    PowerCalc's pick replaces one of PowerCalc's own, and a helper counting
    from PowerCalc, like an integral of its power or a utility meter of its
    energy: those count what PowerCalc counts. Such a helper without a pick,
    while PowerCalc is down, is skipped rather than called a meter. Another
    meter of the device goes on as asked, with a warning: it can count what
    PowerCalc does not. One on the dashboard already stays what it is.
    """
    if entity_id not in on_dashboard(preferences):
        source = powercalc_source_of(hass, entity_id, helpers=helpers)
        if (is_powercalc(hass, entity_id) or source is not None) and _powercalc_first(
            hass, row, entity_id, helpers
        ):
            return
        if source is not None:
            row.skip(
                f"{entity_id} counts from {source}, a sensor of PowerCalc, and "
                "PowerCalc has nothing for the energy dashboard right now: "
                f"{source} may be down. PowerCalc's own energy sensor goes on, "
                "not a helper of it. Ask again once PowerCalc is back."
            )
            return

    _energy(hass, row, entity_id, helpers)
    if (pick := powercalc_goes_first(hass, entity_id, helpers=helpers)) is not None:
        row.warnings.append(pick)


def _plan_sensor(
    hass: HomeAssistant,
    entity_id: str,
    helpers: Mapping[str, list[str]],
    preferences: Mapping[str, Any],
) -> Planned:
    """Return how one sensor goes on, or why it does not."""
    row = Planned(entity_id=entity_id)
    if isinstance(state := lookup_sensor(hass, entity_id), ToolResult):
        row.skip(str(state.data["error"]))
        return row
    row.entity_id = state.entity_id

    if state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.POWER:
        if (refusal := power_refusal(state)) is not None:
            row.skip(refusal)
            return row
        _power(hass, row, state, helpers, preferences)
    elif (refusal := sensor_refusal(state, _PLACE)) is not None:
        row.skip(refusal)
        return row
    else:
        _plan_energy(hass, row, state.entity_id, preferences, helpers)

    if row.status == WILL_ADD and row.energy_entity_id is not None:
        _on_dashboard_or_twice(hass, row, preferences, helpers)
    return row


def _on_dashboard_or_twice(
    hass: HomeAssistant,
    row: Planned,
    preferences: Mapping[str, Any],
    helpers: Mapping[str, list[str]],
) -> None:
    """Take an energy sensor off the plan that is on the dashboard, or counts twice."""
    energy_entity_id = str(row.energy_entity_id)
    if places := on_dashboard(preferences).get(energy_entity_id):
        if _PLACE in places:
            row.status = ALREADY
            return
        where = " and ".join(sorted(place_words(place) for place in places))
        row.skip(
            f"{energy_entity_id} is on the energy dashboard already, as "
            f"{where}. Adding it as an individual device too would count the "
            "same energy twice."
        )
        return

    if (
        twice := counted_twice(hass, preferences, energy_entity_id, helpers=helpers)
    ) is not None:
        row.skip(f"{energy_entity_id} is not added. {twice}")
        return

    if (
        estimate := estimate_next_to_meter(hass, preferences, energy_entity_id)
    ) is not None:
        row.warnings.append(estimate)


def _settings(
    rows: list[Planned],
    settings: Iterable[Mapping[str, Any]],
    aliases: Mapping[str, Planned],
) -> None:
    """Give the devices the names and the upstream devices asked for them.

    A sensor that went off the plan because another one puts the same
    energy sensor on is that same device, so its settings go to that one.
    Two different answers for one device are no answer: it goes off too.
    Not a device on the dashboard already: it keeps what it has there, so
    two answers change nothing, and it stays there for what is part of it.
    """
    by_id = {row.entity_id: row for row in rows} | dict(aliases)
    given: dict[tuple[str, str], str] = {}
    for setting in settings:
        row = by_id.get(str(setting["entity_id"]).strip().lower())
        if row is None:
            continue

        for field_name, value in (
            ("name", (setting.get("name") or "").strip()),
            ("included_in", (setting.get("included_in") or "").strip().lower()),
        ):
            if not value:
                continue

            first = given.setdefault((row.entity_id, field_name), value)
            if first != value and row.status == ALREADY:
                continue
            if first != value and row.status == WILL_ADD:
                row.skip(
                    f"It was given two {field_name} settings, {first} and "
                    f"{value}, as {row.entity_id} and as a sensor that stands "
                    "for it. Give it one."
                )
                continue
            setattr(row, field_name, value)


def _resolve(row: Planned, rows: list[Planned]) -> Planned | None:
    """Return the device on the plan this one is part of, if it is one."""
    return next(
        (
            other
            for other in rows
            if other is not row
            and other.status == WILL_ADD
            and row.included_in in other.own_ids()
        ),
        None,
    )


def _listed(preferences: Mapping[str, Any]) -> frozenset[str]:
    """Return the energy sensors on the dashboard as individual devices."""
    return frozenset(
        str(device.get("stat_consumption"))
        for device in preferences.get("device_consumption") or []
    )


def _named_as_listed(row: Planned, rows: list[Planned]) -> None:
    """Name the upstream device by its energy sensor, when it is on the dashboard.

    Asked for too, its power sensor stands for it, the way it does for a
    device that goes on with this plan.
    """
    listed = next(
        (
            other
            for other in rows
            if other is not row
            and other.status == ALREADY
            and row.included_in in other.own_ids()
        ),
        None,
    )
    if listed is not None:
        row.included_in = listed.energy_entity_id


def _check_upstream(rows: list[Planned], listed: frozenset[str]) -> None:
    """Take a device off the plan whose upstream device is not there.

    The upstream device is on the dashboard as an individual device, or
    goes on with this plan. Not the device itself, and not a device that
    is part of it: that counts its energy over and over.
    """
    for row in rows:
        if row.status not in (WILL_ADD, ALREADY) or row.included_in is None:
            continue
        if row.status == ALREADY:
            row.warnings.append(
                "It is on the energy dashboard already, and keeps what it has "
                "there. spook__add_to_energy changes its name or what it is "
                "part of."
            )
            continue
        if row.included_in in row.own_ids():
            row.skip(f"It cannot be part of itself: included_in is {row.included_in}.")
            continue
        _named_as_listed(row, rows)
        if row.included_in not in listed and _resolve(row, rows) is None:
            row.skip(
                f"{row.included_in} is not on the energy dashboard as an "
                "individual device, and is not on this plan either. Put that "
                "one on first, or on the same plan."
            )

    # A loop among the new ones: each part of the next, and the last part of
    # the first. Found for all of them before any is taken off, or taking
    # off the first would hide the loop from the rest.
    in_loop = []
    for row in rows:
        seen: list[Planned] = [row]
        upstream = _resolve(row, rows) if row.status == WILL_ADD else None
        while upstream is not None and upstream not in seen:
            seen.append(upstream)
            upstream = _resolve(upstream, rows)
        if upstream is row:
            in_loop.append(row)

    for row in in_loop:
        row.skip(
            f"It would be part of {row.included_in}, which is part of it: "
            "a device that is part of itself counts its energy over and over."
        )

    # And the ones part of a device that is off the plan now.
    _orphans(rows, listed)


def _names(
    hass: HomeAssistant, rows: list[Planned], preferences: Mapping[str, Any]
) -> None:
    """Give each new device the name the dashboard shows, unique where it can."""
    taken = names_taken(hass, preferences, _PLACE)
    for row in rows:
        if row.status != WILL_ADD:
            continue
        if row.name is not None:
            if row.name.casefold() in taken:
                row.warnings.append(
                    f"The energy dashboard shows {row.name!r} for "
                    f"{taken[row.name.casefold()]} already, so two devices "
                    "look the same."
                )
            row.shows = row.name
        else:
            energy = hass.states.get(row.energy_entity_id or "")
            default = row.make or (energy.name if energy else row.entity_id)
            row.name, not_unique = unique_name(
                hass, default, row.energy_entity_id or row.entity_id, taken
            )
            if not_unique is not None:
                row.warnings.append(not_unique)
            row.shows = row.name or default
        taken[row.shows.casefold()] = row.energy_entity_id or row.entity_id


def _plan_sensors(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    helpers: Mapping[str, list[str]],
    preferences: Mapping[str, Any],
) -> tuple[list[Planned], dict[str, Planned]]:
    """Plan each sensor asked for, each device once.

    With the sensors taken off for being a device on the plan already, and
    the one that puts it on instead.
    """
    rows: list[Planned] = []
    seen: set[str] = set()
    # A power sensor and the energy sensor made from it put the same energy
    # sensor on: asked for both, it goes on once.
    going_on: dict[str, Planned] = {}
    # The same for two energy sensors made from one power sensor.
    made_from: dict[str, Planned] = {}
    # The sensors taken off for that, and the one that puts it on instead.
    aliases: dict[str, Planned] = {}
    for entity_id in entity_ids:
        row = _plan_sensor(hass, entity_id.strip().lower(), helpers, preferences)
        if row.entity_id in seen:
            continue
        seen.add(row.entity_id)
        rows.append(row)

        if row.status != WILL_ADD or row.energy_entity_id is None:
            continue
        if (first := going_on.get(row.energy_entity_id)) is not None:
            row.skip(
                f"{row.energy_entity_id} goes on for {first.entity_id} already, "
                "and once is enough: twice would count the same energy twice. "
                "Its settings go to that one."
            )
            aliases[row.entity_id] = first
            continue

        # Two energy sensors made from one power sensor count the same energy.
        if (
            row.kind == INTEGRAL
            and (first := made_from.get(str(row.power_entity_id))) is not None
        ):
            row.skip(
                f"{row.energy_entity_id} is made from {row.power_entity_id}, "
                f"and so is {first.energy_entity_id}, which goes on for "
                f"{first.entity_id} already: both would count the same energy. "
                "Its settings go to that one."
            )
            aliases[row.entity_id] = first
            continue
        going_on[row.energy_entity_id] = row
        if row.kind == INTEGRAL:
            made_from[str(row.power_entity_id)] = row

    return rows, aliases


async def async_plan(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    settings: Iterable[Mapping[str, Any]] = (),
) -> Plan:
    """Work out what the energy dashboard gets for these sensors. Changes nothing.

    With the energy dashboard's own check of the energy sensors there are,
    so the plan only holds what it takes.
    """
    helpers = integral_helpers(hass)
    preferences = await async_preferences(hass)
    rows, aliases = _plan_sensors(hass, entity_ids, helpers, preferences)

    existing = [
        str(row.energy_entity_id)
        for row in rows
        if row.status == WILL_ADD and row.energy_entity_id is not None
    ]
    if existing:
        checked = await async_check(hass, existing, _PLACE)
        for row in rows:
            if row.status != WILL_ADD or row.energy_entity_id not in checked:
                continue
            result = checked[str(row.energy_entity_id)]
            if result.reasons:
                row.skip(
                    f"The energy dashboard does not take {row.energy_entity_id}: "
                    f"{'; and '.join(result.reasons)}."
                )
            else:
                row.warnings.extend(result.warnings)

    # The recorder was asked in between: read what is on the dashboard again.
    preferences = await async_preferences(hass)
    listed = _listed(preferences)
    _settings(rows, settings, aliases)
    _check_upstream(rows, listed)
    _names(hass, rows, preferences)
    return Plan(rows, listed)


def _orphans(rows: list[Planned], listed: frozenset[str]) -> None:
    """Take devices off whose upstream device did not go on after all.

    Not when that one is on the dashboard already: asked for and taken off
    the plan, like when it is unavailable now, it stays there all the same.
    """
    changed = True
    while changed:
        changed = False
        for row in rows:
            if (
                row.status != WILL_ADD
                or row.included_in is None
                or row.included_in in listed
            ):
                continue
            upstream = next(
                (other for other in rows if row.included_in in other.own_ids()),
                None,
            )
            if upstream is not None and upstream.status not in (WILL_ADD, ALREADY):
                row.skip(
                    f"It is part of {row.included_in}, which did not go on the "
                    "energy dashboard: see that one."
                )
                changed = True


async def _async_make(hass: HomeAssistant, plan: Plan) -> None:
    """Make the energy sensors the plan makes, one by one."""
    for row in plan.adding():
        if row.make is None:
            continue

        # Read again: making the one before took a while, and a sensor that
        # went unavailable since has no unit to make energy from.
        state = lookup_sensor(hass, str(row.power_entity_id))
        if isinstance(state, ToolResult):
            row.status = FAILED
            row.reason = f"{state.data['error']} Nothing was made for it."
            continue
        if (refusal := power_refusal(state)) is not None:
            row.status = FAILED
            row.reason = f"{refusal} Nothing was made for it."
            continue

        made = await async_make_integral(hass, state, row.make)
        if isinstance(made, ToolResult):
            row.status = FAILED
            row.reason = str(made.data["error"])
            continue

        row.energy_entity_id = made
        row.made = True


async def _async_check_made(hass: HomeAssistant, plan: Plan) -> None:
    """Run the energy dashboard's own check on the energy sensors made just now."""
    made = [row for row in plan.adding() if row.made]
    if not made:
        return

    checked = await async_check(
        hass, [str(row.energy_entity_id) for row in made], _PLACE
    )
    for row in made:
        result = checked[str(row.energy_entity_id)]
        if result.reasons:
            row.skip(
                f"The energy dashboard does not take {row.energy_entity_id}: "
                f"{'; and '.join(result.reasons)}."
            )
        else:
            row.warnings.extend(result.warnings)


def _item(row: Planned, rows: list[Planned]) -> dict[str, Any]:
    """Return what goes in the energy settings for a device on the plan."""
    item = new_item(str(row.energy_entity_id), _PLACE, row.name, row.power_entity_id)
    if row.included_in is not None:
        # A power sensor on the plan stands for the energy sensor made from it.
        upstream = _resolve(row, rows)
        item["included_in_stat"] = (
            upstream.energy_entity_id if upstream is not None else row.included_in
        )
    return item


async def async_carry_out(hass: HomeAssistant, plan: Plan) -> None:
    """Do what the plan says: make the energy sensors, then add them in one go.

    Each row says how it went. Energy sensors made just now have no value
    or statistics for a few minutes. They go on all the same, and the
    energy settings warn about them until then.
    """
    await _async_make(hass, plan)
    await _async_check_made(hass, plan)
    _orphans(plan.rows, plan.listed)

    if not (adding := plan.adding()):
        return

    refusal = await async_add(hass, _PLACE, [_item(row, plan.rows) for row in adding])
    for row in adding:
        if refusal is None:
            row.status = ADDED
        else:
            row.status = FAILED
            row.reason = refusal
