"""Spook - Your homie. The settings of an entity's settings dialog, as actions.

Home Assistant keeps these per entity, and offers them one entity at a time
in the UI. The actions built on this set them for many at once, and all or
nothing: every entity is looked up and every value checked before the first
one changes.
"""

from __future__ import annotations

from abc import abstractmethod
from typing import TYPE_CHECKING, Any, ClassVar

from homeassistant.const import ATTR_ENTITY_ID, CONF_UNIT_OF_MEASUREMENT
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ..base.errors import entity_not_found
from ..const import DOMAIN
from ..services import AbstractSpookAdminService

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import ServiceCall
    from homeassistant.exceptions import HomeAssistantError
    from homeassistant.helpers.entity import Entity
    from homeassistant.util.unit_conversion import BaseUnitConverter

#: What one entity gets: a setting by its key, None to take it away.
type Changes = dict[str, Any]
type Plan = list[tuple[er.RegistryEntry, Changes]]


def entity_setting_not_loaded(entity_id: str) -> ServiceValidationError:
    """Return the error for an entity the setting is checked against, but which is not loaded."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="entity_setting_not_loaded",
        translation_placeholders={"entity_id": entity_id},
    )


def unit_not_changeable(entity_id: str) -> ServiceValidationError:
    """Return the error for an entity Home Assistant shows in one unit only."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="unit_not_changeable",
        translation_placeholders={"entity_id": entity_id},
    )


def unit_not_convertible(
    entity_id: str, unit: str, units: str
) -> ServiceValidationError:
    """Return the error for a unit Home Assistant does not convert this entity to."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="unit_not_convertible",
        translation_placeholders={"entity_id": entity_id, "unit": unit, "units": units},
    )


def weather_units_nothing_to_set() -> ServiceValidationError:
    """Return the error for a call to set weather units without a unit."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="weather_units_nothing_to_set",
        translation_placeholders={},
    )


def weather_unit_not_valid(
    entity_id: str, option: str, unit: str, units: str
) -> ServiceValidationError:
    """Return the error for a weather unit Home Assistant does not take."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="weather_unit_not_valid",
        translation_placeholders={
            "entity_id": entity_id,
            "option": option,
            "unit": unit,
            "units": units,
        },
    )


def default_code_not_taken(entity_id: str) -> ServiceValidationError:
    """Return the error for an entity that takes no code."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="default_code_not_taken",
        translation_placeholders={"entity_id": entity_id},
    )


def default_code_wrong_format(
    entity_id: str, code_format: str
) -> ServiceValidationError:
    """Return the error for a code that does not fit the lock.

    The code itself is left out on purpose: it is a secret.
    """
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="default_code_wrong_format",
        translation_placeholders={"entity_id": entity_id, "code_format": code_format},
    )


def device_class_not_for_domain(entity_id: str) -> ServiceValidationError:
    """Return the error for an entity without "Show as" in its settings."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="device_class_not_for_domain",
        translation_placeholders={"entity_id": entity_id},
    )


def device_class_not_valid(
    entity_id: str, device_class: str, device_classes: str
) -> ServiceValidationError:
    """Return the error for a device class the entity's domain does not know."""
    return ServiceValidationError(
        translation_domain=DOMAIN,
        translation_key="device_class_not_valid",
        translation_placeholders={
            "entity_id": entity_id,
            "device_class": device_class,
            "device_classes": device_classes,
        },
    )


