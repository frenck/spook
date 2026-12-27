"""Spook - Your homie. Keeping what is excluded out of Spook's repairs.

Two ways in, and they count the same. Spook keeps a list of its own, of
entities, devices, areas, floors, dashboards, config entries, and the
things one rule each is about. And Spook has one label of its own:
somebody puts it on an automation, a device or an area, and that counts as
if it were on the list. Either way Spook stops reporting on it, and on what
is in it. Nothing is ignored for it: the issues go, and taking it off
brings them back the way they were, still ignored where they were ignored.

What is excluded, when it is on the list or carries the label:

- An entity, when it is itself, its device, its device's parent, or its
  area. An entity without an area of its own is in the area of its device.
- A device, when it is itself, its parent, or its area. No issue is filed
  under a device, but a happiness check judges devices, like the Zigbee and
  Z-Wave ones that went offline.
- An area, when it is itself or its floor.
- A floor, when it is itself, on the list. Home Assistant gives a floor no
  labels. It reaches its areas, and through them what is in them, the same
  as each of those areas would.
- A dashboard or a config entry, when it is itself, on the list. Neither can
  carry a label, and neither reaches anything else. Excluding a config entry
  means no issue about that entry, like a helper naming a source that is
  gone. The devices and entities it set up are not covered: they are not
  what those issues are about, and they can be excluded themselves.
- A blueprint, an Assist pipeline, a label, a notify service, a dashboard
  resource or a folder in `www`, when it is itself, on the list. One rule
  each is about them, and they reach nothing else. A label on the list is
  kept out of the unused labels rule, and what carries it is not excluded:
  that is what Spook's own label is for.

Only what a registry knows can carry a label. An entity without a unique ID,
like an alert, never does, and the list is the only way to exclude it. The
list goes by ID, registry entry or not.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property
from typing import TYPE_CHECKING, Final, Literal

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from ..base.settings import (
    SIGNAL_EXCLUSION_LABEL_CHANGED,
    SIGNAL_EXCLUSIONS_CHANGED,
    ExclusionKind,
    async_get_settings,
)
from ..const import DOMAIN, LOGGER
from ..references.entity_renames import async_get_entity_renames

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping
    from typing import Any

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

    from ..repairs import SpookRepairManager

#: What is reported on, as far as exclusions go: what the list holds. No
#: issue is filed under a device, its entities are, but the happiness of the
#: home judges some devices themselves.
type ExcludedKind = Literal[
    "entity",
    "device",
    "area",
    "floor",
    "dashboard",
    "config_entry",
    "blueprint",
    "assist_pipeline",
    "label",
    "notify_service",
    "dashboard_resource",
    "www_folder",
]

#: What a repair's findings are, when they are things in the house: what X-ray
#: says a gone one was. A repair whose findings are no thing, like actions,
#: users or templates, says none.
type FindingsKind = Literal["entity", "device", "area", "floor", "label"]

#: The kind of what a references repair lists, by the placeholder it lists
#: them under. A label not in here lists no thing in the house: no kind.
FINDINGS_KIND_BY_REFERENCE_LABEL: Final[Mapping[str, FindingsKind]] = {
    "entities": "entity",
    "devices": "device",
    "areas": "area",
    "floors": "floor",
    "labels": "label",
}

# Only ever on the list, and covering nothing but themselves. A floor is
# among them for itself; what it covers besides is in `_async_listed`.
_BY_THEIR_OWN_ID: tuple[ExcludedKind, ...] = (
    "floor",
    "dashboard",
    "config_entry",
    "blueprint",
    "assist_pipeline",
    "label",
    "notify_service",
    "dashboard_resource",
    "www_folder",
)

#: What on Spook's list keeps a thing of each kind out: the thing itself,
#: and what it is in. An entity is out with its device, its area or that
#: area's floor, a device with its area or floor, an area with its floor.
#: The rest only by themselves.
EXCLUDED_BY: Mapping[ExcludedKind, tuple[ExclusionKind, ...]] = {
    "entity": ("entity", "device", "area", "floor"),
    "device": ("device", "area", "floor"),
    "area": ("area", "floor"),
    **{kind: (kind,) for kind in _BY_THEIR_OWN_ID},
}

LABEL_ICON = "mdi:ghost-off"

#: Sent after what Spook's list and label keep out was worked out again, and
#: changed, with the kinds that changed. For what follows that without being
#: a repair, like the batteries card.
SIGNAL_EXCLUDED_CHANGED: SignalType[set[ExcludedKind]] = SignalType(
    f"{DOMAIN}_excluded_changed"
)

DATA_EXCLUSIONS: HassKey[Exclusions] = HassKey("spook_exclusions")

# What each issue up right now is about, by the issue ID Home Assistant
# knows it by. Outlives a reload of Spook, which leaves its issues up, so
# they keep their owner while a rule waits for its first look. Not written
# down: after a restart Home Assistant holds the issues from before as
# inactive, and shows none until a look files them again.
DATA_ISSUE_OWNERS: HassKey[dict[str, IssueOwner]] = HassKey("spook_issue_owners")

# What decides whether an entity is excluded: its own labels, its device and
# its area. And its ID, which is how the repairs know it.
_ENTITY_CHANGES = frozenset({"labels", "area_id", "device_id", "entity_id"})

# What decides it for the entities of a device: its labels, its area, and
# the parent it gets both from. A device that becomes a child changes only
# that last one.
_DEVICE_CHANGES = frozenset({"labels", "area_id", "parent_device_id"})

_NOTHING_EXCLUDED: Mapping[ExcludedKind, frozenset[str]] = {
    "entity": frozenset(),
    "device": frozenset(),
    "area": frozenset(),
    **dict.fromkeys(_BY_THEIR_OWN_ID, frozenset()),
}


@dataclass(frozen=True, slots=True)
class IssueOwner:
    """What one issue is about, the way Spook's list holds it.

    The kind and ID the issue was filed under. Putting exactly this on the
    list keeps that one thing out, and its issue goes.

    With what the issue found in it, like the entity IDs an automation
    points at that are not there. Nothing for an issue about the thing
    itself, like an empty area: the thing is the finding.
    """

    kind: ExcludedKind
    thing_id: str
    findings: tuple[str, ...] = ()
    #: What every finding is, said by the repair that found them. None when
    #: it lists no thing in the house, or did not say.
    findings_kind: FindingsKind | None = None


@dataclass(frozen=True, slots=True)
class Carriers:
    """What is excluded itself, not what gets it from there.

    What carries Spook's label, or what is on Spook's own list.
    """

    entity_ids: frozenset[str]
    device_ids: frozenset[str]
    area_ids: frozenset[str]


@callback
def async_label_id(hass: HomeAssistant) -> str | None:
    """Return the ID of Spook's label, or `None` while there is no such label.

    Gone when somebody removed it. Spook does not make it again by itself,
    so nothing is excluded until somebody does, or asks Spook to.
    """
    label_id = async_get_settings(hass).exclusion_label_id
    if label_id is None or lr.async_get(hass).async_get_label(label_id) is None:
        return None

    return label_id


@callback
def async_carriers(hass: HomeAssistant, label_id: str) -> Carriers:
    """Return what carries this label itself."""
    return Carriers(
        entity_ids=frozenset(
            entry.entity_id
            for entry in er.async_entries_for_label(er.async_get(hass), label_id)
        ),
        device_ids=frozenset(
            device.id
            for device in dr.async_entries_for_label(dr.async_get(hass), label_id)
        ),
        area_ids=frozenset(
            area.id for area in ar.async_entries_for_label(ar.async_get(hass), label_id)
        ),
    )


@callback
def _async_listed(hass: HomeAssistant) -> Carriers:
    """Return what is on Spook's own list, the areas of a floor on it too.

    An area on a listed floor counts as listed itself, so it reaches what is
    in it the same way. Moved to another floor, it is out again: Home
    Assistant tells that as a change of the area, which is followed.
    """
    settings = async_get_settings(hass)
    area_registry = ar.async_get(hass)
    areas_on_floors = frozenset(
        area.id
        for floor_id in settings.excluded("floor")
        for area in ar.async_entries_for_floor(area_registry, floor_id)
    )

    return Carriers(
        entity_ids=settings.excluded("entity"),
        device_ids=settings.excluded("device"),
        area_ids=settings.excluded("area") | areas_on_floors,
    )


@callback
def _async_resolve(hass: HomeAssistant) -> Mapping[ExcludedKind, frozenset[str]]:
    """Work out everything that is kept out, from the list and the label.

    From the registries' own indexes, so it costs what is excluded itself,
    not the size of the house.
    """
    settings = async_get_settings(hass)
    by_their_own_id: Mapping[ExcludedKind, frozenset[str]] = {
        kind: settings.excluded(kind) for kind in _BY_THEIR_OWN_ID
    }

    carriers = _async_listed(hass)
    if (label_id := async_label_id(hass)) is not None:
        labelled = async_carriers(hass, label_id)
        carriers = Carriers(
            entity_ids=carriers.entity_ids | labelled.entity_ids,
            device_ids=carriers.device_ids | labelled.device_ids,
            area_ids=carriers.area_ids | labelled.area_ids,
        )

    if not (carriers.entity_ids or carriers.device_ids or carriers.area_ids):
        return {**_NOTHING_EXCLUDED, **by_their_own_id}

    entity_registry = er.async_get(hass)
    device_registry = dr.async_get(hass)

    # An excluded device covers its child devices too, the way Home Assistant
    # itself targets a labelled device: children included.
    device_ids = set(carriers.device_ids)
    for device_id in carriers.device_ids:
        device_ids.update(
            child.id
            for child in dr.async_entries_for_parent_device(device_registry, device_id)
        )

    entity_ids = set(carriers.entity_ids)
    for device_id in device_ids:
        entity_ids.update(
            entry.entity_id
            for entry in er.async_entries_for_device(
                entity_registry, device_id, include_disabled_entities=True
            )
        )

    for area_id in carriers.area_ids:
        entity_ids.update(
            entry.entity_id
            for entry in er.async_entries_for_area(entity_registry, area_id)
        )

        # An entity without an area of its own is where its device is. Home
        # Assistant counts a child device without one where its parent is.
        for device in dr.async_entries_for_area(device_registry, area_id):
            device_ids.add(device.id)
            entity_ids.update(
                entry.entity_id
                for entry in er.async_entries_for_device(
                    entity_registry, device.id, include_disabled_entities=True
                )
                if entry.area_id is None
            )

    return {
        "entity": frozenset(entity_ids),
        "device": frozenset(device_ids),
        "area": carriers.area_ids,
        **by_their_own_id,
    }


class Exclusions:
    """What Spook's list and label keep out right now.

    A repair asks for every issue it files, and files many in one look. So
    this is worked out once whenever the list or the registries change
    something it depends on, and every ask after reads what was worked out.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with nothing excluded."""
        self._hass = hass
        self._excluded = _NOTHING_EXCLUDED

    @callback
    def is_excluded(self, kind: ExcludedKind, thing_id: str) -> bool:
        """Return whether Spook's list or label keeps this one out."""
        return thing_id in self._excluded[kind]

    @callback
    def async_update(self) -> set[ExcludedKind]:
        """Work out again what is excluded, and return the kinds that changed."""
        excluded = _async_resolve(self._hass)
        changed: set[ExcludedKind] = {
            kind
            for kind, thing_ids in excluded.items()
            if thing_ids != self._excluded[kind]
        }
        self._excluded = excluded
        return changed


