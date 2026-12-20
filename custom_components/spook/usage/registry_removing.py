"""Spook - Your homie. Removing a config entry or a device, after showing it.

Two tools, `spook__remove_config_entry` and `spook__remove_device`, in two
steps each. `spook__remove_config_subentry` removes a part of an entry the
same way, and `spook__disable_config_entry` shows the same list before it
switches an entry off. The first call shows what goes along: the devices, the entities,
and every place that uses one of them, found by the same usage finding as
`spook__find_usages` and `spook__describe`. It hands over a confirm token,
a fingerprint of all of that. The second call works it out again, and only
removes when the fingerprint is still the same: a device that joined, or an
automation that started using an entity in the meantime, was never shown.

Only a list that shows everything gets a token: a confirm removes what the
person saw, and nothing they did not. A dashboard that would not load is
named, and part of the token, so whoever confirms knows it was not read.

Finding the places takes a while, and the house moves on meanwhile. So what
goes along is looked at once more after that, and the removal starts right
after that last look, with nothing awaited in between.

Only what the UI lets a person delete, and only the way the UI deletes it:

- A config entry goes through `hass.config_entries.async_remove`, like the
  delete in its menu. Not one Home Assistant set up for itself: the UI has
  no delete for those.
- A device goes the way its Delete button does: only while its integration
  is loaded and says it supports removing devices. The integration decides
  whether the device may go. Only once it agrees does the device registry
  remove it, like the websocket command behind that button.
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

from ..base.core_compat import async_get_child_devices_for_parent
from ..const import DOMAIN
from ..dashboards.tools import fingerprint
from ..issues.documentation import help_link
from ..llm_tools.base import DEFAULT_LIMIT, MAX_LIMIT
from ..ui_helpers.writing import async_used_by
from .finding import (
    DEVICE_USAGES_NOT_READ,
    async_find_device_usages,
    dashboards_not_read,
)

if TYPE_CHECKING:
    from collections.abc import Callable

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
            "totals count them all. A list cut at the limit gets no confirm "
            "token, and a confirm takes the limit its list was shown with."
        ),
        default=DEFAULT_LIMIT,
    ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
}


@dataclass(frozen=True, slots=True)
class Doing:
    """What a confirm does, in the words its messages use.

    Removing an entry and disabling one show the same list, and refuse a
    confirm for the same reasons. Only the verb differs.
    """

    verb: str
    gerund: str
    past: str


REMOVING: Final = Doing("remove", "removing", "removed")
DISABLING: Final = Doing("disable", "disabling", "disabled")


def not_what_was_shown(doing: Doing) -> str:
    """Return why a confirm is refused: the house moved on since the list."""
    return (
        f"What {doing.gerund} it takes along is not what the list with this "
        "confirm token showed: a device, an entity or a place using one was "
        "added, changed or removed since, or the token is of another list. "
        f"Nothing was {doing.past}. List again without confirm, show the "
        "person that list, and confirm with its token."
    )


def changed_while_looking(doing: Doing) -> str:
    """Return why a confirm is refused: something joined while Spook looked."""
    return (
        "A device or an entity joined or left while Spook looked for what "
        "uses them, so the list is already out of date. Nothing was "
        f"{doing.past}. List again without confirm, show the person that "
        "list, and confirm with its token."
    )


#: Why a confirm to remove is refused: the house moved on since the list.
NOT_WHAT_WAS_SHOWN: Final = not_what_was_shown(REMOVING)

#: Why a confirm to remove is refused: something joined while Spook looked.
CHANGED_WHILE_LOOKING: Final = changed_while_looking(REMOVING)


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
        else f"{places} places used it, and now point"
    )
    return (
        f"{used} at something that is not there. Spook's repairs pick those "
        "up: spook__list_ghosts lists them once Spook looked again, and "
        "spook__find_usages finds the places for one entity ID now."
    )


#: The device IDs and entity IDs something takes along, at one moment.
type Snapshot = tuple[tuple[str, ...], tuple[str, ...]]


@dataclass(slots=True)
# Each is part of what the list shows, or of how it is checked again.
# pylint: disable-next=too-many-instance-attributes
class Removal:
    """What removing a config entry or a device takes along."""

    #: What looks at what goes along once more, right before removing.
    look_again: Callable[[], Snapshot]
    #: What went along when the list was made, before the places were found.
    snapshot: Snapshot
    devices: list[dict[str, str | None]] = field(default_factory=list)
    entity_ids: list[str] = field(default_factory=list)
    #: Every place that uses one of the devices or entities, once per thing
    #: it uses: a place using two of them is in here twice.
    used_by: list[dict[str, str]] = field(default_factory=list)
    #: The URL paths of the dashboards that would not load, so were not read.
    unreadable_dashboards: list[str] = field(default_factory=list)
    #: The IDs of everything that goes: its entities, its devices, and the
    #: config entry. A place that is one of those goes along with it.
    going: frozenset[str] = frozenset()
    #: What a confirm does with it, for the words of the refusals.
    doing: Doing = REMOVING
    #: Where a person does it when the list is too long to show. Without
    #: one, the integration's page under Settings, Devices & services.
    elsewhere: str | None = None

    def places(self) -> int:
        """Return how many places use any of it."""
        return len({(usage["kind"], usage["id"]) for usage in self.used_by})

    def goes_along(self, usage: dict[str, str]) -> bool:
        """Return whether a place using it is removed along with it.

        Like a template helper of the entry that reads the entry's own
        sensor. A helper is named by its entity IDs, comma separated, so
        it goes along when all of them do.
        """
        return {part.strip() for part in usage["id"].split(",")} <= self.going

    def broken(self) -> int:
        """Return how many places stay behind, pointing at what is gone."""
        return len(
            {
                (usage["kind"], usage["id"])
                for usage in self.used_by
                if not self.goes_along(usage)
            }
        )

    def token(self, *what: Any) -> str:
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
                self.unreadable_dashboards,
            ]
        )

    def cut(self, limit: int) -> str | None:
        """Return why a list cut at the limit gets no confirm token, if it is cut.

        A confirm removes only what the person saw. A list cut at the limit
        did not show them everything that goes, or every place using it.
        """
        longest = max(len(self.devices), len(self.entity_ids), len(self.used_by))
        if longest <= limit:
            return None

        verb = self.doing.verb
        if longest > MAX_LIMIT:
            elsewhere = self.elsewhere or (
                f"{verb.capitalize()} it in Home Assistant's UI instead, under "
                "Settings, Devices & services."
            )
            return (
                f"One of the lists has {longest} rows, more than the "
                f"{MAX_LIMIT} one answer can show. A confirm only {verb}s what "
                f"the person saw, so there is no confirm token. {elsewhere}"
            )
        return (
            f"One of the lists has {longest} rows, and a limit of {limit} does "
            f"not show them all. A confirm only {verb}s what the person saw, so "
            "there is no confirm token yet: list again with a limit of at least "
            f"{longest}, show the person all of it, and confirm with that same "
            "limit."
        )

    def why_not_now(self, confirm: str, token: str, limit: int) -> str | None:
        """Return why a confirm may not remove right now, None if it may.

        Nothing is awaited in here: asked right before the removal starts,
        it is the answer of that moment.
        """
        if (cut := self.cut(limit)) is not None:
            return f"Nothing was {self.doing.past}. {cut}"
        if self.look_again() != self.snapshot:
            return changed_while_looking(self.doing)
        if confirm != token:
            return not_what_was_shown(self.doing)
        return None

    def preview(self, token: str, limit: int, next_step: str) -> JsonObjectType:
        """Return the list for the person, with a confirm token if it is whole."""
        data = self.as_dict(limit)
        if (cut := self.cut(limit)) is not None:
            data["next"] = cut
        else:
            data["confirm"] = token
            data["next"] = next_step
        return data

    def as_dict(self, limit: int) -> JsonObjectType:
        """Return it the way a tool hands it over, each list cut at the limit."""
        data: JsonObjectType = {
            "devices_total": len(self.devices),
            "devices": list(self.devices[:limit]),
            "entities_total": len(self.entity_ids),
            "entities": list(self.entity_ids[:limit]),
            "used_by_places": self.places(),
            "used_by_total": len(self.used_by),
            "used_by": [
                {**usage, "goes_along": True} if self.goes_along(usage) else usage
                for usage in self.used_by[:limit]
            ],
        }

        if self.unreadable_dashboards:
            data["not_looked_at"] = list(
                dashboards_not_read(set(self.unreadable_dashboards))
            )

        # Its entities are read everywhere, a device only in automations and
        # scripts: where else it can be named, Spook did not look.
        if self.devices:
            data["not_looked_at_for_devices"] = list(DEVICE_USAGES_NOT_READ)
        return data


def _device_row(device: Any) -> dict[str, str | None]:
    """Return a device the way the list shows it."""
    return {"device_id": device.id, "name": device.name_by_user or device.name}


def _snapshot(devices: list[Any], entity_ids: list[str]) -> Snapshot:
    """Return what goes along, the way two looks are compared."""
    return tuple(sorted(device.id for device in devices)), tuple(sorted(entity_ids))


async def _async_removal(
    hass: HomeAssistant,
    look: Callable[[], tuple[list[Any], list[str]]],
    entry_id: str | None = None,
    doing: Doing = REMOVING,
) -> Removal:
    """Return what goes along, with every place that uses it.

    Entities are read the way `spook__find_usages` reads them, devices the
    way `spook__describe` does: automations and scripts only. `look` says
    what goes along. It is asked now, and kept for the last look before
    the removal. `entry_id` is the config entry that goes, if one does.
    """
    devices, entity_ids = look()

    unreadable: set[str] = set()
    used_by = await async_used_by(hass, entity_ids, unreadable_dashboards=unreadable)
    for device in devices:
        used_by.extend(
            {**usage.as_dict(), "uses": device.id}
            for usage in await async_find_device_usages(hass, device.id)
        )

    def _look_again() -> Snapshot:
        return _snapshot(*look())

    return Removal(
        look_again=_look_again,
        snapshot=_snapshot(devices, entity_ids),
        devices=[_device_row(device) for device in devices],
        entity_ids=entity_ids,
        used_by=used_by,
        unreadable_dashboards=sorted(unreadable),
        going=frozenset(
            {*entity_ids, *(device.id for device in devices)}
            | ({entry_id} if entry_id else set())
        ),
        doing=doing,
    )


async def async_usages_removal(
    hass: HomeAssistant,
    look: Callable[[], tuple[list[Any], list[str]]],
    *,
    elsewhere: str,
) -> Removal:
    """Return the devices and entities `look` names, with every place using them.

    For something removed somewhere else that leaves them behind, like an
    app the Supervisor uninstalls: no place using them goes along. `elsewhere`
    says where a person removes it when the list is too long to show.
    """
    removal = await _async_removal(hass, look)
    removal.going = frozenset()
    removal.elsewhere = elsewhere
    return removal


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
            "ignoring it, which is what spook__unignore_discovery does. "
            "Nothing was removed."
        )

    # Removing Spook here unloads these tools in the middle of the call, and
    # a conversation agent with the Spook API selected then fails every
    # request, its own tools included.
    if entry.domain == DOMAIN:
        return (
            "This is Spook itself. Deselect the Spook API everywhere first, "
            "then remove it in Settings, Devices & services, as "
            f"{help_link('https://spook.boo/uninstalling')} describes. Nothing was removed."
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


def last_entry_notes(hass: HomeAssistant, entry: ConfigEntry) -> JsonObjectType:
    """Return whether the entry is the last one in use, and what needs it then."""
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
    return notes


def entry_notes(hass: HomeAssistant, entry: ConfigEntry) -> JsonObjectType:
    """Return what else the person should know before the entry goes."""
    notes = last_entry_notes(hass, entry)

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
    entity_registry = er.async_get(hass)

    def _look() -> tuple[list[Any], list[str]]:
        devices = _with_child_devices(
            device_registry,
            dr.async_entries_for_config_entry(device_registry, entry.entry_id),
        )
        entity_ids = sorted(
            entity.entity_id
            for entity in er.async_entries_for_config_entry(
                entity_registry, entry.entry_id
            )
        )
        return devices, entity_ids

    return await _async_removal(hass, _look, entry.entry_id)


async def async_entry_disabling(hass: HomeAssistant, entry: ConfigEntry) -> Removal:
    """Return what disabling a config entry switches off.

    What Home Assistant disables along with the entry, and is enabled now:
    the devices and child devices of the entry, its entities, and every
    entity on one of those devices. That last one includes the entities
    another integration put on the device: a disabled device takes all of
    its entities along. What was disabled already stays as it is, so it is
    not in the list.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def _look() -> tuple[list[Any], list[str]]:
        devices = [
            device
            for device in (
                *dr.async_entries_for_config_entry(device_registry, entry.entry_id),
                *dr.async_child_entries_for_config_entry(
                    device_registry, entry.entry_id
                ),
            )
            if device.disabled_by is None
        ]
        entities = [
            *er.async_entries_for_config_entry(entity_registry, entry.entry_id),
            *(
                entity
                for device in devices
                for entity in er.async_entries_for_device(entity_registry, device.id)
            ),
        ]
        entity_ids = sorted(
            {entity.entity_id for entity in entities if entity.disabled_by is None}
        )
        return devices, entity_ids

    return await _async_removal(hass, _look, doing=DISABLING)


