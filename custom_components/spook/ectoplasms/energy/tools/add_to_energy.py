"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.energy.data import EnergyManager
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....energy_dashboard.devices import async_add_devices
from ....energy_dashboard.tools import (
    DEVICE_PLACES,
    ENERGY_DOMAIN,
    ENERGY_ENTITY_ID_DESCRIPTION,
    FILLS_IN,
    PLACES,
    Checked,
    async_add,
    async_check,
    async_preferences,
    counted_twice,
    estimate_next_to_meter,
    is_place_on_dashboard,
    lookup_sensor,
    names_taken,
    new_item,
    on_dashboard,
    place_words,
    powercalc_goes_first,
    sensor_refusal,
    unique_name,
)
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext


def _already(
    preferences: Mapping[str, Any], entity_id: str, place: str
) -> ToolResult | None:
    """Return the answer for a sensor on the energy dashboard already, if so.

    In the place asked for, that is the answer, and nothing changes. In
    another place, adding it again would count the same energy twice.
    """
    if is_place_on_dashboard(preferences, entity_id, place):
        return ToolResult(
            data={
                "action": "already_on_dashboard",
                "changed": False,
                "entity_id": entity_id,
                "as": place,
                "note": (
                    f"{entity_id} is on the energy dashboard as "
                    f"{place_words(place)} already. Nothing changed."
                ),
            }
        )

    if places := on_dashboard(preferences).get(entity_id):
        where = " and ".join(sorted(place_words(other) for other in places))
        return error(
            f"{entity_id} is on the energy dashboard already, as {where}. "
            f"Adding it as {place_words(place)} too would count the same "
            "energy twice. Moving it is done in the energy settings, under "
            "Settings > Dashboards > Energy."
        )

    return None


def _misasked(args: Mapping[str, Any], place: str) -> str | None:
    """Return why what is asked does not go together, or None."""
    # Gas devices came with Home Assistant 2026.12. Before that, the energy
    # manager drops a list it does not know without a word.
    if PLACES[place].key not in EnergyManager.default_preferences():
        return (
            "This version of Home Assistant cannot put a sensor on the energy "
            f"dashboard as {place_words(place)}: that came with Home "
            "Assistant 2026.12. Nothing changed on the energy dashboard."
        )

    if "included_in" not in args:
        return None

    if place not in DEVICE_PLACES:
        return (
            "Only an individual device can be part of another one. Leave "
            "'included_in' out for a source."
        )
    if not args["included_in"].strip():
        return (
            "'included_in' is empty. Give the sensor of the individual device "
            "it is part of, or leave it out."
        )
    return None


def _usable_sensor(
    hass: HomeAssistant, entity_id: str, place: str
) -> State | ToolResult:
    """Return the state of the sensor, or why it cannot go in this place."""
    if isinstance(state := lookup_sensor(hass, entity_id), ToolResult):
        return state
    if (refusal := sensor_refusal(state, place)) is not None:
        return error(refusal)
    return state


def _already_or_twice(
    hass: HomeAssistant, preferences: Mapping[str, Any], entity_id: str, place: str
) -> ToolResult | None:
    """Return the answer for a sensor on the dashboard, or counting energy twice."""
    if (answer := _already(preferences, entity_id, place)) is not None:
        return answer
    if (twice := counted_twice(hass, preferences, entity_id)) is not None:
        return error(f"{entity_id} is not added. {twice}")
    return None


def _device_fields(args: Mapping[str, Any], place: str) -> dict[str, str | None]:
    """Return what is asked for an individual device, besides its energy."""
    if place not in DEVICE_PLACES:
        return {}

    fields: dict[str, str | None] = {}
    if name := (args.get("name") or "").strip():
        fields["name"] = name
    if upstream := (args.get("included_in") or "").strip().lower():
        fields["included_in_stat"] = upstream
    return fields


