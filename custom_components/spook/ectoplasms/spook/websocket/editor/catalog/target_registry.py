"""Names and relationships needed to complete Home Assistant targets."""

from __future__ import annotations

import asyncio
from itertools import chain
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from ......base.core_compat import async_get_child_devices, async_get_device_entries
from ......references.entity_renames import async_get_entity_renames
from ....editor.capabilities import TARGET_REGISTRY
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterable

    from homeassistant.core import HomeAssistant

# How many entities or devices are described before Home Assistant gets a turn
# for its own work.
_PER_TURN: Final = 500


def _target(identifier: str, **fields: Any) -> dict[str, Any]:
    """Omit empty optional fields from the registry snapshot."""
    if aliases := fields.get("aliases"):
        fields["aliases"] = [alias for alias in aliases if alias != fields.get("name")]
    return {
        "id": identifier,
        **{
            key: value
            for key, value in fields.items()
            if value or (key == "level" and value == 0)
        },
    }


def _integrations(hass: HomeAssistant, device: dr.BaseDeviceEntry) -> list[str]:
    """Filter device selectors by integration without exposing config entry IDs."""
    ids = (
        device.config_entries
        if device.is_composite_device
        else {device.config_entry_id}
    )
    return sorted(
        {
            entry.domain
            for key in ids
            if (entry := hass.config_entries.async_get_entry(key))
        }
    )


def _device_filters(device: dr.BaseDeviceEntry) -> dict[str, str | None]:
    """Expose device selector metadata only when the device owns it."""
    if not isinstance(device, dr.DeviceEntry):
        return {}
    return {
        "manufacturer": device.manufacturer,
        "model": device.model,
        "model_id": device.model_id,
    }


async def _in_turns[ThingT](things: Iterable[ThingT]) -> AsyncIterator[ThingT]:
    """Go over what is there now, with turns for Home Assistant in between."""
    for number, thing in enumerate([*things], 1):
        if number % _PER_TURN == 0:
            await asyncio.sleep(0)
        yield thing


async def _async_snapshot(hass: HomeAssistant) -> dict[str, Any]:
    """Keep only the fields used for suggestions and resolving target IDs.

    A registry can change between two turns, and then a part of the answer is
    from before that. The editor hears of the change before it gets the answer,
    and asks again.
    """
    devices = dr.async_get(hass)
    renames = async_get_entity_renames(hass).async_replacements(limit=256)
    return {
        **({"entity_renames": renames} if renames else {}),
        "entities": [
            _target(
                entry.entity_id,
                name=(name := er.async_get_full_entity_name(hass, entry)),
                # What `er.async_get_entity_aliases` gives. That one works out the
                # name again, which is most of the work in here.
                aliases=[
                    (name if alias is er.COMPUTED_NAME else alias).strip()
                    for alias in entry.aliases
                ],
                area_id=entry.area_id,
                device_id=entry.device_id,
                labels=sorted(entry.labels),
                disabled=entry.disabled,
                hidden=entry.hidden,
                category=entry.entity_category,
                integrations=[entry.platform],
            )
            async for entry in _in_turns(er.async_get(hass).entities.values())
        ],
        "devices": [
            _target(
                device.id,
                name=device.name_by_user or device.name or device.id,
                area_id=dr.async_get_effective_area_id(hass, device),
                parent_id=getattr(device, "parent_device_id", None),
                labels=sorted(device.labels),
                disabled=device.disabled,
                integrations=_integrations(hass, device),
                **_device_filters(device),
            )
            async for device in _in_turns(
                chain(
                    async_get_device_entries(devices), async_get_child_devices(devices)
                )
            )
        ],
        "areas": [
            _target(
                area.id,
                name=area.name,
                icon=area.icon,
                aliases=sorted(area.aliases),
                floor_id=area.floor_id,
                labels=sorted(area.labels),
            )
            for area in ar.async_get(hass).async_list_areas()
        ],
        "floors": [
            _target(
                floor.floor_id,
                name=floor.name,
                icon=floor.icon,
                level=floor.level,
                aliases=sorted(floor.aliases),
            )
            for floor in fr.async_get(hass).async_list_floors()
        ],
        "labels": [
            _target(label.label_id, name=label.name)
            for label in lr.async_get(hass).async_list_labels()
        ],
    }


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Read the current home registries for target completion."""

    command = TARGET_REGISTRY
    admin_only = True
    schema = {}

    @override
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Return what there is to target."""
        return await _async_snapshot(hass)
