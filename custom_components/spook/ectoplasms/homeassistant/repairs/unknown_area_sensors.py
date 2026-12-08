"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.helpers import area_registry as ar, entity_registry as er

from ....const import LOGGER
from ....references.entity_filtering import (
    async_filter_known_entity_ids,
    async_get_all_entity_ids,
)
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

# The area settings that name a sensor.
AREA_SENSOR_FIELDS = ("temperature_entity_id", "humidity_entity_id")

# Which sensors are gone picks the text, rather than a placeholder: words
# filled in here would stay English in every language the issue is shown in.
TRANSLATION_KEYS = {
    frozenset({"temperature_entity_id"}): "unknown_area_sensors_temperature",
    frozenset({"humidity_entity_id"}): "unknown_area_sensors_humidity",
    frozenset(AREA_SENSOR_FIELDS): "unknown_area_sensors_both",
}


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds areas whose temperature or humidity sensor is gone.

    Home Assistant checks the sensor when it is picked, and never again.
    Remove or rename it afterwards and the area keeps pointing at nothing,
    so Assist and area cards quietly lose the reading. Checked against the
    registry and the state machine, like every other unknown reference, and
    only once Home Assistant has started, so a sensor still loading is not
    mistaken for a missing one.
    """

    domain = "homeassistant"
    repair = "unknown_area_sensors"
    inspect_events = {
        ar.EVENT_AREA_REGISTRY_UPDATED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    # Home Assistant only takes a sensor for an area, so only a sensor
    # coming or going changes the answer. One without a unique ID arrives as
    # a state, without the entity registry hearing.
    inspect_on_entity_added_or_removed = "sensor"
    automatically_clean_up_issues = True
    excluded_by_label = "area"
    references_kind = "entity"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        known_entity_ids = async_get_all_entity_ids(self.hass)

        # Whether any area names a sensor at all. Most homes never set one,
        # and those have nothing here to pass.
        anything_to_look_at = False

        # Taken as a snapshot: describing what is missing can hand the event
        # loop a turn, and a change to the live collection during it ends the
        # inspection in a `RuntimeError`. #1558.
        for area in list(ar.async_get(self.hass).async_list_areas()):
            if any(getattr(area, field) for field in AREA_SENSOR_FIELDS):
                anything_to_look_at = True

            unknown = {
                field: entity_id
                for field in AREA_SENSOR_FIELDS
                if (entity_id := getattr(area, field))
                and async_filter_known_entity_ids(
                    self.hass, [entity_id], known_entity_ids=known_entity_ids
                )
            }
            if not unknown:
                continue

            placeholders = {
                "area": area.name,
                "entities": await async_describe_unknown_entities(
                    self.hass, sorted(unknown.values())
                ),
            }
            self.async_create_issue(
                issue_id=area.id,
                is_fixable=True,
                translation_key=TRANSLATION_KEYS[frozenset(unknown)],
                # Which setting points at the entity is part of the finding:
                # the same entity dangling from the other setting is a new
                # problem, not one somebody already chose to ignore.
                references={
                    f"{field}:{entity_id}" for field, entity_id in unknown.items()
                },
                # The fix flow is handed the data, not the placeholders, and
                # names the same things in its menu. It clears only the
                # settings listed here, the ones the user was shown.
                data={
                    "area_sensors_area_id": area.id,
                    "area_sensors_references": ",".join(
                        f"{field}:{entity_id}" for field, entity_id in unknown.items()
                    ),
                    **placeholders,
                },
                translation_placeholders=placeholders,
            )

        if not anything_to_look_at:
            self.async_found_nothing_to_look_at()