class AbstractSpookEntitySettingService(AbstractSpookAdminService):
    """Set a setting of the entity settings dialog, on many entities at once.

    Admin only, like the dialog. By default the setting is an option of the
    action's domain, which the registry keeps as one mapping per domain and
    replaces whole. So it is merged: the other options of that domain stay.
    """

    #: The domains whose entities take this setting. The action's own, if
    #: left out.
    entity_domains: ClassVar[frozenset[str] | None] = None

    @abstractmethod
    def changes_for(self, entry: er.RegistryEntry, data: Mapping[str, Any]) -> Changes:
        """Return what to change on one entity, or raise when it cannot take it."""

    def refuse_domain(self, entity_id: str) -> HomeAssistantError:
        """Return the error for an entity of a domain without this setting."""
        return entity_not_found(entity_id)

    @callback
    def async_loaded_entity(self, entity_id: str) -> Entity | None:
        """Return the entity behind an entity ID, if it is loaded."""
        domain = split_entity_id(entity_id)[0]
        if (component := self.hass.data.get(DATA_INSTANCES, {}).get(domain)) is None:
            return None
        return component.get_entity(entity_id)

    @callback
    def async_plan(self, entity_ids: Iterable[str], data: Mapping[str, Any]) -> Plan:
        """Return what changes on which entity, before anything does.

        An unknown entity or a value one of them cannot take, halfway down
        the list, would otherwise leave the ones before it already changed,
        with nothing saying which.
        """
        entity_registry = er.async_get(self.hass)
        domains = self.entity_domains or frozenset({self.domain})

        entries = []
        for entity_id in entity_ids:
            entry = entity_registry.async_get(entity_id)
            if entry is None:
                raise entity_not_found(entity_id)
            if split_entity_id(entity_id)[0] not in domains:
                raise self.refuse_domain(entity_id)
            entries.append(entry)

        return [(entry, self.changes_for(entry, data)) for entry in entries]

    @callback
    def async_write(
        self, entity_registry: er.EntityRegistry, entity_id: str, changes: Changes
    ) -> None:
        """Write the changes of one entity into the options of the domain."""
        entry = entity_registry.entities[entity_id]
        options = dict(entry.options.get(self.domain, {}))
        for key, value in changes.items():
            if value is None:
                options.pop(key, None)
            else:
                options[key] = value

        entity_registry.async_update_entity_options(entity_id, self.domain, options)

    @callback
    def async_apply(self, plan: Plan) -> None:
        """Change what the plan says, on every entity in it."""
        entity_registry = er.async_get(self.hass)
        for entry, changes in plan:
            self.async_write(entity_registry, entry.entity_id, changes)

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        self.async_apply(self.async_plan(call.data[ATTR_ENTITY_ID], call.data))


class AbstractSpookUnitService(AbstractSpookEntitySettingService):
    """Set the unit an entity is shown in, where Home Assistant converts it.

    The same check the entity itself does when it reads the option: a
    device class Home Assistant can convert, a native unit it knows for that
    device class, and a unit it converts to. Anything else Home Assistant
    would store and then quietly ignore.
    """

    #: The domain's converters and the units its settings dialog offers, by
    #: device class.
    unit_converters: ClassVar[Mapping[Any, type[BaseUnitConverter]]]
    device_class_units: ClassVar[Mapping[Any, set[Any]]]
    #: Native units Home Assistant reads as another, the way it spells them.
    ambiguous_units: ClassVar[Mapping[str | None, str]]

    def convertible_units(self, entity: Any) -> list[str]:
        """Return the units Home Assistant shows this entity in, if any."""
        device_class = entity.device_class
        if (
            device_class not in self.unit_converters
            or device_class not in self.device_class_units
        ):
            return []

        valid_units = self.unit_converters[device_class].VALID_UNITS
        native_unit = entity.native_unit_of_measurement
        if self.ambiguous_units.get(native_unit, native_unit) not in valid_units:
            return []

        return sorted(
            (
                str(unit)
                for unit in self.device_class_units[device_class]
                if unit is not None and unit in valid_units
            ),
            key=str.casefold,
        )

    def changes_for(self, entry: er.RegistryEntry, data: Mapping[str, Any]) -> Changes:
        """Return the unit to show, after checking Home Assistant converts to it."""
        if (unit := data[CONF_UNIT_OF_MEASUREMENT]) is None:
            return {CONF_UNIT_OF_MEASUREMENT: None}

        # The registry knows neither the device class the entity converts by
        # nor its native unit. Only the entity does.
        if (entity := self.async_loaded_entity(entry.entity_id)) is None:
            raise entity_setting_not_loaded(entity_id=entry.entity_id)

        if not (units := self.convertible_units(entity)):
            raise unit_not_changeable(entity_id=entry.entity_id)

        if unit not in units:
            raise unit_not_convertible(
                entity_id=entry.entity_id,
                unit=unit,
                units=", ".join(units),
            )

        return {CONF_UNIT_OF_MEASUREMENT: unit}


CONF_DEFAULT_CODE = "default_code"


class AbstractSpookDefaultCodeService(AbstractSpookEntitySettingService):
    """Set the code an entity uses when an action is called without one.

    A code is a secret. Spook never puts it in a log line, an error or a
    response: an error names the entity, never what was asked to store.
    """

    def check_code(self, entry: er.RegistryEntry, code: str) -> None:
        """Raise when the entity cannot use this code.

        Nothing to check by default: an alarm control panel uses its default
        code whatever its code format says, even without one.
        """

    def changes_for(self, entry: er.RegistryEntry, data: Mapping[str, Any]) -> Changes:
        """Return the code to store, after checking the entity takes it."""
        # Empty is how the settings dialog takes a code away.
        if not (code := data[CONF_DEFAULT_CODE]):
            return {CONF_DEFAULT_CODE: None}

        self.check_code(entry, code)
        return {CONF_DEFAULT_CODE: code}
