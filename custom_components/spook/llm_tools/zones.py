"""Spook - Your homie. What the tools about zones share.

Zones come from three places. The home zone is drawn from the location of
the house, and follows it. Zones made in the UI live in a storage
collection, the one Spook's `zone.create` and `zone.update` actions change
too. Zones from YAML only the YAML can change. These tools tell them apart
the way those actions do. Kept here rather than in one of the tools, so
none of them imports another.
"""

from __future__ import annotations

import asyncio
import math
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.components.zone import (
    DOMAIN as ZONE_DOMAIN,
    ENTITY_ID_HOME,
    ZoneEntityStateAttribute,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_ICON,
    ATTR_LATITUDE,
    ATTR_LONGITUDE,
    CONF_NAME,
)
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.util.hass_dict import HassKey

from ..ui_helpers.managing import async_get_storage_collection
from .base import error
from .people import PERSON_DOMAIN, zone_of

if TYPE_CHECKING:
    from homeassistant.components.zone import Zone
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.entity_component import EntityComponent
    from homeassistant.helpers.llm import ToolResult
    from homeassistant.util.json import JsonObjectType

# Where a zone comes from, by the name a model reads.
HOME: Final = "home"
UI: Final = "ui"
YAML: Final = "yaml"

# The state attribute of a zone with the people in it.
_ATTR_PERSONS: Final = "persons"

_WRITING: HassKey[asyncio.Lock] = HassKey("spook_zone_writing")

ENTITY_ID_DESCRIPTION = "The zone, by its entity ID, like 'zone.work'."


def _finite(value: Any) -> float:
    """Validate a number that is an actual number.

    `float` takes "inf" and "nan" happily, and Home Assistant stores those
    as nothing, which leaves a zone it cannot load again.
    """
    number = float(probatio.Coerce(float)(value))
    if not math.isfinite(number):
        message = "has to be a finite number"
        raise probatio.Invalid(message)
    return number


LATITUDE = probatio.All(_finite, probatio.Range(min=-90, max=90))
LONGITUDE = probatio.All(_finite, probatio.Range(min=-180, max=180))
# A zone of no size holds nobody, and a negative one is a mistake.
RADIUS = probatio.All(_finite, probatio.Range(min=0, min_included=False))

NOT_HOME_ZONE = (
    "zone.home is not a zone of its own: it is the location of the house, "
    "and follows it. Its location and radius are changed in the general "
    "settings of Home Assistant, under Settings > System > General, or "
    "with Home Assistant's own config__update_core_config tool where it is "
    "offered. Its name is the name of the house."
)


def _component(hass: HomeAssistant) -> EntityComponent[Zone] | None:
    """Return what runs the zones, None before the zone integration is up."""
    return hass.data.get(DATA_INSTANCES, {}).get(ZONE_DOMAIN)


def zone_entity(hass: HomeAssistant, entity_id: str) -> Zone | None:
    """Return the running zone, None when there is none by that ID."""
    if (component := _component(hass)) is None:
        return None
    return component.get_entity(entity_id)


def source(entity: Zone) -> str:
    """Return where a zone comes from: the house, the UI, or YAML.

    The same rule as Spook's `zone.update` action: a zone that is editable
    and stored has an ID, and the home zone drawn from the location of the
    house is the only editable one without. A zone from storage or YAML
    named Home can take `zone.home` first, and is an ordinary zone then.
    """
    # pylint: disable-next=protected-access
    stored = "id" in entity._config  # noqa: SLF001
    if entity.editable and stored:
        return UI
    if entity.entity_id == ENTITY_ID_HOME and entity.editable:
        return HOME
    return YAML


def stored_id(entity: Zone) -> str:
    """Return the ID the storage collection keeps a zone by."""
    # pylint: disable-next=protected-access
    return entity._config["id"]  # type: ignore[no-any-return] # noqa: SLF001


