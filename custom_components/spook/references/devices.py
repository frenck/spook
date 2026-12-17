"""Spook - Your homie. The devices an automation or script names.

Shared by the repairs about unknown devices and the ones about devices
Home Assistant split. Both have to read the same references, or one of
them reports what the other leaves alone.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr

from ..templates.reading import device_ids_in_configuration
from .extraction import (
    PLATFORM_KEY_EXCLUDED_KEYS,
    core_references,
    extract_targets_from_config,
    names_given_to_templates,
    only_in_disabled_steps,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Collection

    from homeassistant.core import HomeAssistant

# Home Assistant Core keeps the ID a device was split from working until
# this version. Its developer blog says so for 2027.8.
SPLIT_DEVICE_IDS_STOP_WORKING_IN: Final = "2027.8.0"


def _event_trigger_device_ids_here(config: dict[str, Any]) -> set[str]:
    """Return the device IDs this node filters on, if it is an event trigger."""
    if config.get("platform", config.get("trigger")) != "event" or not isinstance(
        event_data := config.get("event_data"), dict
    ):
        return set()

    value = event_data.get("device_id")
    if isinstance(value, str):
        return {value}
    if isinstance(value, list):
        return {item for item in value if isinstance(item, str)}
    return set()


def extract_event_data_device_ids_from_trigger_config(
    config: dict[str, Any] | list,
) -> set[str]:
    """Extract device IDs from event trigger data."""
    device_ids = set()

    if not config:
        return device_ids

    if isinstance(config, list):
        for item in config:
            device_ids.update(extract_event_data_device_ids_from_trigger_config(item))
        return device_ids

    if not isinstance(config, dict):
        return device_ids

    device_ids.update(_event_trigger_device_ids_here(config))

    # Action data, variables and payloads can hold a mapping shaped like an
    # event trigger. Nothing waits on it, so it is no trigger.
    for key, value in config.items():
        if key in PLATFORM_KEY_EXCLUDED_KEYS:
            continue
        if isinstance(value, (dict, list)):
            device_ids.update(extract_event_data_device_ids_from_trigger_config(value))

    return device_ids


def device_ids_named_in(
    entity: Any,
    *,
    leave_out: Callable[[dict[str, Any]], set[str]] | None = None,
    area_ids: Collection[str] = frozenset(),
) -> set[str]:
    """Return the device IDs an automation or script names.

    What Home Assistant says it references, what Spook's own walk of the
    configuration finds, and what the device functions in its templates
    look up. What only a disabled step names is left out.

    Home Assistant counts the `device_id` an event trigger filters on as a
    reference. `leave_out` reads the IDs out of the configuration that do
    not count from that list. Only from that list: the walk never reads an
    event payload, so an ID it finds as well is named somewhere else too.

    `area_ids` are the areas there are, see `device_ids_in_raw_config`.
    """
    device_ids = core_references(entity, "devices")

    if not (raw_config := getattr(entity, "raw_config", None)):
        return device_ids

    if leave_out is not None:
        device_ids -= leave_out(raw_config)

    shadowed = names_given_to_templates(raw_config)
    device_ids.update(device_ids_in_raw_config(raw_config, shadowed, area_ids=area_ids))

    # A disabled step does nothing, so what only it names is left out.
    device_ids -= only_in_disabled_steps(
        raw_config,
        lambda found: device_ids_in_raw_config(found, shadowed, area_ids=area_ids),
    )
    return device_ids


def device_ids_in_raw_config(
    raw_config: Any,
    shadowed: frozenset[str] | None = None,
    *,
    area_ids: Collection[str] = frozenset(),
) -> set[str]:
    """Return the device IDs a configuration names, as it is written down.

    Every `device_id` in it, wherever it nests, and what the device
    functions in its templates look up. Disabled steps included: leaving
    those out is up to the caller. For what Home Assistant keeps no
    references of, like a template entity, this is all there is.

    `shadowed` are the names it gives its templates, as variables or
    fields, which hide a call. Read from `raw_config` when not given.

    `area_ids` are the areas there are. `area_name` and `labels` take one
    of those as the area, even when it is shaped like a device ID. #3260.
    """
    if shadowed is None:
        shadowed = names_given_to_templates(raw_config)

    # Every target, wherever it nests. Home Assistant's own references miss
    # some, like those in repeat sequences.
    return (
        set(extract_targets_from_config(raw_config).device_ids)
        | set(device_ids_in_configuration(raw_config, shadowed, "devices"))
        | device_ids_in_configuration(
            raw_config, shadowed, "devices_or_areas"
        ).difference(area_ids)
    )


def event_trigger_device_ids(raw_config: dict[str, Any]) -> set[str]:
    """Return the device IDs event triggers filter on, wherever they are.

    The triggers of an automation, and those a `wait_for_trigger` waits
    for, in an automation and in a script alike.
    """
    return extract_event_data_device_ids_from_trigger_config(raw_config)


def event_trigger_device_ids_in_triggers(raw_config: dict[str, Any]) -> set[str]:
    """Return the device IDs the event triggers of an automation filter on."""
    return extract_event_data_device_ids_from_trigger_config(
        raw_config.get("trigger")
    ) | extract_event_data_device_ids_from_trigger_config(raw_config.get("triggers"))


class SplitDeviceReferencesRepairMixin:  # pylint: disable=too-few-public-methods
    """Report the device IDs Home Assistant split into one device per entry.

    Home Assistant Core 2026.8 split a device that belonged to several
    integration entries into one device per entry. The ID it had is no
    device anymore, but each device it was split into remembers it. Anything
    else is not for these repairs: a live device is fine, and an unknown one
    is what the unknown device repairs are for.

    The old ID is only looked up in what the registry says it was split
    into, so a `device_id` of an integration's own making, like a Zigbee
    address, is never taken for one.
    """

    hass: HomeAssistant

    # What the issue shows of a device the old one was split into.
    _NAMES_SHOWN = frozenset({"name", "name_by_user"})

    @callback
    def _device_registry_event_worth_a_look(
        self,
        event_data: dr.EventDeviceRegistryUpdatedData,
    ) -> bool:
        """Return whether the event is worth looking at again.

        The issue names the devices an old ID was split into. Renaming one
        of those changes the issue, which the shared filter does not know:
        for the other device repairs, a name is nothing they show.
        """
        if (
            event_data["action"] == "update"
            and self._NAMES_SHOWN & set(event_data["changes"])
            and (device := dr.async_get(self.hass).async_get(event_data["device_id"]))
            and (old_id := getattr(device, "composite_device_id", None))
            and old_id in (self._referenced_device_ids or ())
        ):
            return True

        return super()._device_registry_event_worth_a_look(event_data)  # type: ignore[misc]

    def _splits_of(self, device_id: str) -> list[dr.DeviceEntry]:
        """Return the devices the device by this ID was split into."""
        return dr.async_get(self.hass).async_get_devices_for_composite_device_id(
            device_id
        )

    def _old_device_ids(self, device_ids: set[str]) -> set[str]:
        """Return the IDs of devices that were split, out of these."""
        return {
            device_id
            for device_id in device_ids
            if isinstance(device_id, str) and self._splits_of(device_id)
        }

    def _describe_split(self, device: dr.DeviceEntry) -> str:
        """Return a device split from an old one, the way the device picker has it."""
        name = device.name_by_user or device.name or device.id
        entry = self.hass.config_entries.async_get_entry(device.config_entry_id)
        # The event trigger editor takes its event data as YAML, so the new
        # ID is what goes there. The device picker does not come into it.
        if entry is None:
            return f"{name}: `{device.id}`"
        return f"{name}, from {entry.title} (`{entry.domain}`): `{device.id}`"

    def _format_references(self, references: list[str]) -> str:
        """Return each old ID with the devices it was split into."""
        lines: list[str] = []
        for device_id in references:
            lines.append(f"- `{device_id}`, split into:")
            lines.extend(
                f"  - {self._describe_split(device)}"
                for device in self._splits_of(device_id)
            )
        return "\n".join(lines)