@callback
def async_get_issue_owners(hass: HomeAssistant) -> dict[str, IssueOwner]:
    """Return what each issue Spook filed since it started is about."""
    return hass.data.setdefault(DATA_ISSUE_OWNERS, {})


@callback
def async_get_exclusions(hass: HomeAssistant) -> Exclusions:
    """Return what is excluded, or nothing for a Spook that was not set up.

    Nothing is for a repair asked to look without Spook having been set up
    around it, which is a test and not a house.
    """
    if (exclusions := hass.data.get(DATA_EXCLUSIONS)) is None:
        exclusions = hass.data[DATA_EXCLUSIONS] = Exclusions(hass)

    return exclusions


@callback
def async_parent_device_id(hass: HomeAssistant, device_id: str) -> str | None:
    """Return the device this one hangs off: its hub, or the device it is part of.

    A device behind a hub that went is gone because the hub is. A part of a
    device that went is gone because the device is.
    """
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        return None

    if isinstance(device, dr.ChildDeviceEntry):
        return device.parent_device_id

    return device.via_device_id


# One question, asked of many devices.
# pylint: disable-next=too-few-public-methods
class UnreachableKeptOut:
    """Which devices that are not reachable Spook's list or label keeps out.

    One rule for the unavailable devices card and X-ray. Kept out is a
    device with every own entity of it excluded, or the device, a device up
    its chain (its hub, or the device it is part of), or the area of any of
    those. A hub that is off on purpose takes what is behind it along, gone
    or not.

    Not for the Zigbee, Z-Wave and Matter check of the happiness: it goes by
    `is_excluded("device", ...)`, without the hubs. A skipped coordinator
    would take every device of its network out of that check.

    Made once for many devices: it reads the list and the label once, and
    only when a device is asked about.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Read nothing yet: most answers have no device that went."""
        self._hass = hass
        self._exclusions = async_get_exclusions(hass)

    @cached_property
    def _label_id(self) -> str | None:
        return async_label_id(self._hass)

    @cached_property
    def _listed_device_ids(self) -> frozenset[str]:
        return async_get_settings(self._hass).excluded("device")

    def _kept_out_itself(self, device: dr.DeviceEntry | dr.ChildDeviceEntry) -> bool:
        """Return whether a device, or the area it is in, is excluded itself.

        On Spook's own list, or carrying Spook's label.
        """
        if device.id in self._listed_device_ids or (
            self._label_id is not None and self._label_id in device.labels
        ):
            return True

        area_id = device.area_id
        if area_id is None and isinstance(device, dr.ChildDeviceEntry):
            parent = dr.async_get(self._hass).async_get(device.parent_device_id)
            area_id = parent.area_id if parent is not None else None

        # The list and the label on areas are worked out already.
        return area_id is not None and self._exclusions.is_excluded("area", area_id)

    def _own_entities(self, device_id: str) -> list[str]:
        """Return the enabled entities of a device that are its own."""
        if (device := dr.async_get(self._hass).async_get(device_id)) is None:
            return []

        return [
            entry.entity_id
            for entry in er.async_entries_for_device(
                er.async_get(self._hass), device_id
            )
            if entry.config_entry_id == device.config_entry_id
        ]

    @callback
    def is_kept_out(
        self, device_id: str, entity_ids: Iterable[str] | None = None
    ) -> bool:
        """Return whether a device is kept out, judged by its own entities.

        Its own: enabled, and of the config entry the device belongs to. A
        template or a helper put on the device is not the device. Read from
        the registry, unless given by one that read them already.

        A device without entities is not kept out by them: nothing of it was
        excluded.
        """
        entity_ids = (
            self._own_entities(device_id) if entity_ids is None else list(entity_ids)
        )
        if entity_ids and all(
            self._exclusions.is_excluded("entity", entity_id)
            for entity_id in entity_ids
        ):
            return True

        # Up the chain, whether those are gone or not: they are excluded
        # either way.
        device_registry = dr.async_get(self._hass)
        visited: set[str] = set()
        current: str | None = device_id
        while current is not None and current not in visited:
            visited.add(current)
            if (device := device_registry.async_get(current)) is None:
                break
            if self._kept_out_itself(device):
                return True
            current = async_parent_device_id(self._hass, current)

        return False