def row(hass: HomeAssistant, state: State) -> JsonObjectType:
    """Return a zone the way the zones page shows it, and who is in it.

    A zone that is not running, unavailable after a reload gone wrong, has
    no entity to say where it comes from.
    """
    entity = zone_entity(hass, state.entity_id)
    zone_source = None if entity is None else source(entity)

    # Home Assistant counts a person in a zone only when their tracker says
    # which zones it is in, and older GPS trackers never do. Those people
    # are in this zone by their state still, the way spook__list_people
    # and spook__whoami place them, so they count too.
    in_zone = set(state.attributes.get(_ATTR_PERSONS) or [])
    in_zone.update(
        person.entity_id
        for person in hass.states.async_all(PERSON_DOMAIN)
        if (zone := zone_of(hass, person)) is not None
        and zone.entity_id == state.entity_id
    )

    people = []
    for person_id in sorted(in_zone):
        person = hass.states.get(person_id)
        people.append(
            {
                ATTR_ENTITY_ID: person_id,
                "name": None if person is None else person.name,
            }
        )

    return {
        ATTR_ENTITY_ID: state.entity_id,
        "name": state.name,
        ATTR_LATITUDE: state.attributes.get(ATTR_LATITUDE),
        ATTR_LONGITUDE: state.attributes.get(ATTR_LONGITUDE),
        ZoneEntityStateAttribute.RADIUS: state.attributes.get(
            ZoneEntityStateAttribute.RADIUS
        ),
        ZoneEntityStateAttribute.PASSIVE: state.attributes.get(
            ZoneEntityStateAttribute.PASSIVE
        ),
        ATTR_ICON: state.attributes.get(ATTR_ICON),
        "source": zone_source,
        "editable": zone_source == UI,
        "people": people,
    }


def lookup(hass: HomeAssistant, entity_id: str) -> Zone | ToolResult:
    """Return the running zone, or why there is none to use."""
    entity_id = entity_id.strip().lower()

    if not valid_entity_id(entity_id):
        return error(
            f"{entity_id!r} is not an entity ID. {ENTITY_ID_DESCRIPTION} "
            "spook__list_zones lists them."
        )

    if (domain := split_entity_id(entity_id)[0]) != ZONE_DOMAIN:
        return error(
            f"{entity_id} is a {domain} entity. This tool only works on "
            "zones, the entities that start with 'zone.'. spook__list_zones "
            "lists them."
        )

    if (entity := zone_entity(hass, entity_id)) is None:
        return error(
            f"There is no zone {entity_id}. Use spook__list_zones to find "
            "the zone meant."
        )

    return entity


def same_name(
    hass: HomeAssistant, name: str, *, besides: str | None = None
) -> str | None:
    """Return the zone that carries this name already, if one does.

    Home Assistant allows two zones of the same name, and a tracker in
    either reports the same state then. A model asking twice should not
    end up with both.

    The running zones are not all of them: a zone made in the UI and then
    disabled is stored, without an entity. So the stored ones count too.
    """
    wanted = name.strip().casefold()

    for state in hass.states.async_all(ZONE_DOMAIN):
        if state.name.casefold() == wanted and state.entity_id != besides:
            return state.entity_id

    try:
        stored = async_get_storage_collection(hass, ZONE_DOMAIN).data
    except HomeAssistantError:
        return None

    registry = er.async_get(hass)
    for item_id, item in stored.items():
        entity_id = registry.async_get_entity_id(ZONE_DOMAIN, ZONE_DOMAIN, item_id)
        if str(item.get(CONF_NAME, "")).casefold() == wanted and (
            entity_id is None or entity_id != besides
        ):
            return entity_id or f"a stored zone with ID {item_id}"

    return None


def writing(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock the zone tools hold while they check a name and write.

    A zone is stored before its entity is there, and the name check reads
    the entities. Held across both, a second call waits for the first zone
    to show.
    """
    return hass.data.setdefault(_WRITING, asyncio.Lock())
