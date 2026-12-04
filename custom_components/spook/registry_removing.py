"""Spook - Your homie. Removing a config entry or a device, after showing it.

Two tools, `spook__remove_config_entry` and `spook__remove_device`, in two
steps each. The first call shows what goes along: the devices, the entities,
and every place that uses one of them, found by the same usage finding as
`spook__find_usages` and `spook__describe`. It hands over a confirm token,
a fingerprint of all of that. The second call works it out again, and only
removes when the fingerprint is still the same: a device that joined, or an
automation that started using an entity in the meantime, was never shown.

Only what the UI lets a person delete, and only the way the UI deletes it:

- A config entry goes through `hass.config_entries.async_remove`, like the
  delete in its menu. Not one Home Assistant set up for itself: the UI has
  no delete for those.
- A device goes the way its Delete button does: only while its integration
  is loaded and says it supports removing devices, and only once that
  integration agrees. It refuses a device it still sees. Then the device
  registry removes it, like the websocket command behind that button.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    SOURCE_IMPORT,
    SOURCE_SYSTEM,
    ConfigEntryState,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.loader import (
    IntegrationNotFound,
    IntegrationNotLoaded,
    async_get_integration,
    async_get_loaded_integration,
)

from .const import DOMAIN
from .core_compat import async_get_child_devices_for_parent
from .dashboard_tools import fingerprint
from .helper_writing import async_used_by
from .llm_tools import DEFAULT_LIMIT, MAX_LIMIT
from .usage_finding import DEVICE_USAGES_NOT_READ, async_find_device_usages

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

#: What both tools take besides what to remove: the token, and how much to list.
CONFIRM_FIELDS: Final = {
    probatio.Optional(
        "confirm",
        description=(
            "The confirm token of the list the person saw and agreed "
            "to, to remove it. Left out, it only lists."
        ),
    ): str,
    probatio.Optional(
        "limit",
        description=(
            "Maximum number of devices, entities and places listed "
            f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT}). The "
            "totals count them all."
        ),
        default=DEFAULT_LIMIT,
    ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
}

#: Why a confirm is refused: the house moved on since the list was shown.
NOT_WHAT_WAS_SHOWN: Final = (
    "What removing it takes along is not what the list with this confirm "
    "token showed: a device, an entity or a place using one was added, "
    "changed or removed since, or the token is of another list. Nothing was "
    "removed. List again without confirm, show the person that list, and "
    "confirm with its token."
)


def after_removal(places: int) -> str:
    """Return what to do now that something is gone, for what used it."""
    if not places:
        return (
            "Nothing Spook reads used any of it, so nothing points at it now. "
            "spook__list_ghosts lists anything Spook finds later."
        )
    used = (
        "1 place used it, and now points"
        if places == 1
        else (f"{places} places used it, and now point")
    )
    return (
        f"{used} at something that is not there. Spook's repairs pick those up: spook__list_ghosts lists them "
        "once Spook looked again, and spook__find_usages finds the places "
        "for one entity ID now."
    )


@dataclass(slots=True)
class Removal:
    """What removing a config entry or a device takes along."""

    devices: list[dict[str, str | None]] = field(default_factory=list)
    entity_ids: list[str] = field(default_factory=list)
    #: Every place that uses one of the devices or entities, once per thing
    #: it uses: a place using two of them is in here twice.
    used_by: list[dict[str, str]] = field(default_factory=list)

    def places(self) -> int:
        """Return how many places use any of it: what breaks once it is gone."""
        return len({(usage["kind"], usage["id"]) for usage in self.used_by})

    def token(self, *what: str) -> str:
        """Return the confirm token: everything the list shows, in short.

        Not the state of the config entry: one that retries its setup now
        and then would hand out a new token every few minutes, for a house
        that did not change.
        """
        return fingerprint(
            [
                list(what),
                sorted(str(device["device_id"]) for device in self.devices),
                sorted(self.entity_ids),
                sorted(
                    [usage["kind"], usage["id"], usage["uses"]]
                    for usage in self.used_by
                ),
            ]
        )

    def as_dict(self, limit: int) -> JsonObjectType:
        """Return it the way a tool hands it over, each list cut at the limit."""
        data: JsonObjectType = {
            "devices_total": len(self.devices),
            "devices": list(self.devices[:limit]),
            "entities_total": len(self.entity_ids),
            "entities": list(self.entity_ids[:limit]),
            "used_by_places": self.places(),
            "used_by_total": len(self.used_by),
            "used_by": list(self.used_by[:limit]),
        }

        # Its entities are read everywhere, a device only in automations and
        # scripts: where else it can be named, Spook did not look.
        if self.devices:
            data["not_looked_at_for_devices"] = list(DEVICE_USAGES_NOT_READ)
        return data


def _device_row(device: Any) -> dict[str, str | None]:
    """Return a device the way the list shows it."""
    return {"device_id": device.id, "name": device.name_by_user or device.name}


async def _async_removal(
    hass: HomeAssistant, devices: list[Any], entity_ids: list[str]
) -> Removal:
    """Return the devices and entities, with every place that uses them.

    Entities are read the way `spook__find_usages` reads them, devices the
    way `spook__describe` does: automations and scripts only.
    """
    used_by = await async_used_by(hass, entity_ids)
    for device in devices:
        used_by.extend(
            {**usage.as_dict(), "uses": device.id}
            for usage in await async_find_device_usages(hass, device.id)
        )

    return Removal(
        devices=[_device_row(device) for device in devices],
        entity_ids=entity_ids,
        used_by=used_by,
    )


def _with_child_devices(
    device_registry: dr.DeviceRegistry, devices: list[Any]
) -> list[Any]:
    """Return the devices, each followed by the devices that are part of it.

    A child device goes along with the device it is part of.
    """
    found: list[Any] = []
    for device in devices:
        found.append(device)
        found.extend(async_get_child_devices_for_parent(device_registry, device.id))
    return found


def entry_row(entry: ConfigEntry) -> JsonObjectType:
    """Return a config entry the way the list shows it."""
    return {
        "entry_id": entry.entry_id,
        "integration": entry.domain,
        "title": entry.title,
        "state": entry.state.value,
        "source": entry.source,
    }


def entry_refusal(entry: ConfigEntry) -> str | None:
    """Return why a config entry may not be removed, None if it may.

    What the UI has no delete for, or where its delete means something else.
    """
    if entry.source == SOURCE_SYSTEM:
        return (
            f"{entry.title} ({entry.domain}) is a config entry Home Assistant "
            "set up for itself. The UI has no delete for it, and neither has "
            "Spook. Nothing was removed."
        )

    if entry.source == SOURCE_IGNORE:
        return (
            f"{entry.title} ({entry.domain}) is not an integration in use: it "
            "is a discovery somebody chose to ignore. Removing it would stop "
            "ignoring it, which is done under ignored integrations in "
            "Settings, Devices & services. Nothing was removed."
        )

    # Removing Spook here unloads these tools in the middle of the call, and
    # a conversation agent with the Spook API selected then fails every
    # request, its own tools included.
    if entry.domain == DOMAIN:
        return (
            "This is Spook itself. Deselect the Spook API everywhere first, "
            "then remove it in Settings, Devices & services, as "
            "https://spook.boo/uninstalling describes. Nothing was removed."
        )
    return None


def _needed_by(hass: HomeAssistant, domain: str) -> list[str]:
    """Return the loaded integrations that depend on this one.

    The UI warns about those when the last entry goes, so the list does too.
    """
    needed_by = []
    for component in hass.config.top_level_components:
        try:
            integration = async_get_loaded_integration(hass, component)
        except IntegrationNotLoaded:
            continue
        if domain in integration.dependencies:
            needed_by.append(component)
    return sorted(needed_by)


def entry_notes(hass: HomeAssistant, entry: ConfigEntry) -> JsonObjectType:
    """Return what else the person should know before the entry goes."""
    notes: JsonObjectType = {}

    # Like the UI: an ignored or a disabled entry does nothing either.
    others = [
        other
        for other in hass.config_entries.async_entries(entry.domain)
        if other.entry_id != entry.entry_id
        and other.source != SOURCE_IGNORE
        and other.disabled_by is None
    ]
    notes["last_entry_of_integration"] = not others
    if not others and (needed_by := _needed_by(hass, entry.domain)):
        notes["needed_by"] = needed_by

    if entry.source == SOURCE_IMPORT:
        notes["from_yaml"] = (
            "It was imported from YAML. It comes back at the next restart, "
            "unless that YAML goes too."
        )
    return notes


async def async_entry_removal(hass: HomeAssistant, entry: ConfigEntry) -> Removal:
    """Return what removing a config entry takes along.

    Everything of the entry, disabled entities and devices included: those
    go too.
    """
    device_registry = dr.async_get(hass)
    devices = _with_child_devices(
        device_registry,
        dr.async_entries_for_config_entry(device_registry, entry.entry_id),
    )
    entity_ids = sorted(
        entity.entity_id
        for entity in er.async_entries_for_config_entry(
            er.async_get(hass), entry.entry_id
        )
    )
    return await _async_removal(hass, devices, entity_ids)


async def async_remove_entry(hass: HomeAssistant, entry_id: str) -> JsonObjectType:
    """Remove a config entry, the way the UI's delete does.

    Shielded like Home Assistant's own view does: a conversation that goes
    away halfway would otherwise leave the entry dropped from memory but
    never saved or cleaned up.
    """
    remove = hass.async_create_task(
        hass.config_entries.async_remove(entry_id),
        f"spook remove config entry {entry_id}",
    )
    return await asyncio.shield(remove)


def _composite(device_registry: dr.DeviceRegistry, device_id: str) -> bool:
    """Return whether a device ID is of a composite device from before the split.

    Home Assistant synthesizes those on request and keeps none, so there is
    no single device to remove.
    """
    return (
        device_registry.async_get(
            device_id,
            include_main_devices=False,
            include_child_devices=False,
            include_composite_devices=True,
        )
        is not None
    )


@dataclass(frozen=True, slots=True)
class Removable:
    """A device that may be removed, and the config entry it belongs to."""

    device: Any
    entry: ConfigEntry


def device_removable(hass: HomeAssistant, device_id: str) -> Removable | str:
    """Return the device and its config entry, or why it may not be removed.

    The rules of the Delete button on a device page: its integration is
    loaded, and supports removing devices. Whether it agrees, it says when
    asked, and asking removes it.
    """
    device_registry = dr.async_get(hass)
    if _composite(device_registry, device_id):
        return (
            "That is the ID of a device that Home Assistant split into one "
            "device per integration. Remove one of those instead. Nothing was "
            "removed."
        )

    device = device_registry.async_get(device_id, include_composite_devices=False)
    if device is None:
        return f"There is no device {device_id}. Nothing was removed."

    name = device.name_by_user or device.name or device_id
    entry = hass.config_entries.async_get_entry(device.config_entry_id)
    if entry is None:
        return (
            f"The config entry {name} belongs to is gone. Home Assistant "
            "clears a device like that itself, at the next start. Nothing "
            "was removed."
        )

    if not entry.supports_remove_device:
        return (
            f"{entry.domain} does not let a device be removed by hand: it "
            f"removes {name} itself once it is gone. To remove everything of "
            f"{entry.title}, use spook__remove_config_entry. Nothing was "
            "removed."
        )

    if entry.state is not ConfigEntryState.LOADED:
        return (
            f"{entry.title} ({entry.domain}) is not loaded, it is "
            f"{entry.state.value}. Only a loaded integration can say whether "
            f"{name} may go, so the UI offers no Delete now either. Nothing "
            "was removed."
        )
    return Removable(device, entry)


async def async_device_removal(hass: HomeAssistant, device: Any) -> Removal:
    """Return what removing a device takes along: its entities, and its parts."""
    devices = _with_child_devices(dr.async_get(hass), [device])
    entity_registry = er.async_get(hass)
    entity_ids = sorted(
        entity.entity_id
        for part in devices
        for entity in er.async_entries_for_device(
            entity_registry, part.id, include_disabled_entities=True
        )
    )
    return await _async_removal(hass, devices, entity_ids)


async def async_remove_device(hass: HomeAssistant, device_id: str) -> str | None:
    """Remove a device the way the UI's Delete does; return why not, None if gone.

    Its rules are checked again first: the integration can have unloaded
    since. Then the integration is asked. It refuses a device it still sees,
    and may remove the device itself while it says yes.
    """
    if isinstance(removable := device_removable(hass, device_id), str):
        return removable

    try:
        integration = await async_get_integration(hass, removable.entry.domain)
        component = await integration.async_get_component()
    except ImportError, IntegrationNotFound:
        return f"The integration {removable.entry.domain} could not be found."

    try:
        agreed = await component.async_remove_config_entry_device(
            hass, removable.entry, removable.device
        )
    except HomeAssistantError as err:
        return str(err)

    if not agreed:
        # The integration only answers yes or no. Why, it does not say.
        return (
            f"{removable.entry.domain} refused to let the device go, most "
            "likely because it still sees or uses it. Nothing was removed."
        )

    device_registry = dr.async_get(hass)
    if device_registry.async_get(device_id) is not None:
        device_registry.async_remove_device(device_id)
    return None