async def async_make_the_label(
    hass: HomeAssistant, *, again: bool = False
) -> str | None:
    """Make Spook's label in the language of the house, and return its ID.

    Once, at setup. `again` makes it even though Spook remembers one, for
    somebody who asked for it back after removing it. Spook never does that
    by itself: making it again would undo what they did.

    A label by that name already there is taken as Spook's own. Most likely
    it is: Spook removed and added again forgets the ID, and the label stays.
    If somebody made it themselves, they made it for this.

    Home Assistant makes a label's ID from its name. Made again under the
    same name it gets the old ID back, unless another label has that by now.
    Under another name, like in another language, it gets another one. Spook
    remembers whichever it got.

    Returns `None` when it made nothing: a label is remembered and not asked
    for `again`, or there is no name to give it.
    """
    settings = async_get_settings(hass)
    if settings.exclusion_label_id is not None and not again:
        return None

    # Home Assistant fills in English for what a language lacks.
    strings = await async_get_translations(
        hass, hass.config.language, "config_panel", {DOMAIN}
    )
    prefix = f"component.{DOMAIN}.config_panel.exclusions.label"
    if (name := strings.get(f"{prefix}.name")) is None:
        LOGGER.debug("Spook found no name for its label, making it next time")
        return None

    label_registry = lr.async_get(hass)
    if (label := label_registry.async_get_label_by_name(name)) is None:
        label = label_registry.async_create(
            name,
            icon=LABEL_ICON,
            description=strings.get(f"{prefix}.description"),
        )

    settings.async_set_exclusion_label_id(label.label_id)
    return label.label_id