def _with_unique_name(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    preferences: Mapping[str, Any],
    state: State,
    place: str,
    args: dict[str, Any],
    warnings: list[str],
) -> dict[str, Any]:
    """Return what is asked, with a name the dashboard does not show already.

    Without a name, the dashboard shows the sensor's, which may be the name
    of another device on it: the area goes along then. A name given by the
    person stays, with a word when it is taken.
    """
    taken = names_taken(hass, preferences, place)
    if given := (args.get("name") or "").strip():
        if given.casefold() in taken:
            warnings.append(
                f"The energy dashboard shows {given!r} for "
                f"{taken[given.casefold()]} already, so two devices look the same."
            )
        return args

    name, not_unique = unique_name(hass, state.name, state.entity_id, taken)
    if not_unique is not None:
        warnings.append(not_unique)
    if name is None:
        return args
    return {**args, "name": name}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Put one sensor on the energy dashboard."""

    domain = ENERGY_DOMAIN
    name = "spook__add_to_energy"
    group = ToolGroup.ENERGY
    icon = "spook:card-energy-distribution"
    title = "Add a sensor to the energy dashboard"
    description = (
        "Put one sensor on the energy dashboard of Home Assistant, with the "
        "energy dashboard's own checks first. Use it when someone wants to add "
        "or track one appliance, smart plug, solar panels, gas or water meter "
        "on the energy dashboard. For several devices at once, use "
        "spook__energy_setup instead. As an individual device by default: an "
        "energy sensor (kWh) of one appliance, with its power sensor along "
        "when it is made from one. Or the water or gas meter of one appliance, "
        "as an individual water or gas device. Or as a solar source (the "
        "energy the panels made), a gas source or a water source, each a "
        "single meter, with no prices. Not the grid and not a home battery: "
        "those pair meters and carry prices, and are set up by the user under "
        "Settings > Dashboards > Energy. Everything on the dashboard stays as "
        "it is. A sensor that is on it already is told, and not added twice; "
        "as an individual device, it gets the name and the device it is part "
        "of when those are given. A device that is part of another one, like a "
        "heat pump with its own meter inside the house's main meter, says so "
        "with 'included_in'. PowerCalc goes first: another energy sensor of a "
        "device with an energy sensor of PowerCalc is added with a warning "
        "that names PowerCalc's, and so are an estimate by PowerCalc and "
        "another meter of the same device, both on the dashboard: they may "
        "count the same energy. Taking an individual device off again: "
        "spook__remove_energy_device. A power sensor needs an energy sensor "
        "first: spook__create_energy_sensor, or spook__energy_setup for both. "
        "Find candidates with spook__energy_gaps, and check the result with "
        "spook__energy_validate."
    )
    # It adds to the energy settings and keeps what is there. Asked again,
    # it says the sensor is there already.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id", description=ENERGY_ENTITY_ID_DESCRIPTION
            ): str,
            probatio.Optional(
                "as",
                description=(
                    "Where it goes: 'device' for an individual device "
                    "(default), 'water_device' or 'gas_device' for the water "
                    "or gas meter of one appliance, 'solar' for solar "
                    "production, 'gas' or 'water' for the meter of the house."
                ),
                default="device",
            ): probatio.In(list(PLACES)),
            probatio.Optional(
                "name",
                description=(
                    "The name the energy dashboard shows. Leave it out for "
                    "the name of the sensor, or that name with its area when "
                    "another device on the dashboard shows that name already."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "included_in",
                description=(
                    "Only for an individual device: the sensor of the "
                    "individual device it is part of, which measures its "
                    "energy too, like 'sensor.heat_pump_energy' for its "
                    "compressor. That one has to be on the dashboard as an "
                    "individual device of the same kind already. "
                    "spook__energy_gaps suggests one where the registries "
                    "show it."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the sensor the way the energy dashboard does, then add it."""
        place: str = args["as"]
        if (refusal := _misasked(args, place)) is not None:
            return error(refusal)

        # On it as an individual device, it gets what is given for it. Its
        # sensor is not judged again, the same as the action: a device whose
        # sensor is unavailable can still get a new name.
        preferences = await async_preferences(hass)
        entity_id = args["entity_id"].strip().lower()
        if place in DEVICE_PLACES and is_place_on_dashboard(
            preferences, entity_id, place
        ):
            return await self._async_add_device(hass, entity_id, place, args, None)

        if isinstance(state := _usable_sensor(hass, entity_id, place), ToolResult):
            return state

        if (
            answer := _already_or_twice(hass, preferences, entity_id, place)
        ) is not None:
            return answer

        checked = (await async_check(hass, [state.entity_id], place))[state.entity_id]
        if checked.reasons:
            return error(
                f"The energy dashboard does not take {state.entity_id}: "
                f"{'; and '.join(checked.reasons)}."
            )

        # Said, not refused: on one device, an estimate can be of something
        # its meter does not measure. Read again: the check above waited for
        # the recorder, and the settings may have changed in the meantime.
        preferences = await async_preferences(hass)
        if (
            estimate := estimate_next_to_meter(hass, preferences, state.entity_id)
        ) is not None:
            checked.warnings.append(estimate)
        elif place == "device" and (
            pick := powercalc_goes_first(hass, state.entity_id)
        ):
            checked.warnings.append(pick)

        if place in DEVICE_PLACES:
            args = _with_unique_name(
                hass, preferences, state, place, args, checked.warnings
            )
            add = self._async_add_device(hass, state.entity_id, place, args, checked)
        else:
            add = self._async_add_source(hass, state, place, args, checked.warnings)
        return await add

    @staticmethod
    async def _async_add_device(
        hass: HomeAssistant,
        entity_id: str,
        place: str,
        args: dict[str, Any],
        checked: Checked | None,
    ) -> ToolResult:
        """Put an individual device on, the way the energy.add_device action does.

        Or give the one that is on already what is asked for it. With what the
        energy dashboard's own check said of it, so the recorder is asked once.
        """
        try:
            done = await async_add_devices(
                hass,
                [entity_id],
                _device_fields(args, place),
                checked=None if checked is None else {entity_id: checked},
                place=place,
            )
        except ServiceValidationError as err:
            # Home Assistant leaves the full stop off a translated message.
            return error(
                f"{str(err).rstrip('.')}. Nothing changed on the energy dashboard."
            )
        warnings = [] if checked is None else checked.warnings

        device = next(
            (
                item
                for item in (await async_preferences(hass)).get(PLACES[place].key) or []
                if item["stat_consumption"] == entity_id
            ),
            {},
        )
        state = hass.states.get(entity_id)
        data: dict[str, Any] = {
            "entity_id": entity_id,
            "as": place,
            "name": device.get("name") or (state.name if state else entity_id),
            "power_entity_id": device.get("stat_rate"),
            "included_in": device.get("included_in_stat"),
        }

        if done.added:
            note = (
                f"{entity_id} is on the energy dashboard now, as "
                f"{place_words(place)}. {FILLS_IN}"
            )
            return ToolResult(
                data={
                    "action": "added",
                    "changed": True,
                    **data,
                    "warnings": warnings,
                    "note": note,
                }
            )

        if done.changed:
            note = (
                f"{entity_id} was on the energy dashboard as "
                f"{place_words(place)} already, and has what was asked now."
            )
            return ToolResult(
                data={"action": "updated", "changed": True, **data, "note": note}
            )

        note = (
            f"{entity_id} is on the energy dashboard as "
            f"{place_words(place)} already, with what was asked. Nothing "
            "changed."
        )
        return ToolResult(
            data={
                "action": "already_on_dashboard",
                "changed": False,
                **data,
                "note": note,
            }
        )

    @staticmethod
    async def _async_add_source(
        hass: HomeAssistant,
        state: State,
        place: str,
        args: dict[str, Any],
        warnings: list[str],
    ) -> ToolResult:
        """Add a source, and say what the user will see, and when."""
        name = (args.get("name") or "").strip() or None

        item = new_item(state.entity_id, place, name)
        if (refusal := await async_add(hass, place, [item])) is not None:
            return error(refusal)

        return ToolResult(
            data={
                "action": "added",
                "changed": True,
                "entity_id": state.entity_id,
                "as": place,
                "name": name or state.name,
                "power_entity_id": None,
                "warnings": warnings,
                "note": (
                    f"{state.entity_id} is on the energy dashboard now, as "
                    f"{place_words(place)}. {FILLS_IN}"
                ),
            }
        )