async def async_subentry_removal(
    hass: HomeAssistant, entry: ConfigEntry, subentry_id: str
) -> Removal:
    """Return what removing a part of a config entry takes along.

    The devices of that subentry, the devices that are part of those, and
    the entities of the subentry. An entity of another part of the entry,
    on one of those devices, stays: Home Assistant only unlinks it from
    the device.
    """
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def _look() -> tuple[list[Any], list[str]]:
        devices = _with_child_devices(
            device_registry,
            [
                device
                for device in dr.async_entries_for_config_entry(
                    device_registry, entry.entry_id
                )
                if device.config_subentry_id == subentry_id
            ],
        )
        entity_ids = sorted(
            entity.entity_id
            for entity in er.async_entries_for_config_entry(
                entity_registry, entry.entry_id
            )
            if entity.config_subentry_id == subentry_id
        )
        return devices, entity_ids

    return await _async_removal(hass, _look)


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
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    def _look() -> tuple[list[Any], list[str]]:
        devices = _with_child_devices(device_registry, [device])
        entity_ids = sorted(
            entity.entity_id
            for part in devices
            for entity in er.async_entries_for_device(
                entity_registry, part.id, include_disabled_entities=True
            )
        )
        return devices, entity_ids

    return await _async_removal(hass, _look)


async def async_get_component(hass: HomeAssistant, domain: str) -> Any | str:
    """Return the integration's module, or why it could not be loaded.

    Loaded before the last look at the device, so asking the integration
    to let it go is the first thing awaited after that look.
    """
    try:
        integration = await async_get_integration(hass, domain)
        return await integration.async_get_component()
    except ImportError, IntegrationNotFound:
        return f"The integration {domain} could not be found. Nothing was removed."


async def async_remove_device(
    hass: HomeAssistant, removable: Removable, component: Any, removal: Removal
) -> str | None:
    """Remove a device the way the UI's Delete does; return why not, None if gone.

    The integration decides whether the device may go, and may remove it
    itself while it says yes. Saying yes is awaited, and a device or entity
    can join meanwhile: so what goes along is looked at once more after
    that, with nothing awaited between that look and the removal.
    """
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
    if device_registry.async_get(removable.device.id) is None:
        return None

    if removal.look_again() != removal.snapshot:
        return (
            f"{removable.entry.domain} agreed to let the device go, but a "
            "device or an entity joined it while it answered, so the list is "
            "out of date. Nothing was removed. List again without confirm, "
            "show the person that list, and confirm with its token."
        )

    device_registry.async_remove_device(removable.device.id)
    return None
