"""Spook - Your homie. What the energy dashboard does not check of itself.

Home Assistant checks each meter on its own: is it there, does it have the
right unit, are there statistics. It does not check whether the meters make
sense together. A battery that shows the state of charge of another
battery, an inverter counted as a device that uses energy, two devices with
the same name: each meter passes, and the dashboard is still wrong.

Each finding names the sensor it is about, and why. Only what the
registries and the settings show, so a finding is something to look at
with the person, not something to fix without them.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import ATTR_FRIENDLY_NAME
from homeassistant.core import valid_entity_id
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .energy_tools import (
    ENERGY_DOMAIN,
    estimate_next_to_meter,
    is_estimate,
    shown_name,
)

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# The lists of individual devices, by what a finding calls them.
_DEVICE_LISTS: Final = {
    "device_consumption": "device",
    "device_consumption_water": "water device",
    "device_consumption_gas": "gas device",
}


@dataclass(slots=True)
class Finding:
    """Something the energy dashboard does not check, and is off."""

    kind: str
    entity_id: str
    #: What on the dashboard it is about: a source or a device.
    part: str
    why: str
    #: The other sensors it is about.
    others: list[str] = field(default_factory=list)

    def as_dict(self) -> JsonObjectType:
        """Return it the way the tool hands it over."""
        return {
            "kind": self.kind,
            "entity_id": self.entity_id,
            "part": self.part,
            "others": self.others,
            "why": self.why,
        }


def _device_of(hass: HomeAssistant, entity_id: str) -> str | None:
    """Return the device of a sensor, if the registry knows it."""
    entry = er.async_get(hass).async_get(entity_id)
    return entry.device_id if entry is not None else None


def _device_name(hass: HomeAssistant, device_id: str) -> str:
    """Return the name the person knows a device by."""
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        return device_id
    return device.name_by_user or device.name or device_id


def _made_by_energy(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the energy dashboard made the sensor itself.

    It makes a power sensor of its own for a battery measured the other way
    around. That one is on no device.
    """
    entry = er.async_get(hass).async_get(entity_id)
    return entry is not None and entry.platform == ENERGY_DOMAIN


def _battery_sensors(battery: Mapping[str, Any]) -> tuple[set[str], dict[str, str]]:
    """Return the energy sensors of a battery, and its other sensors by role.

    Its power as set up by the person is in `power_config`, when there is
    one. `stat_rate` is then the one the energy dashboard made from it.
    """
    energy = {
        value
        for key, value in battery.items()
        if key.startswith("stat_energy_") and isinstance(value, str)
    }
    others: dict[str, str] = {}
    if isinstance(soc := battery.get("stat_soc"), str):
        others[soc] = "state of charge"
    if isinstance(power_config := battery.get("power_config"), dict):
        for value in power_config.values():
            if isinstance(value, str):
                others[value] = "power"
    elif isinstance(power := battery.get("stat_rate"), str):
        others[power] = "power"
    return energy, others


def _battery_findings(
    hass: HomeAssistant, battery: Mapping[str, Any]
) -> Iterable[Finding]:
    """Return the sensors of a battery that sit on another device than its energy.

    Like the second battery showing the state of charge of the first. Only
    when every energy sensor of it sits on a device, and they agree.
    """
    energy, others = _battery_sensors(battery)
    devices = {_device_of(hass, entity_id) for entity_id in energy}
    if not energy or None in devices or len(devices) != 1:
        return

    (own,) = devices
    for entity_id, role in sorted(others.items()):
        if _made_by_energy(hass, entity_id):
            continue
        device = _device_of(hass, entity_id)
        if device is None or device == own:
            continue
        yield Finding(
            kind="battery_sensor_of_another_device",
            entity_id=entity_id,
            part="battery",
            others=sorted(energy),
            why=(
                f"{entity_id} is the {role} of this battery, but sits on "
                f"{_device_name(hass, device)}, and its energy sensors "
                f"({', '.join(sorted(energy))}) on {_device_name(hass, own)}. "
                "It may be the one of another battery. Check with the person "
                "which battery it belongs to."
            ),
        )