@callback
def _entity_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether an entity came, went, or changed what decides it."""
    if event_data["action"] != "update":
        return True

    return not _ENTITY_CHANGES.isdisjoint(event_data["changes"])


@callback
def _device_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether a device came, went, or changed what decides it."""
    if event_data["action"] != "update":
        return True

    return not _DEVICE_CHANGES.isdisjoint(event_data["changes"])


@callback
def _area_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether an area came, went, or changed.

    Home Assistant does not say what changed in an area, so any change is
    one. Putting the areas in another order is not.
    """
    return event_data["action"] != "reorder"


@callback
def _async_move_along(
    hass: HomeAssistant, event_data: er.EventEntityRegistryUpdatedData
) -> None:
    """Move an entity on Spook's own list along to the ID it was renamed to.

    Home Assistant says an entity was renamed in this event alone, so the
    list follows it here, or it would hold a name nothing has any more.
    """
    if event_data["action"] == "update" and "old_entity_id" in event_data:
        async_get_settings(hass).async_rename_excluded_entity(
            event_data["old_entity_id"], event_data["entity_id"]
        )


@callback
def _async_catch_up_on_renames(hass: HomeAssistant) -> None:
    """Move what is on the list along with renames it was not there to see.

    The rename log follows renames from before the exclusions do, and while
    Spook sets up there is a moment the list is loaded and not yet followed.
    A rename in it would leave the list holding a name nothing has any more.

    Only a rename from that moment on. An older one was followed when it
    happened, so an old ID on the list now was put there on purpose, after
    the rename: kept for whatever takes that name next.
    """
    settings = async_get_settings(hass)
    renames = async_get_entity_renames(hass)
    for entity_id in settings.excluded("entity"):
        if (
            rename := renames.async_renamed_to(entity_id)
        ) is not None and rename.renamed_at >= settings.exclusions_unfollowed_since:
            settings.async_rename_excluded_entity(entity_id, rename.entity_id)


async def async_setup_exclusions(
    hass: HomeAssistant, repairs: SpookRepairManager
) -> CALLBACK_TYPE:
    """Make Spook's label if it has none, and follow the list and the label.

    Before the repairs look, so their first look already leaves out what
    is excluded. A change has the repairs it touches look again, and only
    those: a repair about areas does not care about an automation.
    """
    await async_make_the_label(hass)

    exclusions = hass.data[DATA_EXCLUSIONS] = Exclusions(hass)
    exclusions.async_update()

    @callback
    def _label_changed(event_data: Mapping[str, Any]) -> bool:
        """Return whether Spook's own label came or went."""
        return event_data["action"] != "update" and (
            event_data["label_id"] == async_get_settings(hass).exclusion_label_id
        )

    @callback
    def _async_look_again(_: Event | str) -> None:
        """Have the repairs look again that a change in exclusions touches.

        And tell whoever else follows what is excluded.
        """
        if not (changed := exclusions.async_update()):
            return

        async_dispatcher_send(hass, SIGNAL_EXCLUDED_CHANGED, changed)
        for repair in repairs.repairs:
            if repair.excluded_by_label in changed or not changed.isdisjoint(
                repair.excluded_as_well
            ):
                repair.inspect_debouncer.async_schedule_call()

    @callback
    def _async_entity_changed(event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        """Move an excluded entity along with a rename, and look again."""
        _async_move_along(hass, event.data)
        _async_look_again(event)

    stop_following = [
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            _async_entity_changed,
            event_filter=_entity_changed,
        ),
        hass.bus.async_listen(
            dr.EVENT_DEVICE_REGISTRY_UPDATED,
            _async_look_again,
            event_filter=_device_changed,
        ),
        hass.bus.async_listen(
            ar.EVENT_AREA_REGISTRY_UPDATED,
            _async_look_again,
            event_filter=_area_changed,
        ),
        hass.bus.async_listen(
            lr.EVENT_LABEL_REGISTRY_UPDATED,
            _async_look_again,
            event_filter=_label_changed,
        ),
        # Another label is Spook's now. Made just now, Home Assistant told
        # about it before Spook remembered its ID, so the filter above let it
        # pass by. Adopted, nobody told about it at all.
        async_dispatcher_connect(
            hass, SIGNAL_EXCLUSION_LABEL_CHANGED, _async_look_again
        ),
        async_dispatcher_connect(hass, SIGNAL_EXCLUSIONS_CHANGED, _async_look_again),
    ]

    # Once followed, so a rename from here on is not missed either way.
    _async_catch_up_on_renames(hass)

    @callback
    def _async_stop() -> None:
        """Stop following, and exclude nothing for a Spook that went."""
        for stop in stop_following:
            stop()

        async_get_settings(hass).exclusions_unfollowed_since = dt_util.utcnow()

        if hass.data.get(DATA_EXCLUSIONS) is exclusions:
            del hass.data[DATA_EXCLUSIONS]

    return _async_stop
