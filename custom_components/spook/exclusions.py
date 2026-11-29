"""Spook - Your homie. Keeping what carries Spook's label out of its repairs.

Spook has one label of its own. Somebody puts it on an automation, a device
or an area, and Spook stops reporting on it, and on what is in it. Nothing
is ignored for it: the issues go, and taking the label off brings them back
the way they were, still ignored where they were ignored.

What carries the label, and so what is excluded:

- An entity, when its registry entry, its device, its device's parent, or
  its area carries it. An entity without an area of its own is in the area
  of its device.
- An area, when it carries it.

Only what a registry knows can carry a label. An entity without a unique ID
is never excluded.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN, LOGGER
from .settings import SIGNAL_EXCLUSION_LABEL_CHANGED, async_get_settings

if TYPE_CHECKING:
    from collections.abc import Mapping
    from typing import Any

    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

    from .repairs import SpookRepairManager

#: What a repair reports on, as far as the label goes: an entity, an area.
type ExcludedKind = Literal["entity", "area"]

LABEL_ICON = "mdi:ghost-off"

DATA_EXCLUSIONS: HassKey[Exclusions] = HassKey("spook_exclusions")

# What decides whether an entity is excluded: its own labels, its device and
# its area. And its ID, which is how the repairs know it.
_ENTITY_CHANGES = frozenset({"labels", "area_id", "device_id", "entity_id"})

# What decides it for the entities of a device: its labels, its area, and
# the parent it gets both from. A device that becomes a child changes only
# that last one.
_DEVICE_CHANGES = frozenset({"labels", "area_id", "parent_device_id"})

_NOTHING_EXCLUDED: Mapping[ExcludedKind, frozenset[str]] = {
    "entity": frozenset(),
    "area": frozenset(),
}


@dataclass(frozen=True, slots=True)
class Carriers:
    """What carries Spook's label itself, not what gets it from there."""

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
def _async_resolve(hass: HomeAssistant) -> Mapping[ExcludedKind, frozenset[str]]:
    """Work out everything Spook's label keeps out, from what carries it.

    From the registries' own indexes, so it costs what carries the label,
    not the size of the house.
    """
    if (label_id := async_label_id(hass)) is None:
        return _NOTHING_EXCLUDED

    carriers = async_carriers(hass, label_id)
    entity_registry = er.async_get(hass)
    device_registry = dr.async_get(hass)

    # A device carrying the label covers its child devices too, the way Home
    # Assistant itself targets a labelled device: children included.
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
            entity_ids.update(
                entry.entity_id
                for entry in er.async_entries_for_device(
                    entity_registry, device.id, include_disabled_entities=True
                )
                if entry.area_id is None
            )

    return {"entity": frozenset(entity_ids), "area": carriers.area_ids}


class Exclusions:
    """What Spook's label keeps out right now.

    A repair asks for every issue it files, and files many in one look. So
    this is worked out once whenever the registries change something it
    depends on, and every ask after reads what was worked out.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with nothing excluded."""
        self._hass = hass
        self._excluded = _NOTHING_EXCLUDED

    @callback
    def is_excluded(self, kind: ExcludedKind, thing_id: str) -> bool:
        """Return whether Spook's label keeps this one out."""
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
def async_get_exclusions(hass: HomeAssistant) -> Exclusions:
    """Return what is excluded, or nothing for a Spook that was not set up.

    Nothing is for a repair asked to look without Spook having been set up
    around it, which is a test and not a house.
    """
    if (exclusions := hass.data.get(DATA_EXCLUSIONS)) is None:
        exclusions = hass.data[DATA_EXCLUSIONS] = Exclusions(hass)

    return exclusions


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


async def async_setup_exclusions(
    hass: HomeAssistant, repairs: SpookRepairManager
) -> CALLBACK_TYPE:
    """Make Spook's label if it has none, and follow what carries it.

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
        """Have the repairs look again that a change in exclusions touches."""
        if not (changed := exclusions.async_update()):
            return

        for repair in repairs.repairs:
            if repair.excluded_by_label in changed:
                repair.inspect_debouncer.async_schedule_call()

    stop_following = [
        hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED,
            _async_look_again,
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
    ]

    @callback
    def _async_stop() -> None:
        """Stop following, and exclude nothing for a Spook that went."""
        for stop in stop_following:
            stop()

        if hass.data.get(DATA_EXCLUSIONS) is exclusions:
            del hass.data[DATA_EXCLUSIONS]

    return _async_stop