def _production_findings(
    hass: HomeAssistant, preferences: Mapping[str, Any]
) -> Iterable[Finding]:
    """Return the individual devices that are the energy of a solar source.

    The device of a solar source makes energy. On the dashboard as a device
    that uses it, its energy is counted as used too.
    """
    meters: set[str] = set()
    on_device: dict[str, str] = {}
    for source in preferences.get("energy_sources") or []:
        if source.get("type") != "solar" or not isinstance(
            meter := source.get("stat_energy_from"), str
        ):
            continue
        meters.add(meter)
        if (device := _device_of(hass, meter)) is not None:
            on_device.setdefault(device, meter)

    for item in preferences.get("device_consumption") or []:
        statistic_id = str(item.get("stat_consumption"))
        if statistic_id in meters:
            meter = statistic_id
        elif (device := _device_of(hass, statistic_id)) in on_device:
            meter = on_device[str(device)]
        else:
            continue
        yield Finding(
            kind="production_counted_as_consumption",
            entity_id=statistic_id,
            part="device",
            others=[meter],
            why=(
                f"{statistic_id} is on the energy dashboard as a device that "
                f"uses energy, and is on the device of the solar source {meter}. "
                "What solar panels make is not used by a device: counted as "
                "one, the dashboard shows it as used too. Take it off as a device "
                "(spook__remove_energy_device), unless it really is a consumer "
                "on that device. Ask the person."
            ),
        )


def _name_findings(
    hass: HomeAssistant, preferences: Mapping[str, Any]
) -> Iterable[Finding]:
    """Return the individual devices without a name, or with one another has.

    Without a name, the dashboard shows the sensor's. A sensor without a
    name of its own, or that is gone, shows as its entity ID.
    """
    for key, part in _DEVICE_LISTS.items():
        by_name: dict[str, list[str]] = defaultdict(list)
        for item in preferences.get(key) or []:
            statistic_id = str(item.get("stat_consumption"))
            by_name[shown_name(hass, item).casefold()].append(statistic_id)

            if (item.get("name") or "").strip() or not valid_entity_id(statistic_id):
                continue
            state = hass.states.get(statistic_id)
            if state is None or not state.attributes.get(ATTR_FRIENDLY_NAME):
                yield Finding(
                    kind="device_without_a_name",
                    entity_id=statistic_id,
                    part=part,
                    why=(
                        f"{statistic_id} has no name on the energy dashboard, "
                        "and its sensor has none either, so the dashboard shows "
                        "the entity ID. Give it a name with "
                        "spook__add_to_energy."
                    ),
                )

        for statistic_ids in by_name.values():
            if len(statistic_ids) < 2:  # noqa: PLR2004
                continue
            for statistic_id in statistic_ids:
                others = [other for other in statistic_ids if other != statistic_id]
                yield Finding(
                    kind="duplicate_name",
                    entity_id=statistic_id,
                    part=part,
                    others=others,
                    why=(
                        f"{statistic_id} shows on the energy dashboard with the "
                        f"same name as {', '.join(others)}, so the person cannot "
                        "tell them apart. Give each a name of its own with "
                        "spook__add_to_energy, like with its area."
                    ),
                )


def _estimate_findings(
    hass: HomeAssistant, preferences: Mapping[str, Any]
) -> Iterable[Finding]:
    """Return the estimates on the dashboard next to a meter of their device."""
    for item in preferences.get("device_consumption") or []:
        statistic_id = str(item.get("stat_consumption"))
        if not is_estimate(hass, statistic_id):
            continue
        if (why := estimate_next_to_meter(hass, preferences, statistic_id)) is None:
            continue
        yield Finding(
            kind="estimate_next_to_meter",
            entity_id=statistic_id,
            part="device",
            why=why,
        )


def energy_findings(
    hass: HomeAssistant, preferences: Mapping[str, Any]
) -> list[Finding]:
    """Return what is off about the energy dashboard that it does not check."""
    found: list[Finding] = []
    for source in preferences.get("energy_sources") or []:
        if source.get("type") == "battery":
            found.extend(_battery_findings(hass, source))
    found.extend(_production_findings(hass, preferences))
    found.extend(_estimate_findings(hass, preferences))
    found.extend(_name_findings(hass, preferences))
    return found
