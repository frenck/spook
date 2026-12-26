"""Spook - Your homie. X-ray: what uses what, for every device at once.

The places of the house, read once: what every automation, script, scene,
group, helper, template entity and dashboard names. Read by the readers
behind `spook__find_usages` and the unknown-reference repairs, see
`usage_finding.async_sources`, and turned around once, so asking what uses a
device is a lookup, not another walk of the house.

Kept, and checked at every ask rather than trusted to events: what each
place is read from is taken again, which is cheap, and only a place no
longer made of the very same objects is read again. A missed event can not
leave a wrong answer behind. The events are only for the tick: a page that
shows what uses a device hears a moment later that this may have changed.

A place uses a device directly, by naming it or one of its entities, or
through an area, floor or label the device is in. The two are kept apart:
an automation that switches off the kitchen uses the kitchen's lamp, but it
does not name it. What reaches a device through an area is what Home
Assistant itself reaches when it is handed that area as a target: see
`_ways_in`.

What a place hides, it says: a template that works out its target when it
runs, one Spook could not read, an automation Home Assistant could not
load. Nothing is guessed: what is not read is said to be not read.
"""

from __future__ import annotations

import asyncio
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components import automation, script
from homeassistant.components.automation import EVENT_AUTOMATION_RELOADED
from homeassistant.config_entries import SIGNAL_CONFIG_ENTRY_CHANGED
from homeassistant.const import (
    ATTR_ENTITY_ID,
    EVENT_LOVELACE_UPDATED,
    EVENT_STATE_CHANGED,
    STATE_OFF,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.normalized_name_base_registry import normalize_name
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER
from ..llm_tools.base import async_on_put_away
from ..references.entity_filtering import async_filter_known_device_ids
from ..repairs import INSPECTION_YIELD_INTERVAL
from ..usage.finding import (
    UNSURE_CALLS_WORKED_OUT,
    Place,
    async_sources,
    dashboard_edit_url,
    normalized_names_of,
    reads_helper,
)
from ..usage.roles import ROLES
from ..usage.target_touching import async_touches
from .model import (
    LINK_THROUGH,
    Model,
    async_get_xray,
    entity_page,
    person_icon,
    way_home,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, State

    from ..usage.finding import Source
    from ..usage.roles import Role
    from ..usage.target_touching import Touches

DATA_XRAY_USAGE: HassKey[XrayUsage] = HassKey("spook_xray_usage")

# The kinds of places, in the order an answer groups them in. A template
# helper and a template entity from YAML are `template`, the way
# `spook__find_usages` names them.
KINDS: Final = (
    "automation",
    "script",
    "scene",
    "group",
    "helper",
    "template",
    "dashboard",
)

# Why a place is off, when it is.
OFF_SWITCHED_OFF: Final = "switched_off"
OFF_FAILED_TO_LOAD: Final = "failed_to_load"
OFF_DISABLED: Final = "disabled"

# The kinds of registry entries a place reaches a device through.
_WAY_KINDS: Final = ("area", "floor", "label")

# How long the tick waits for more changes. Saving an automation reloads
# it, and saving a dashboard says so twice.
_TICK_COOLDOWN: Final = 1.0

# Where the places come from, by the domain of their entity: their coming
# and going says one was added, removed or reloaded. Scripts and groups say
# nothing else when they reload.
_PLACE_DOMAINS: Final = frozenset(
    {"automation", "script", "scene", "group", "template"}
)

# What a change to a registry entry has to touch to change an answer: who
# reaches a device through an area, floor or label, or what they are
# called (hidden entities, settings and diagnostics are left out of some of
# those), what is behind a hub and which devices are twins, and how many
# automations and scripts are disabled, so not read.
_WAY_FIELDS: Final = frozenset(
    {
        "aliases",
        "area_id",
        "connections",
        "device_id",
        "disabled_by",
        "entity_category",
        "floor_id",
        "hidden_by",
        "identifiers",
        "labels",
        "name",
        "via_device_id",
    }
)

type PlaceKey = tuple[str, str]


@dataclass(frozen=True, slots=True)
class Usages:
    """Every place of the house, and who names what, at one moment.

    `by_value` holds, per kind of thing, each value as written and the
    places that name it. `by_name` the same for the areas, floors and
    labels, by the value normalized: a template can name one by its name
    or an alias, in any case and spacing. Together they find what
    `usage_finding._matches` finds, without asking every place.
    """

    places: dict[PlaceKey, Place]
    by_value: dict[str, dict[str, frozenset[PlaceKey]]]
    by_name: dict[str, dict[str, frozenset[PlaceKey]]]
    #: The dashboards that would not load, by URL path.
    unreadable_dashboards: frozenset[str] = frozenset()
    #: The dashboards Home Assistant draws by itself, without a
    #: configuration to read, like the Overview before it is taken over.
    drawn_by_home_assistant: frozenset[str] = frozenset()
    #: Goes up every time a place changed.
    version: int = 0

    def naming(
        self, kind: str, reference: str, also_called: frozenset[str] = frozenset()
    ) -> set[PlaceKey]:
        """Return the places that name a thing: by its ID, or its name or an alias."""
        found = set(self.by_value.get(kind, {}).get(reference, ()))
        by_name = self.by_name.get(kind, {})
        for name in also_called:
            found.update(by_name.get(name, ()))
        return found


def _turned_around(
    places: Mapping[PlaceKey, Place],
) -> tuple[
    dict[str, dict[str, frozenset[PlaceKey]]], dict[str, dict[str, frozenset[PlaceKey]]]
]:
    """Return who names what: by each value as written, and by name."""
    by_value: dict[str, dict[str, set[PlaceKey]]] = defaultdict(
        lambda: defaultdict(set)
    )
    by_name: dict[str, dict[str, set[PlaceKey]]] = defaultdict(lambda: defaultdict(set))
    for key, place in places.items():
        for kind, values in place.named.items():
            for value in values:
                by_value[kind][value].add(key)
                if kind in _WAY_KINDS:
                    by_name[kind][normalize_name(value)].add(key)

    return (
        {
            kind: {v: frozenset(k) for v, k in found.items()}
            for kind, found in by_value.items()
        },
        {
            kind: {v: frozenset(k) for v, k in found.items()}
            for kind, found in by_name.items()
        },
    )


@dataclass(slots=True)
class _Telling:
    """What the subscribers are told of, and since when there is anything to tell."""

    #: Whether anybody asked yet. Until then nothing is read, and there is
    #: nothing to tell. From the first ask on, also while that first read
    #: runs: a change in the middle of it is looked at after.
    asked: bool = False
    #: Something changed that the subscribers were not told of yet. A place
    #: read again, also when an ask got to it before the tick: the
    #: subscribers that did not ask were not told. Or an answer changed
    #: without a place changing: a registry change changes who a place
    #: reaches, switching an automation off or disabling a helper why it is
    #: off. Said in the next tick, once.
    untold: bool = False
    #: How many changes were heard, to tell one heard while a check runs.
    heard: int = 0


class XrayUsage:
    """The places of the house, read when first asked, checked at every ask."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading anything yet."""
        self.hass = hass
        self._lock = asyncio.Lock()
        self._kept: dict[PlaceKey, tuple[Source, Place]] = {}
        self._usages: Usages | None = None
        self._unsubscribe: list[CALLBACK_TYPE] = []
        self._tick = Debouncer(
            hass,
            LOGGER,
            cooldown=_TICK_COOLDOWN,
            immediate=False,
            function=self._async_check,
        )
        self._telling = _Telling()

    async def async_usages(self) -> Usages:
        """Return the places of the house, read again where they changed."""
        self._telling.asked = True
        async with self._lock:
            return await self._async_refresh()

    async def _async_refresh(self) -> Usages:
        """Take what every place is read from, and read the ones that changed."""
        unreadable: set[str] = set()
        drawn: set[str] = set()
        sources = await async_sources(
            self.hass,
            unreadable_dashboards=unreadable,
            drawn_by_home_assistant=drawn,
        )

        kept: dict[PlaceKey, tuple[Source, Place]] = {}
        changed = len(sources) != len(self._kept)
        read = 0
        for source in sources:
            known = self._kept.get(source.key)
            if known is not None and known[0].is_made_of(source.made_of):
                kept[source.key] = known
                continue

            # The first read of a large house reads every template in it:
            # the event loop gets a turn now and then, like the repairs give.
            if read and read % INSPECTION_YIELD_INTERVAL == 0:
                await asyncio.sleep(0)
            read += 1
            changed = True
            kept[source.key] = (source, await source.read())

        usages = self._usages
        if (
            usages is None
            or changed
            or kept.keys() != self._kept.keys()
            or usages.unreadable_dashboards != unreadable
            or usages.drawn_by_home_assistant != drawn
        ):
            places = {key: place for key, (_source, place) in kept.items()}
            by_value, by_name = _turned_around(places)
            usages = Usages(
                places=places,
                by_value=by_value,
                by_name=by_name,
                unreadable_dashboards=frozenset(unreadable),
                drawn_by_home_assistant=frozenset(drawn),
                version=0 if usages is None else usages.version + 1,
            )
            self._telling.untold |= self._usages is not None

        self._kept = kept
        self._usages = usages
        return usages

    @callback
    def async_start(self) -> None:
        """Follow what may change what uses what, for the tick."""
        bus = self.hass.bus
        self._unsubscribe = [
            bus.async_listen(EVENT_AUTOMATION_RELOADED, self._async_heard),
            bus.async_listen("scene_reloaded", self._async_heard),
            bus.async_listen(EVENT_LOVELACE_UPDATED, self._async_heard),
            # Template entities from YAML are sensors and the like, not
            # `template.` anything, so their reload is the one to hear.
            bus.async_listen("event_template_reloaded", self._async_heard),
            bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_heard,
                event_filter=_members_changed,
            ),
            bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_heard,
                event_filter=_place_came_or_went,
            ),
            bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_answer_changed,
                event_filter=_switched_on_or_off,
            ),
            async_dispatcher_connect(
                self.hass, SIGNAL_CONFIG_ENTRY_CHANGED, self._async_entry_changed
            ),
            *(
                bus.async_listen(
                    event, self._async_answer_changed, event_filter=filter_
                )
                for event, filter_ in (
                    (ar.EVENT_AREA_REGISTRY_UPDATED, None),
                    (fr.EVENT_FLOOR_REGISTRY_UPDATED, None),
                    (lr.EVENT_LABEL_REGISTRY_UPDATED, None),
                    (dr.EVENT_DEVICE_REGISTRY_UPDATED, _changes_a_way_in),
                    (er.EVENT_ENTITY_REGISTRY_UPDATED, _changes_a_way_in),
                )
            ),
        ]

    @callback
    def async_stop(self) -> None:
        """Stop following, and forget the places, for Spook going."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe = []
        self._tick.async_shutdown()
        self._kept = {}
        self._usages = None
        self._telling = _Telling()
        if self.hass.data.get(DATA_XRAY_USAGE) is self:
            del self.hass.data[DATA_XRAY_USAGE]

    @callback
    def _async_heard(self, *_: Any) -> None:
        """Check in a moment whether a place changed, once somebody asked."""
        if self._telling.asked:
            self._telling.heard += 1
            self._tick.async_schedule_call()

    @callback
    def _async_answer_changed(self, *_: Any) -> None:
        """Tick in a moment: an answer changed, without a place changing.

        Who reaches what through an area, or why a place is off.
        """
        if self._telling.asked:
            self._telling.untold = True
            self._async_heard()

    @callback
    def _async_entry_changed(self, _change: Any, entry: ConfigEntry) -> None:
        """Check in a moment, and tick for a helper: it may be off now."""
        if reads_helper(entry):
            self._async_answer_changed()
        else:
            self._async_heard()

    async def _async_check(self) -> None:
        """Tick when a place changed since the last tick, or an answer did."""
        if not self._telling.asked:
            return

        heard = self._telling.heard
        await self.async_usages()
        if self._telling.untold:
            self._telling.untold = False
            async_get_xray(self.hass).async_note_usages_changed()

        # Heard while this check ran: it may have read the place before the
        # change. The debouncer drops a call that comes due while a check
        # runs, so ask for one more.
        if self._telling.heard != heard:
            self._tick.async_schedule_call()


@callback
def _place_came_or_went(event_data: Mapping[str, Any]) -> bool:
    """Return whether an automation, script, scene or group came or went."""
    if event_data["old_state"] is not None and event_data["new_state"] is not None:
        return False
    return event_data["entity_id"].partition(".")[0] in _PLACE_DOMAINS


def _members_of(state: State | None) -> list[Any] | tuple[Any, ...] | None:
    """Return the members a group's state lists, if it lists any.

    Like the repair about unknown members reads them: another entity can
    have an `entity_id` of a single one, and that is no list of members.
    """
    if state is None:
        return None
    members = state.attributes.get(ATTR_ENTITY_ID)
    return members if isinstance(members, (list, tuple)) else None


@callback
def _members_changed(event_data: Mapping[str, Any]) -> bool:
    """Return whether a group lists other members now, like after `group.set`."""
    old_members = _members_of(event_data["old_state"])
    new_members = _members_of(event_data["new_state"])
    return (
        old_members is not None
        and new_members is not None
        and old_members != new_members
    )


@callback
def _switched_on_or_off(event_data: Mapping[str, Any]) -> bool:
    """Return whether an automation was switched on or off."""
    old, new = event_data["old_state"], event_data["new_state"]
    return (
        old is not None
        and new is not None
        and event_data["entity_id"].startswith(f"{automation.DOMAIN}.")
        and (old.state == STATE_OFF) != (new.state == STATE_OFF)
    )


@callback
def _changes_a_way_in(event_data: Mapping[str, Any]) -> bool:
    """Return whether a change to a device or entity changes how it is reached."""
    if event_data["action"] != "update" or "old_entity_id" in event_data:
        return True
    return not _WAY_FIELDS.isdisjoint(event_data["changes"])


@callback
def async_get_xray_usage(hass: HomeAssistant) -> XrayUsage:
    """Return the places of the house, following them from the first ask.

    Stopped with Spook's tools, like the model of the home.
    """
    if (usage := hass.data.get(DATA_XRAY_USAGE)) is None:
        usage = hass.data[DATA_XRAY_USAGE] = XrayUsage(hass)
        usage.async_start()
        async_on_put_away(hass, usage.async_stop)
    return usage


@dataclass(slots=True)
class _Ways:
    """The areas, floors and labels through which a place reaches something."""

    areas: set[str] = field(default_factory=set)
    floors: set[str] = field(default_factory=set)
    labels: set[str] = field(default_factory=set)

    def all(self) -> list[tuple[str, str]]:
        """Return each way in, as kind and ID, the same order every time."""
        return [
            *(("area", area) for area in sorted(self.areas)),
            *(("floor", floor) for floor in sorted(self.floors)),
            *(("label", label) for label in sorted(self.labels)),
        ]


def _reached_indirectly(entry: er.RegistryEntry) -> bool:
    """Return whether Home Assistant reaches an entity through its device or area.

    Not a hidden one, nor a setting or a diagnostic one: Home Assistant
    leaves those out of a target that names a device, an area, a floor, or
    a label on a device or an area (`helpers/target.py`).
    """
    return entry.hidden_by is None and entry.entity_category is None


def _room(model: Model, device_id: str | None) -> str | None:
    """Return the area Home Assistant has a device in, if any.

    Not the area of a twin it is drawn in: Home Assistant has it in none,
    so no area reaches it.
    """
    if device_id is None or (device := model.devices.get(device_id)) is None:
        return None
    return None if device.area_inherited or device.area_from_whole else device.area_id


def _device_labels(
    model: Model, device_registry: dr.DeviceRegistry, device_id: str
) -> set[str]:
    """Return the labels that reach a device: its own, and those of the device it is part of.

    Home Assistant takes the parts along with a device a label is on, the
    same as with a device a target names. Never the other way around.
    """
    labels: set[str] = set()
    device = model.devices.get(device_id)
    for reaching in (device_id, device.part_of if device is not None else None):
        if reaching and (entry := device_registry.async_get(reaching)):
            labels.update(entry.labels)
    return labels


def _add_entity_ways(
    ways: _Ways,
    model: Model,
    device_registry: dr.DeviceRegistry,
    entry: er.RegistryEntry,
) -> None:
    """Add the areas and labels that reach one entity, see `async_ways_in`."""
    # A label right on it reaches it, a setting or a diagnostic too. Not a
    # hidden one: Home Assistant leaves those out of every label.
    if entry.hidden_by is None:
        ways.labels.update(entry.labels)
    if not _reached_indirectly(entry):
        return

    if (area_id := entry.area_id or _room(model, entry.device_id)) is not None:
        ways.areas.add(area_id)
    # A label on its device reaches it too, even when it is in another room.
    if entry.device_id:
        ways.labels.update(_device_labels(model, device_registry, entry.device_id))


@callback
def async_ways_in(
    hass: HomeAssistant,
    model: Model,
    device_ids: Iterable[str],
    entity_ids: Iterable[str],
) -> _Ways:
    """Return the areas, floors and labels that reach these devices or entities.

    The way Home Assistant resolves a target, held against it by a test. An
    area reaches a device in it, an entity in it, and an entity of a device
    in it that has no area of its own. A floor reaches what its areas
    reach. A label reaches the areas it is on, the devices it is on with
    their parts, and the entities of those. A label right on an entity
    reaches it, also a setting or a diagnostic one. A hidden entity, no
    label reaches. A setting or a diagnostic one, nothing else does.
    """
    ways = _Ways()
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    for device_id in device_ids:
        if (area_id := _room(model, device_id)) is not None:
            ways.areas.add(area_id)
        ways.labels.update(_device_labels(model, device_registry, device_id))

    for entity_id in entity_ids:
        if (entry := entity_registry.async_get(entity_id)) is not None:
            _add_entity_ways(ways, model, device_registry, entry)

    area_registry = ar.async_get(hass)
    for area_id in list(ways.areas):
        if (area := area_registry.async_get_area(area_id)) is None:
            ways.areas.discard(area_id)
            continue
        if area.floor_id is not None:
            ways.floors.add(area.floor_id)
        ways.labels.update(area.labels)

    return ways


@callback
def _async_way_entry(
    hass: HomeAssistant, kind: str, way_id: str
) -> ar.AreaEntry | fr.FloorEntry | lr.LabelEntry | None:
    """Return the registry entry of an area, floor or label."""
    if kind == "area":
        return ar.async_get(hass).async_get_area(way_id)
    if kind == "floor":
        return fr.async_get(hass).async_get_floor(way_id)
    return lr.async_get(hass).async_get_label(way_id)


@dataclass(slots=True)
class _Use:
    """How one place uses what was asked about."""

    entities: set[str] = field(default_factory=set)
    device: bool = False
    devices: set[str] = field(default_factory=set)
    through: list[tuple[str, str]] = field(default_factory=list)
    #: Behind a hub only: whether all it touches there is in another network.
    another_network: bool | None = None
    #: Behind a hub, through an area, floor or label only: how many things
    #: it reaches that way are behind the hub, and of how many in all.
    share: tuple[int, int] | None = None
    #: What what it names does there, see `usage/roles.py`.
    roles: set[Role] = field(default_factory=set)


@callback
def _async_direct(
    usages: Usages, device_ids: Iterable[str], entity_ids: Iterable[str]
) -> dict[PlaceKey, _Use]:
    """Return the places that name a device, or one of the entities, themselves."""
    uses: dict[PlaceKey, _Use] = defaultdict(_Use)
    for device_id in device_ids:
        for key in usages.naming("device", device_id):
            uses[key].device = True
            uses[key].roles |= usages.places[key].roles_of("device", device_id)
    for entity_id in entity_ids:
        for key in usages.naming("entity", entity_id):
            uses[key].entities.add(entity_id)
            uses[key].roles |= usages.places[key].roles_of("entity", entity_id)
    return uses


@callback
def _async_through(
    reached: _ReachedByWay,
    usages: Usages,
    ways: _Ways,
    asked: Iterable[str],
    uses: dict[PlaceKey, _Use],
) -> None:
    """Add the places that reach one of the entities asked about through an area, floor or label.

    A place whose steps only touch some entities there, like a moisture
    trigger on the kitchen, reaches only those: see `_async_place_touches`.
    """
    asked = set(asked)
    for kind, way_id in ways.all():
        for key in _async_naming_way(reached.hass, usages, kind, way_id):
            touches = _async_place_touches(
                reached.hass, usages.places[key], kind, way_id
            )
            if touches is not None and reached.entities(
                kind, way_id, touches
            ).isdisjoint(asked):
                continue
            uses[key].through.append((kind, way_id))
            uses[key].roles |= _async_way_roles(
                reached.hass,
                usages.places[key],
                kind,
                way_id,
                lambda touches, kind=kind, way_id=way_id: (
                    not reached.entities(kind, way_id, touches).isdisjoint(asked)
                ),
            )


@callback
def _async_naming_way(
    hass: HomeAssistant, usages: Usages, kind: str, way_id: str
) -> Iterable[PlaceKey]:
    """Return the places that name an area, floor or label, by ID, name or alias."""
    if (entry := _async_way_entry(hass, kind, way_id)) is None:
        return ()
    return usages.naming(kind, way_id, normalized_names_of(entry))


@callback
def _async_way_roles(
    hass: HomeAssistant,
    place: Place,
    kind: str,
    way_id: str,
    reaches: Callable[[Touches], bool],
) -> frozenset[Role]:
    """Return the roles of an area, floor or label in a place, by its ID, name or alias.

    Only those whose steps can touch what is asked about in there, see
    `usage_finding._touches_by_role`: a moisture trigger on the kitchen
    does not start on its lamps, when an action switches them off.
    """
    if place.role_of_all is not None:
        return frozenset({place.role_of_all})

    entry = _async_way_entry(hass, kind, way_id)
    also_called = normalized_names_of(entry) if entry is not None else frozenset()
    found: set[Role] = set()
    for value in place.named.get(kind, ()):
        if value != way_id and normalize_name(value) not in also_called:
            continue
        by_role = place.role_touches.get((kind, value), {})
        found.update(
            role
            for role in place.roles.get((kind, value), ())
            if (touches := by_role.get(role)) is None or reaches(touches)
        )
    return frozenset(found)


@callback
def _async_place_touches(
    hass: HomeAssistant, place: Place, kind: str, way_id: str
) -> Touches | None:
    """Return what a place can touch through one area, floor or label, None for anything.

    What all its steps that name it can touch, by its ID, name or alias.
    None as soon as one of those takes whatever is in there.
    """
    if not place.touches:
        return None

    entry = _async_way_entry(hass, kind, way_id)
    also_called = normalized_names_of(entry) if entry is not None else frozenset()
    found: set[tuple[str, str | None]] = set()
    for value in place.named.get(kind, ()):
        if value != way_id and normalize_name(value) not in also_called:
            continue
        if (touches := place.touches.get((kind, value))) is None:
            return None
        found |= touches
    return frozenset(found) if found else None


@dataclass(slots=True)
class _ReachedByWay:
    """What each area, floor or label reaches, for what a place can touch, each resolved once."""

    hass: HomeAssistant
    model: Model
    known: dict[tuple[str, str, Touches | None], tuple[set[str], set[str]]] = field(
        default_factory=dict
    )

    def reach(
        self, kind: str, way_id: str, touches: Touches | None = None
    ) -> tuple[set[str], set[str]]:
        """Return the devices and entities, see `_async_reached_by_way`."""
        if (kind, way_id, touches) not in self.known:
            self.known[(kind, way_id, touches)] = _async_reached_by_way(
                self.hass, self.model, kind, way_id, touches
            )
        return self.known[(kind, way_id, touches)]

    def entities(self, kind: str, way_id: str, touches: Touches | None) -> set[str]:
        """Return the entities only, see `reach`."""
        return self.reach(kind, way_id, touches)[1]


def _off(hass: HomeAssistant, place: Place) -> str | None:
    """Return why a place does nothing right now, if it does not.

    Read now, not kept: switching an automation off changes nothing it
    names. An automation or script that is disabled in the entity registry
    is not loaded at all, so it is no place here: see `not_read`.
    """
    if place.failed:
        return OFF_FAILED_TO_LOAD
    if place.kind == automation.DOMAIN:
        state = hass.states.get(place.id)
        if state is not None and state.state == STATE_OFF:
            return OFF_SWITCHED_OFF
    if place.config_entry_id is not None:
        entry = hass.config_entries.async_get_entry(place.config_entry_id)
        if entry is not None and entry.disabled_by is not None:
            return OFF_DISABLED
    return None


def _edit_url(hass: HomeAssistant, place: Place, use: _Use) -> str | None:
    """Return where to edit a place in Home Assistant."""
    if place.kind == "dashboard":
        if use.entities:
            return dashboard_edit_url(place, "entity", use.entities)
        if use.through:
            # The view may name it by its name or an alias, like it is found.
            kind, way_id = use.through[0]
            entry = _async_way_entry(hass, kind, way_id)
            return dashboard_edit_url(
                place,
                kind,  # type: ignore[arg-type]
                {way_id},
                normalized_names_of(entry) if entry is not None else frozenset(),
            )
        return dashboard_edit_url(place, "entity", ())
    if place.edit_url is not None:
        return place.edit_url
    # A group or helper with an entity has its settings there. A helper with
    # more than one is named by all of them: each has the same settings.
    if "." in place.id:
        return entity_page(place.id.split(", ")[0], None)
    return None


@callback
def _async_row(
    hass: HomeAssistant, place: Place, use: _Use, names: Mapping[tuple[str, str], str]
) -> dict[str, Any]:
    """Return one place the way an answer shows it."""
    return {
        "id": place.id,
        "name": place.name,
        "edit_url": _edit_url(hass, place, use),
        "off": _off(hass, place),
        "blueprint": place.blueprint,
        "device": use.device,
        "entities": sorted(use.entities),
        "through": [
            {"kind": kind, "id": way_id, "name": names.get((kind, way_id), way_id)}
            for kind, way_id in use.through
        ],
        "unsure": sorted(place.unsure),
        "roles": [role for role in ROLES if role in use.roles],
    }


@callback
def _async_grouped(
    hass: HomeAssistant, usages: Usages, uses: Mapping[PlaceKey, _Use]
) -> dict[str, list[dict[str, Any]]]:
    """Return the places by kind, in the order of `KINDS`, by name within each."""
    names: dict[tuple[str, str], str] = {}
    for use in uses.values():
        for kind, way_id in use.through:
            if (kind, way_id) not in names:
                entry = _async_way_entry(hass, kind, way_id)
                names[(kind, way_id)] = entry.name if entry is not None else way_id

    grouped: dict[str, list[dict[str, Any]]] = {kind: [] for kind in KINDS}
    for key, use in uses.items():
        place = usages.places[key]
        row = _async_row(hass, place, use, names)
        if use.devices:
            row["devices"] = sorted(use.devices)
        if use.another_network is not None:
            row["another_network"] = use.another_network
        if use.share is not None:
            row["behind"], row["of"] = use.share
        grouped[place.kind].append(row)

    for rows in grouped.values():
        rows.sort(key=lambda row: (row["name"].casefold(), row["id"]))
    return grouped


def twins_of(model: Model, device_id: str) -> tuple[str, ...]:
    """Return a device and the devices that are the same physical thing."""
    device = model.devices[device_id]
    return (device.id, *(twin for twin in device.same_as if twin in model.devices))


def leader_of(model: Model, device_id: str) -> str:
    """Return the device that stands for the physical thing, the way the overview draws it."""
    return model.devices[device_id].twin_of or device_id


def entities_of(model: Model, device_ids: Iterable[str]) -> list[str]:
    """Return the entities of devices."""
    return [
        entity_id
        for device_id in device_ids
        for entity_id in model.devices[device_id].entity_ids
    ]


def behind(model: Model, device_id: str) -> set[str]:
    """Return what goes when a thing goes: what connects through it, and parts.

    Through it or any of its twins, all the way down: a sensor through a
    router through the coordinator goes with the coordinator. The parts
    of all of those, and their twins too: a plug the router also sees is
    the same thing as the client behind the access point. The thing itself
    and its twins are not in it.
    """
    return _walk(model, set(twins_of(model, device_id)), into_twins=True)


def behind_in_its_own_network(model: Model, device_id: str) -> set[str]:
    """Return what in `behind` connects through the thing in its own network.

    What connects through it, or a part of it, without passing a twin on
    the way: the 31 devices of a Zigbee coordinator go with it for sure.
    The twins of those are the same things, so they go too. What connects
    through such a twin, in the network of another integration, is not in
    it: the Hue lights behind a bridge that is a Wi-Fi client of an access
    point. The bridge may well find another access point.
    """
    itself = set(twins_of(model, device_id))
    found = _walk(model, itself, into_twins=False)
    found.update(
        twin
        for other in list(found)
        for twin in model.devices[other].same_as
        if twin in model.devices
    )
    return found - itself


def _hub_places(model: Model, usages: Usages, own_network: set[str]) -> set[PlaceKey]:
    """Return the places that lean on a hub for sure, through what is behind it.

    The places that name one of what connects through it in its own network,
    or a part, or one of their entities: `behind_in_its_own_network`. Not
    what is only past a twin in another network, that may find another way,
    and not what only reaches it through an area, floor or label. For a hub
    nothing names itself, this is the headline of its own page.
    """
    # The places of `_async_direct`, without what each does with it: only
    # how many are asked, on every read of the lens.
    places: set[PlaceKey] = set()
    for device_id in own_network:
        places.update(usages.naming("device", device_id))
    for entity_id in entities_of(model, own_network):
        places.update(usages.naming("entity", entity_id))
    return places


def _walk(model: Model, start: set[str], *, into_twins: bool) -> set[str]:
    """Return what connects through these devices, and their parts, all the way down."""
    found: set[str] = set()
    waiting = deque(start)
    seen = set(start)
    while waiting:
        device = model.devices[waiting.popleft()]
        steps = (*device.behind, *device.parts)
        if into_twins:
            steps = (*steps, *device.same_as)
        for next_id in steps:
            if next_id in seen or next_id not in model.devices:
                continue
            seen.add(next_id)
            found.add(next_id)
            waiting.append(next_id)
    return found


@dataclass(frozen=True, slots=True)
class NotRead:
    """What an answer about what uses what did not read, and why."""

    #: The dashboards that would not load.
    dashboards_not_loaded: tuple[str, ...]
    #: The dashboards Home Assistant draws by itself, without a
    #: configuration: those show what it decides, when it is opened.
    dashboards_drawn_by_home_assistant: tuple[str, ...]
    #: The automations and scripts disabled in the entity registry: Home
    #: Assistant does not load them, so there is nothing to read.
    disabled: dict[str, int]
    #: The places that work out part of what they use only when they run,
    #: as kind, ID, name and why. Whether they use what was asked about,
    #: only running tells, so an answer that leaves them out says them here.
    unsure: tuple[tuple[str, str, str, tuple[str, ...]], ...]

    def as_dict(self) -> dict[str, Any]:
        """Return it the way an answer says it."""
        return {
            "dashboards_not_loaded": list(self.dashboards_not_loaded),
            "dashboards_drawn_by_home_assistant": list(
                self.dashboards_drawn_by_home_assistant
            ),
            "disabled": self.disabled,
            "unsure": [
                {"kind": kind, "id": place_id, "name": name, "unsure": list(why)}
                for kind, place_id, name, why in self.unsure
            ],
            # Only automations and scripts are read for a device by its ID,
            # like `spook__find_usages`. Template entities from YAML are
            # read for their areas, floors and labels only.
            "devices_read_in": [automation.DOMAIN, script.DOMAIN],
            "yaml_template_entities_read_for": list(_WAY_KINDS),
        }


@callback
def async_not_read(hass: HomeAssistant, usages: Usages) -> NotRead:
    """Return what was not read, to say with every answer."""
    disabled: dict[str, int] = {automation.DOMAIN: 0, script.DOMAIN: 0}
    for entry in er.async_get(hass).entities.values():
        if entry.domain in disabled and entry.disabled_by is not None:
            disabled[entry.domain] += 1
    return NotRead(
        dashboards_not_loaded=tuple(sorted(usages.unreadable_dashboards)),
        dashboards_drawn_by_home_assistant=tuple(
            sorted(usages.drawn_by_home_assistant)
        ),
        disabled=disabled,
        unsure=tuple(
            sorted(
                (place.kind, place.id, place.name, tuple(sorted(place.unsure)))
                for place in usages.places.values()
                if place.unsure
            )
        ),
    )


@callback
def _async_behind_uses(
    model: Model, usages: Usages, gone_too: Iterable[str]
) -> dict[PlaceKey, _Use]:
    """Return the places that name something behind a hub, with what they name."""
    uses: dict[PlaceKey, _Use] = defaultdict(_Use)
    for other in sorted(gone_too):
        named = _async_direct(usages, (other,), model.devices[other].entity_ids)
        for key, use in named.items():
            uses[key].devices.add(leader_of(model, other))
            uses[key].entities.update(use.entities)
            uses[key].device |= use.device
            uses[key].roles |= use.roles
    return uses


@callback
def _async_behind_reached(
    hass: HomeAssistant,
    model: Model,
    usages: Usages,
    gone_too: set[str],
    named: Mapping[PlaceKey, _Use],
) -> dict[PlaceKey, _Use]:
    """Return the places that reach something behind a hub through an area, floor or label.

    The places that also name something behind it are in `named` already:
    those break for certain, and are left out here. What their steps do
    through an area, floor or label is added to their roles there.

    For each place, how many of the things it reaches through all its
    areas, floors and labels are behind the hub, and of how many: one plug
    of six in the room is not the whole room.
    """
    gone_things = {leader_of(model, other) for other in gone_too}
    ways = async_ways_in(hass, model, gone_too, entities_of(model, gone_too))

    uses: dict[PlaceKey, _Use] = defaultdict(_Use)
    for kind, way_id in ways.all():

        def reaches(
            touches: Touches | None, kind: str = kind, way_id: str = way_id
        ) -> bool:
            """Return whether steps touching this reach something behind the hub."""
            return bool(
                _async_reached_by_way(hass, model, kind, way_id, touches)[0] & gone_too
            )

        for key in _async_naming_way(hass, usages, kind, way_id):
            place = usages.places[key]
            if key not in named:
                uses[key].through.append((kind, way_id))
                uses[key].roles |= _async_way_roles(hass, place, kind, way_id, reaches)
                continue

            # A place that names something behind the hub and reaches more
            # of it through a room: what it does there counts too, when its
            # steps touch what is behind the hub there.
            if reaches(_async_place_touches(hass, place, kind, way_id)):
                named[key].roles |= _async_way_roles(hass, place, kind, way_id, reaches)

    _async_share(hass, model, usages, uses, gone_things)
    # A place whose steps touch nothing behind the hub there, like a
    # moisture trigger on a room of lamps, does not reach it.
    return {key: use for key, use in uses.items() if use.devices}


@callback
def _async_share(
    hass: HomeAssistant,
    model: Model,
    usages: Usages,
    uses: Mapping[PlaceKey, _Use],
    gone_things: set[str],
) -> None:
    """Say for each place how many of the things it reaches go, and of how many.

    Every area, floor and label the place names counts for `of`, also those
    with nothing behind the hub. Each one resolved once. A thing is a
    device by the one that stands for it, or an entity without a device.
    """
    things_through: dict[tuple[str, str, Touches | None], set[str]] = {}
    for key, use in uses.items():
        place = usages.places[key]
        reaching: set[str] = set()
        for way_in in {*use.through, *_async_resolve_ways(hass, place)}:
            way = (*way_in, _async_place_touches(hass, place, *way_in))
            if way not in things_through:
                devices, entities = _async_reached_by_way(hass, model, *way)
                things_through[way] = {
                    *(leader_of(model, device) for device in devices),
                    *(
                        entity_id
                        for entity_id in entities
                        if (entity := model.entities.get(entity_id)) is None
                        or entity.device_id is None
                    ),
                }
            reaching |= things_through[way]
        use.devices = reaching & gone_things
        use.share = (len(use.devices), len(reaching))


@callback
def _async_behind(
    hass: HomeAssistant, model: Model, usages: Usages, device_id: str
) -> dict[str, Any]:
    """Return what goes too when a hub goes, and the places that use it, see `async_impact`."""
    gone_too = behind(model, device_id)
    own_things = {
        leader_of(model, other) for other in behind_in_its_own_network(model, device_id)
    }
    other_things = {leader_of(model, other) for other in gone_too} - own_things

    named = _async_behind_uses(model, usages, gone_too)
    reached = _async_behind_reached(hass, model, usages, gone_too, named)
    for use in (*named.values(), *reached.values()):
        # Only through a twin in another network: it may find another way.
        use.another_network = bool(use.devices) and use.devices <= other_things

    def by_name(things: set[str]) -> list[str]:
        return sorted(things, key=lambda other: model.devices[other].name.casefold())

    return {
        "devices": by_name(own_things),
        "another_network": by_name(other_things),
        "uses": _async_grouped(hass, usages, named),
        "reached": _async_grouped(hass, usages, reached),
    }


@callback
def async_impact(
    hass: HomeAssistant,
    model: Model,
    usages: Usages,
    *,
    device_id: str | None = None,
    entity_id: str | None = None,
) -> dict[str, Any] | None:
    """Return what uses one device or entity, and what more goes when it goes.

    A device is the physical thing: it and its twins, so a place that names
    the router's client of a plug uses the plug. `uses` holds the places
    that name it, one of its entities, or reach it through an area, floor
    or label, each saying which.

    `behind` is, for a hub, what goes too. `devices` connect through it in
    its own network, or are part of it: those go for certain.
    `another_network` connect through one of those in the network of
    another integration, as a twin: the Hue lights behind a bridge that is
    a Wi-Fi client of the access point asked about. Those may find
    another way. `uses` holds the places that name any of them, `reached`
    the places that only reach one through an area, floor or label, with
    how many of the things it reaches through all of those it names are
    `behind` the hub, `of` how many. Each row says `another_network` when all it touches
    behind the hub is in `another_network`.

    An entity is that one entity: `uses` holds the places that name it,
    name its device (with `device` true and the entity not in `entities`:
    that place may well use another entity of it), or reach it through its
    area, floor or label. It has nothing behind it.

    None for a device or entity X-ray does not know.
    """
    not_read = async_not_read(hass, usages).as_dict()

    if entity_id is not None:
        if (entity := model.entities.get(entity_id)) is None:
            return None
        device_ids = (entity.device_id,) if entity.device_id else ()
        uses = _async_direct(usages, device_ids, (entity_id,))
        _async_through(
            _ReachedByWay(hass, model),
            usages,
            async_ways_in(hass, model, (), (entity_id,)),
            (entity_id,),
            uses,
        )
        nothing = _async_grouped(hass, usages, {})
        return {
            "thing": {"device_id": entity.device_id, "entity_id": entity_id},
            "devices": list(device_ids),
            "uses": _async_grouped(hass, usages, uses),
            "behind": {
                "devices": [],
                "another_network": [],
                "uses": nothing,
                "reached": nothing,
            },
            "not_read": not_read,
        }

    if device_id not in model.devices:
        return None

    devices = twins_of(model, device_id)
    entity_ids = entities_of(model, devices)
    uses = _async_direct(usages, devices, entity_ids)
    _async_through(
        _ReachedByWay(hass, model),
        usages,
        async_ways_in(hass, model, devices, entity_ids),
        entity_ids,
        uses,
    )

    return {
        "thing": {"device_id": device_id, "entity_id": None},
        "devices": list(devices),
        "uses": _async_grouped(hass, usages, uses),
        "behind": _async_behind(hass, model, usages, device_id),
        "not_read": not_read,
    }


def _things(model: Model) -> dict[str, tuple[str, ...]]:
    """Return every physical thing, by the device that stands for it, with its twins."""
    return {
        device.id: twins_of(model, device.id)
        for device in model.devices.values()
        if device.twin_of is None
    }


def _has_behind(model: Model, devices: Iterable[str]) -> bool:
    """Return whether something goes with a thing: through it, or as a part.

    Of any of its twins, the test of its own page: a power strip with only
    its sockets as parts is a hub as much as a coordinator is.
    """
    return any(
        model.devices[device].behind or model.devices[device].parts
        for device in devices
    )


@dataclass(slots=True)
class _Reached:
    """The places each area, floor and label reaches, each looked up once."""

    hass: HomeAssistant
    model: Model
    usages: Usages
    known: dict[tuple[str, str], set[PlaceKey]] = field(default_factory=dict)
    reached: _ReachedByWay = field(init=False)

    def __post_init__(self) -> None:
        """Resolve each area, floor and label once, for what a place touches."""
        self.reached = _ReachedByWay(self.hass, self.model)

    def by(self, ways: _Ways, asked: Iterable[str] | None = None) -> set[PlaceKey]:
        """Return the places that reach something through any of these ways.

        Given `asked`, only those that can touch one of those entities
        there: see `_async_place_touches`.
        """
        asked = None if asked is None else set(asked)
        found: set[PlaceKey] = set()
        for way in ways.all():
            if way not in self.known:
                entry = _async_way_entry(self.hass, *way)
                self.known[way] = (
                    self.usages.naming(*way, normalized_names_of(entry))
                    if entry is not None
                    else set()
                )
            if asked is None:
                found |= self.known[way]
                continue
            for key in self.known[way] - found:
                touches = _async_place_touches(self.hass, self.usages.places[key], *way)
                if touches is None or not self.reached.entities(
                    *way, touches
                ).isdisjoint(asked):
                    found.add(key)
        return found

    def by_things(self, device_ids: Iterable[str]) -> set[PlaceKey]:
        """Return the places that reach one of these devices through an area, floor or label."""
        entity_ids = entities_of(self.model, device_ids)
        return self.by(
            async_ways_in(self.hass, self.model, device_ids, entity_ids), entity_ids
        )


def _kinds(usages: Usages, keys: Iterable[PlaceKey]) -> dict[str, int]:
    """Return how many places there are of each kind, only those that occur, in the order of `KINDS`.

    By the kind of the place, not of its key: a helper is keyed by its
    config entry.
    """
    counted = Counter(usages.places[key].kind for key in keys)
    return {kind: counted[kind] for kind in KINDS if counted[kind]}


def _counted(
    usages: Usages, direct: set[PlaceKey], through: set[PlaceKey]
) -> dict[str, Any] | None:
    """Return a count of places, by name and through, or None when there are none."""
    if not direct and not through:
        return None
    return {
        "direct": len(direct),
        "through": len(through),
        "kinds": _kinds(usages, direct | through),
    }


@callback
def _async_room_places(
    hass: HomeAssistant, model: Model, usages: Usages, reached: _Reached
) -> dict[str, tuple[set[PlaceKey], set[PlaceKey]]]:
    """Return, per area, the places that use something in it: direct and through.

    Direct names something in it: each entity in its own room, one without
    a device too, and a device named by its ID in the device's. Through
    only names the area itself, its floor or one of its labels.
    """
    area_direct: dict[str, set[PlaceKey]] = defaultdict(set)
    for entity in model.entities.values():
        if entity.area_id is not None:
            area_direct[entity.area_id] |= usages.naming("entity", entity.entity_id)
    for device in model.devices.values():
        if device.area_id is not None:
            area_direct[device.area_id] |= usages.naming("device", device.id)

    rooms: dict[str, tuple[set[PlaceKey], set[PlaceKey]]] = {}
    for area_id in model.areas:
        direct = area_direct.get(area_id, set())
        rooms[area_id] = (
            direct,
            reached.by(_async_ways_in_area(hass, area_id)) - direct,
        )
    return rooms


def _floor_places(
    model: Model,
    rooms: Mapping[str, tuple[set[PlaceKey], set[PlaceKey]]],
    reached: _Reached,
    floor_id: str,
) -> tuple[set[PlaceKey], set[PlaceKey]]:
    """Return the places that use something on a floor: direct and through.

    The union of its rooms, never their sum: an automation that uses two
    rooms on it counts once. What names the floor itself counts too, also
    for a floor without rooms.
    """
    direct: set[PlaceKey] = set()
    through = reached.by(_Ways(floors={floor_id}))
    for area_id, (area_direct, area_through) in rooms.items():
        if model.areas[area_id].floor_id == floor_id:
            direct |= area_direct
            through |= area_through
    return direct, through - direct


def _behind_counts(model: Model, usages: Usages) -> dict[str, dict[str, Any]]:
    """Return, per hub, the places that lean on it through what is behind it.

    A hub by the test of its own page: something goes when it goes. By the
    device that stands for it, see `_hub_places`. A hub nothing leans on
    that way is not in it.
    """
    counts: dict[str, dict[str, Any]] = {}
    for leader, devices in _things(model).items():
        # Most things have nothing behind them: no walk for those.
        if not _has_behind(model, devices):
            continue
        if leaning := _hub_places(
            model, usages, behind_in_its_own_network(model, leader)
        ):
            counts[leader] = {
                "places": len(leaning),
                "kinds": _kinds(usages, leaning),
            }
    return counts


@callback
def async_usage_counts(
    hass: HomeAssistant, model: Model, usages: Usages
) -> dict[str, Any]:
    """Return how many places use each thing, area and floor, for the whole home.

    Per physical thing, by the device that stands for it, the way the
    overview draws twins as one: `direct` places name it or one of its
    entities, `through` places reach it only through an area, floor or
    label. Per area the same, for what is in it: `direct` places name
    something in it, an entity by the room it is in itself, `through`
    places only name the area itself, its floor or one of its labels. Per
    floor the places of its areas together, each once, and what names the
    floor itself: never the rooms added up. A thing, area or floor nothing
    uses is not in it. Each has `kinds` too: how many of those places,
    direct and through together, are of each kind. Only the kinds that
    occur, in the order of `KINDS`. The whole home has `kinds` for all its
    places.

    `behind` is per hub, by the device that stands for it: the places that
    lean on it for sure through what is behind it, see `_hub_places`, with
    their `kinds`. Kept apart from `things`, never added to it: a hub
    nothing names is still found nowhere, and used through what is behind
    it. A hub nothing leans on that way is not in it.
    """
    reached = _Reached(hass, model, usages)

    things: dict[str, dict[str, Any]] = {}
    for leader, devices in _things(model).items():
        entity_ids = entities_of(model, devices)
        direct = set(_async_direct(usages, devices, entity_ids))
        through = (
            reached.by(async_ways_in(hass, model, devices, entity_ids), entity_ids)
            - direct
        )
        if counted := _counted(usages, direct, through):
            things[leader] = counted

    rooms = _async_room_places(hass, model, usages, reached)
    areas = {
        area_id: counted
        for area_id, (direct, through) in rooms.items()
        if (counted := _counted(usages, direct, through))
    }

    floors = {
        floor_id: counted
        for floor_id in model.floors
        if (
            counted := _counted(usages, *_floor_places(model, rooms, reached, floor_id))
        )
    }

    return {
        "things": things,
        "areas": areas,
        "floors": floors,
        "behind": _behind_counts(model, usages),
        "places": len(usages.places),
        "kinds": _kinds(usages, usages.places),
        # A count that is not there may be one that was not read.
        "not_read": async_not_read(hass, usages).as_dict(),
    }


@callback
def _async_ways_in_area(hass: HomeAssistant, area_id: str) -> _Ways:
    """Return the area itself, its floor and its labels: what names the room."""
    ways = _Ways(areas={area_id})
    if (area := ar.async_get(hass).async_get_area(area_id)) is not None:
        if area.floor_id is not None:
            ways.floors.add(area.floor_id)
        ways.labels.update(area.labels)
    return ways


@callback
def async_single_points(
    hass: HomeAssistant, model: Model, usages: Usages
) -> list[dict[str, Any]]:
    """Return the things the most depends on: hubs, by what uses what is behind them.

    Each hub once, by the device that stands for it. `behind` is how many
    things go for certain when it goes, in its own network or as a part,
    `places` how many places name one of those, by kind in `by_kind`.
    `another_network` and `places_another_network` are the same for what
    connects through a twin in the network of another integration, and
    may find another way: kept apart, never added up. `places_reached`
    is how many more only reach one of what is behind it through an area,
    floor or label, the way `async_impact` has them in `reached`: kept
    apart too, one lamp in a room of six is not the whole room. Most places
    first, then most places reached, then most things behind.
    """
    reached = _Reached(hass, model, usages)
    found: list[dict[str, Any]] = []
    for leader, devices in _things(model).items():
        if not _has_behind(model, devices):
            continue

        gone_too = behind(model, leader)
        own_network = behind_in_its_own_network(model, leader)
        certain = _hub_places(model, usages, own_network)
        elsewhere = gone_too - own_network
        maybe = set(_async_direct(usages, elsewhere, entities_of(model, elsewhere)))
        through = reached.by_things(gone_too)
        own_things = {leader_of(model, other) for other in own_network}
        found.append(
            {
                "device_id": leader,
                "behind": len(own_things),
                "places": len(certain),
                "by_kind": {
                    kind: count
                    for kind in KINDS
                    if (
                        count := sum(usages.places[key].kind == kind for key in certain)
                    )
                },
                "another_network": len(
                    {leader_of(model, other) for other in elsewhere} - own_things
                ),
                "places_another_network": len(maybe - certain),
                "places_reached": len(through - certain - maybe),
            }
        )

    found.sort(
        key=lambda hub: (
            -hub["places"],
            -hub["places_reached"],
            -hub["behind"],
            hub["device_id"],
        )
    )
    return found


def _way_id(kind: str, entry: Any) -> str:
    """Return the ID of an area, floor or label entry: each keeps it by another name."""
    if kind == "area":
        return str(entry.id)
    if kind == "floor":
        return str(entry.floor_id)
    return str(entry.label_id)


@callback
def _async_resolve_ways(hass: HomeAssistant, place: Place) -> list[tuple[str, str]]:
    """Return the areas, floors and labels a place names, by their ID.

    By the ID, or by a name or alias the way Home Assistant finds one. A
    value that is none of them names nothing that is there.
    """
    resolved: list[tuple[str, str]] = []
    for kind, entries in _async_way_registries(hass).items():
        if not (values := place.named.get(kind)):
            continue
        normalized = {normalize_name(value) for value in values}
        for entry in entries:
            entry_id = _way_id(kind, entry)
            if entry_id in values or not normalized.isdisjoint(
                normalized_names_of(entry)
            ):
                resolved.append((kind, entry_id))
    return resolved


@callback
def _async_way_registries(hass: HomeAssistant) -> dict[str, list[Any]]:
    """Return the areas, floors and labels there are, by kind."""
    return {
        "area": list(ar.async_get(hass).async_list_areas()),
        "floor": list(fr.async_get(hass).async_list_floors()),
        "label": list(lr.async_get(hass).async_list_labels()),
    }


@callback
def async_gone_named(
    hass: HomeAssistant, model: Model, usages: Usages, place: Place
) -> list[dict[str, Any]]:
    """Return what a place names that is not there, each with its kind and roles.

    By the value as the configuration writes it, the way a repair lists it.
    An entity Home Assistant has no entry and no state for, the same as
    `known` of the place's entities. A device the way the repairs about
    unknown devices judge one. An area, floor or label that no ID, name or
    alias finds. A script it calls that is gone, as the entity it was, the
    same as `known` of its calls. One value gone as more than one kind is
    in here once per kind.
    """
    gone: set[tuple[str, str]] = {
        ("entity", entity_id)
        for entity_id in place.named.get("entity", ())
        if entity_id not in model.entities and hass.states.get(entity_id) is None
    }
    # A call is an action step, whatever else names the script: it does.
    calls_gone = {
        call["id"] for call in _async_calls(hass, usages, place) if not call["known"]
    }
    gone.update(("entity", script_id) for script_id in calls_gone)

    # The way the repairs about unknown devices judge one: the ID a device
    # was split from still works, and a value not shaped like a device ID,
    # like an RFLink address, is no device of Home Assistant at all.
    gone.update(
        ("device", device_id)
        for device_id in async_filter_known_device_ids(
            hass, device_ids=set(place.named.get("device", ()))
        )
    )

    for kind, entries in _async_way_registries(hass).items():
        # The ID exactly, a name or alias normalized: the way the ways find
        # one. A normalized value never matches an ID, or `KITCHEN` would
        # find the kitchen renamed to Cuisine, while no way does.
        ids = {_way_id(kind, entry) for entry in entries}
        names = {name for entry in entries for name in normalized_names_of(entry)}
        gone.update(
            (kind, value)
            for value in place.named.get(kind, ())
            if value not in ids and normalize_name(value) not in names
        )

    return [
        {
            "kind": kind,
            "id": value,
            "roles": _in_order(
                place.roles_of(kind, value) | {"does"}
                if kind == "entity" and value in calls_gone
                else place.roles_of(kind, value)
            ),
        }
        for kind, value in sorted(gone, key=lambda row: (row[1], row[0]))
    ]


@callback
def _async_reached_by_way(
    hass: HomeAssistant,
    model: Model,
    kind: str,
    way_id: str,
    touches: Touches | None = None,
) -> tuple[set[str], set[str]]:
    """Return the devices and entities an area, floor or label reaches.

    Asked of Home Assistant itself, the way an action resolves its target,
    so it never goes its own way. A device counts as reached when one of
    its entities is, too: a label on just the lamp's light still touches
    the lamp. Given what a step can touch, only those entities, and only
    the devices of those: a moisture trigger on the kitchen touches no lamp.
    """
    selected = async_extract_referenced_entity_ids(
        hass, TargetSelection({f"{kind}_id": way_id})
    )
    entities = selected.referenced | selected.indirectly_referenced
    if touches is not None:
        entities = {
            entity_id
            for entity_id in entities
            if async_touches(hass, touches, entity_id)
        }
    devices = set(selected.referenced_devices) if touches is None else set()
    devices.update(
        entity.device_id
        for entity_id in entities
        if (entity := model.entities.get(entity_id)) and entity.device_id
    )
    return {device for device in devices if device in model.devices}, entities


@callback
def _async_entities_named(
    hass: HomeAssistant, model: Model, place: Place, how: _HowReached
) -> list[dict[str, Any]]:
    """Return the entities a place names, and note their devices in `how`.

    `known` says whether Home Assistant has the entity at all: a place can
    name one that is gone. `area` is the room it is in: its own, which can
    be another than its device's, or else its device's. `icon` the one
    somebody gave it, never the one of its integration. `roles` what the
    place does with it.
    """
    registry = er.async_get(hass)
    entities: list[dict[str, Any]] = []
    for entity_id in sorted(place.named.get("entity", ())):
        entity = model.entities.get(entity_id)
        device = entity.device_id if entity is not None else None
        entry = registry.async_get(entity_id)
        roles = place.roles_of("entity", entity_id)
        entities.append(
            {
                "entity_id": entity_id,
                "device": leader_of(model, device) if device else None,
                "area": entity.area_id if entity is not None else None,
                "known": entity is not None or hass.states.get(entity_id) is not None,
                "icon": person_icon(entry.icon) if entry is not None else None,
                "roles": _in_order(roles),
            }
        )
        if device:
            how.add(leader_of(model, device), "entity", roles)
    return entities


@dataclass(slots=True)
class _HowReached:
    """How each device a place touches is reached, and what the place does with it."""

    ways_in: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))
    roles: dict[str, set[Role]] = field(default_factory=lambda: defaultdict(set))

    def add(self, device_id: str, way_in: str, roles: Iterable[Role]) -> None:
        """Note one way a device is reached, with the roles it is reached for."""
        self.ways_in[device_id].add(way_in)
        self.roles[device_id].update(roles)


def _in_order(roles: Iterable[Role]) -> list[Role]:
    """Return roles in the order an answer lists them."""
    found = set(roles)
    return [role for role in ROLES if role in found]


@callback
def _async_calls(
    hass: HomeAssistant, usages: Usages, place: Place
) -> list[dict[str, Any]]:
    """Return the scripts a place calls, see `usage_finding._scripts_called`.

    `known` says whether the script is there at all: a place can call one
    that is gone. One switched off in the entity registry is not read as
    a place, but it is there, with the name the registry has for it. Only
    switched off: Home Assistant keeps the entry of a script that is gone.
    """
    entity_registry = er.async_get(hass)
    by_key, gone = _scripts_by_key(hass, place.calls_by_key)
    # A registry ID likewise, and only one of a script is a call: Home
    # Assistant refuses one it does not know.
    by_registry_id = {
        entry.entity_id
        for registry_id in place.calls_by_registry_id
        if (entry := entity_registry.entities.get_entry(registry_id)) is not None
        and entry.domain == script.DOMAIN
    }
    # `entity_id: all` runs every script loaded when it runs, but those its
    # exclude block takes out. Not one that failed to load: Home Assistant
    # passes over what is unavailable.
    every_script = (
        {
            place_id
            for (kind, place_id), loaded in usages.places.items()
            if kind == script.DOMAIN and not loaded.failed
        }
        - place.calls_every_script_but
        if place.calls_every_script_but is not None
        else set()
    )

    called = place.calls | by_key | by_registry_id | every_script

    calls: list[dict[str, Any]] = []
    for script_id in sorted(called | gone):
        if script_id not in called:
            # Whatever has this entity ID now is not the script that
            # action belonged to.
            calls.append({"id": script_id, "name": None, "known": False})
            continue

        called_place = usages.places.get((script.DOMAIN, script_id))
        switched_off = entity_registry.async_get(script_id)
        if switched_off is not None and switched_off.disabled_by is None:
            switched_off = None
        if called_place is not None:
            name = called_place.name
        elif switched_off is not None:
            name = switched_off.name or switched_off.original_name
        else:
            name = None
        calls.append(
            {
                "id": script_id,
                "name": name,
                "known": called_place is not None or switched_off is not None,
            }
        )
    return calls


@callback
def _scripts_by_key(
    hass: HomeAssistant, keys: frozenset[str]
) -> tuple[set[str], set[str]]:
    """Return the scripts called by their own action, and those of no script.

    Asked now, by key: its entity may have been renamed since the place was
    read. An action no script has is gone, by the entity ID it would have,
    unless something else registered it in the script domain: then it is
    no script's at all.
    """
    entity_registry = er.async_get(hass)
    found: set[str] = set()
    gone: set[str] = set()
    for key in keys:
        if entity_id := entity_registry.async_get_entity_id(
            script.DOMAIN, script.DOMAIN, key
        ):
            found.add(entity_id)
        elif not hass.services.has_service(script.DOMAIN, key):
            gone.add(f"{script.DOMAIN}.{key}")
    return found, gone


@callback
def async_reach(
    hass: HomeAssistant, model: Model, usages: Usages, key: PlaceKey
) -> dict[str, Any]:
    """Return everything one automation or script touches, and the hubs those lean on.

    `devices` per thing: `how` it is reached, by its ID, through one of its
    entities, or through an area, floor or label, the `roles` of the
    place there, and the `hubs` it connects through, nearest first. `calls` are the scripts it calls, each with a reach of its
    own: what those touch is not merged in here. `hubs` are the devices
    those it touches connect through on their way home, with how many of
    the things touched lean on each.
    """
    place = usages.places[key]
    how = _HowReached()

    for device_id in place.named.get("device", ()):
        if device_id in model.devices and _async_device_touched(
            hass, model, place, device_id
        ):
            how.add(
                leader_of(model, device_id),
                "device",
                place.roles_of("device", device_id),
            )

    entities = _async_entities_named(hass, model, place, how)

    way_rows = [
        _async_reach_way(hass, model, place, how, way)
        for way in _async_resolve_ways(hass, place)
    ]

    return {
        "place": {
            "kind": place.kind,
            "id": place.id,
            "name": place.name,
            "edit_url": place.edit_url,
            "off": _off(hass, place),
            "blueprint": place.blueprint,
            "unsure": sorted(
                place.unsure | {UNSURE_CALLS_WORKED_OUT}
                if place.calls_worked_out
                else place.unsure
            ),
        },
        "entities": entities,
        "devices": {
            thing: {
                "how": sorted(ways_in),
                "roles": _in_order(how.roles[thing]),
                "hubs": _hubs_of(model, thing),
            }
            for thing, ways_in in how.ways_in.items()
        },
        "ways": way_rows,
        "calls": _async_calls(hass, usages, place),
        "gone_named": async_gone_named(hass, model, usages, place),
        "hubs": _hubs_under(model, how.ways_in),
    }


@callback
def _async_device_touched(
    hass: HomeAssistant, model: Model, place: Place, device_id: str
) -> bool:
    """Return whether a place touches a device it names.

    A device named only by steps that hold to a filter, like `light.turn_on`
    on the device of a thermostat, touches it only with an entity of it
    those steps take: Home Assistant hands them nothing else.
    """
    if (touches := place.touches.get(("device", device_id))) is None:
        return True
    return any(
        async_touches(hass, touches, entity_id)
        for entity_id in model.devices[device_id].entity_ids
    )


@callback
def _async_reach_way(
    hass: HomeAssistant,
    model: Model,
    place: Place,
    how: _HowReached,
    way: tuple[str, str],
) -> dict[str, Any]:
    """Note the devices a place reaches through an area, floor or label, and return its row.

    Each device with only the roles whose own steps touch it there, see
    `_async_way_roles`: a moisture trigger on the kitchen does not start on
    its lamps. The row has the roles that touch anything there.
    """
    kind, way_id = way
    reached: dict[Touches | None, tuple[set[str], set[str]]] = {}

    def reached_with(touches: Touches | None) -> tuple[set[str], set[str]]:
        """Return what steps that touch this reach there, worked out once."""
        if touches not in reached:
            reached[touches] = _async_reached_by_way(hass, model, kind, way_id, touches)
        return reached[touches]

    roles = _async_way_roles(
        hass, place, kind, way_id, lambda touches: any(reached_with(touches))
    )
    devices, _entities = reached_with(_async_place_touches(hass, place, kind, way_id))
    for device_id in devices:
        how.add(
            leader_of(model, device_id),
            f"{kind}:{way_id}",
            _async_way_roles(
                hass,
                place,
                kind,
                way_id,
                lambda touches, device_id=device_id: (
                    device_id in reached_with(touches)[0]
                ),
            ),
        )
    return {"kind": kind, "id": way_id, "roles": _in_order(roles)}


def _hubs_of(model: Model, thing: str) -> list[str]:
    """Return the hubs one thing connects through on its way home, nearest first.

    Each by the device that leads its twins, once: past a twin the way can
    come back to the same physical hub. Empty for a thing that hangs on
    nothing.
    """
    hubs: list[str] = []
    for link in way_home(model, thing):
        if (
            link["kind"] == LINK_THROUGH
            and (hub := leader_of(model, link["to"])) not in hubs
        ):
            hubs.append(hub)
    return hubs


def _hubs_under(model: Model, things: Iterable[str]) -> dict[str, int]:
    """Return the hubs things connect through on their way home, with how many each.

    Most things first, then by ID: the same order every time. A count is
    how many of the things have that hub in `_hubs_of`.
    """
    hubs: dict[str, set[str]] = defaultdict(set)
    for thing in things:
        for hub in _hubs_of(model, thing):
            hubs[hub].add(thing)
    return dict(
        sorted(
            ((hub, len(leaning)) for hub, leaning in hubs.items()),
            key=lambda hub: (-hub[1], hub[0]),
        )
    )


@callback
def async_find_place(usages: Usages, reference: str) -> tuple[PlaceKey, ...]:
    """Return the automations and scripts a reference points at.

    By entity ID, or by name in any case. More than one when several share
    a name.
    """
    reference = reference.strip()
    for domain in (automation.DOMAIN, script.DOMAIN):
        if (domain, reference) in usages.places:
            return ((domain, reference),)

    wanted = reference.casefold()
    return tuple(
        key
        for key, place in usages.places.items()
        if place.kind in (automation.DOMAIN, script.DOMAIN)
        and place.name.casefold() == wanted
    )
