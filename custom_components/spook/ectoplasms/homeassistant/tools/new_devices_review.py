"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.homeassistant.exposed_entities import (
    DEFAULT_EXPOSED_DOMAINS,
)
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult, format_short_ids
from homeassistant.loader import Integration, async_get_integrations
from homeassistant.util import dt as dt_util

from ....assist.tools import ASSIST, exposed_entities, is_exposed
from ....base.core_compat import async_is_child_device
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
    error,
)
from ....llm_tools.config_entries import async_flow_title, is_discovery
from ....xray.model import async_get_xray
from ....xray.tools import not_read_says
from ....xray.usage import async_get_xray_usage, async_impact, async_not_read
from .organizing_audit import LEFT_OUT_WHY, House

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.model import Model
    from ....xray.usage import Usages

_DEFAULT_DAYS: Final = 7
_MAX_DAYS: Final = 365

# What is still to do for a new device, in the order an answer lists it.
NO_AREA: Final = "no_area"
DEFAULT_NAME: Final = "default_name"
NOT_USED: Final = "not_used"
NOT_EXPOSED: Final = "not_exposed"
ENTITIES_UNAVAILABLE: Final = "entities_unavailable"
ENTITIES_DISABLED: Final = "entities_disabled_by_integration"
KINDS: Final = (
    NO_AREA,
    DEFAULT_NAME,
    NOT_USED,
    NOT_EXPOSED,
    ENTITIES_UNAVAILABLE,
    ENTITIES_DISABLED,
)

# What each kind means, said once per answer rather than with every device.
_KIND_SAYS: Final = {
    NO_AREA: "The device is in no area. Put it in the room it is in.",
    DEFAULT_NAME: (
        "The device kept the name its integration gave. Often fine: rename "
        "it only when that name does not say what it is to the people of "
        "this house."
    ),
    NOT_USED: (
        "No automation, script or scene uses the device or one of its "
        "entities, also not through its area, floor or a label. Fine for "
        "something only looked at; otherwise an idea may help."
    ),
    NOT_EXPOSED: (
        "Assist could control this device, but none of its entities that "
        "Assist would take are exposed to it. Ask before exposing a lock, "
        "alarm, cover or camera."
    ),
    ENTITIES_UNAVAILABLE: (
        "These entities of the device are unavailable now: it may still be "
        "pairing, out of reach, or not set up."
    ),
    ENTITIES_DISABLED: (
        "The integration disabled these entities by default, mostly "
        "diagnostics few people need. Enable only the ones the person wants."
    ),
}

# The tool that does it, per kind. The `config__` ones are Home Assistant's
# own, on its administrator API: Spook has none for areas or names.
_NEXT: Final = {
    NO_AREA: "config__update_device_settings with area_id",
    DEFAULT_NAME: "config__update_device_settings with name_by_user",
    NOT_USED: (
        "spook__list_ideas for what to do with it; spook__xray_impact for what uses it"
    ),
    NOT_EXPOSED: "spook__set_exposure",
    ENTITIES_UNAVAILABLE: "spook__why with one of the entity_ids",
    ENTITIES_DISABLED: "config__update_entity_settings with disabled_by null",
}

_DISCOVERY_NEXT: Final = (
    "config__configure_flow with the flow_id to set it up; "
    "spook__ignore_discovery to stop Home Assistant offering it"
)

# A device that never set off a discovery is still on the network. Asked
# what is new, or what could be added, that is where the rest is.
_ON_THE_NETWORK: Final = (
    "For every device on the network that is not in Home Assistant yet, call "
    "spook__network_devices with unknown_only."
)

# What places can use a device in a way the person set up on purpose.
# Dashboards, groups and helpers only show or bundle it.
_USING_KINDS: Final = ("automation", "script", "scene")


def _todo(kind: str, **details: Any) -> JsonObjectType:
    """Return one thing still to do for a device."""
    return {"kind": kind, **details, "next": _NEXT[kind]}


def _entity_todos(
    hass: HomeAssistant, entries: list[er.RegistryEntry]
) -> list[JsonObjectType]:
    """Return what is still to do about the entities of one device."""
    todos: list[JsonObjectType] = []
    enabled = [entry for entry in entries if entry.disabled_by is None]

    # What Assist takes on its own when new entities are exposed to it:
    # what is there to control, not a setting or a hidden helper part.
    controllable = [
        entry.entity_id
        for entry in enabled
        if entry.domain in DEFAULT_EXPOSED_DOMAINS
        and entry.entity_category is None
        and entry.hidden_by is None
    ]
    if controllable and not any(
        is_exposed(hass, ASSIST, entity_id) for entity_id in controllable
    ):
        todos.append(_todo(NOT_EXPOSED, entity_ids=sorted(controllable)))

    if unavailable := sorted(
        entry.entity_id
        for entry in enabled
        if (state := hass.states.get(entry.entity_id)) is not None
        and state.state == STATE_UNAVAILABLE
    ):
        todos.append(_todo(ENTITIES_UNAVAILABLE, entity_ids=unavailable))

    if disabled := sorted(
        entry.entity_id
        for entry in entries
        if entry.disabled_by is er.RegistryEntryDisabler.INTEGRATION
    ):
        todos.append(_todo(ENTITIES_DISABLED, entity_ids=disabled))

    return todos


def _usage_todo(
    hass: HomeAssistant, model: Model, usages: Usages, device_id: str
) -> JsonObjectType | None:
    """Return the to-do when nothing uses the device, None when something does.

    Asked the way X-ray asks it: the device with its twins, by name and
    through its area, floor or labels. A device X-ray does not know yet,
    added a moment ago, is not called unused.
    """
    impact = async_impact(hass, model, usages, device_id=device_id)
    if impact is None:
        return None

    if any(impact["uses"][kind] for kind in _USING_KINDS):
        return None
    return _todo(NOT_USED)


def _device_row(
    hass: HomeAssistant,
    house: House,
    model: Model,
    usages: Usages,
    device: dr.DeviceEntry,
) -> JsonObjectType:
    """Return a new device with what is still to do for it."""
    left_out = house.why_left_out(device)
    area_name = house.area_name(house.area_of_device(device))

    todos: list[JsonObjectType] = []
    if area_name is None and left_out is None:
        todos.append(_todo(NO_AREA))

    # A service, like an account of an online service, has a name that
    # says what it is: nobody renames those.
    if not device.name_by_user and left_out != "service":
        todos.append(_todo(DEFAULT_NAME))

    if (not_used := _usage_todo(hass, model, usages, device.id)) is not None:
        todos.append(not_used)

    entries = er.async_entries_for_device(
        er.async_get(hass), device.id, include_disabled_entities=True
    )
    todos.extend(_entity_todos(hass, entries))
    todos.sort(key=lambda todo: KINDS.index(todo["kind"]))

    # The maker, model and integration are the parent's for a child device.
    maker = house.maker_of(device)
    known = model.devices.get(device.id)
    row: JsonObjectType = {
        "device_id": device.id,
        "name": device.name_by_user or device.name or device.id,
        "added": device.created_at.isoformat(),
        "integration_name": known.integration_name if known else None,
        "manufacturer": None if async_is_child_device(maker) else maker.manufacturer,
        "model": None if async_is_child_device(maker) else maker.model,
        "area": area_name,
        "entities": len(entries),
        "todo": todos,
    }
    if left_out is not None:
        row["needs_no_area"] = LEFT_OUT_WHY[left_out]
    return row


def _since(args: dict[str, Any]) -> datetime:
    """Return the moment a device has to be added after to be new."""
    if "since_hours" in args:
        return dt_util.utcnow() - timedelta(hours=args["since_hours"])
    return dt_util.utcnow() - timedelta(days=args.get("since_days", _DEFAULT_DAYS))


def _new_devices(
    house: House, since: datetime
) -> tuple[list[dr.DeviceEntry], Counter[str]]:
    """Return the devices added since, newest first, and how many were left out.

    A disabled device is not in use, so nothing is to do for it yet.
    """
    left_out: Counter[str] = Counter()
    new: list[dr.DeviceEntry] = []
    for device in house.devices:
        if device.created_at < since:
            continue
        if device.disabled_by is not None:
            left_out["disabled"] += 1
            continue
        new.append(device)

    new.sort(key=lambda device: device.created_at, reverse=True)
    return new, left_out


async def _async_review(
    hass: HomeAssistant, since: datetime
) -> tuple[list[JsonObjectType], Counter[str], Usages]:
    """Return every new device with what is left to do, and what was left out.

    Every one, not only the page shown, to count what is left over all of
    them. With the usages X-ray read, to say what it could not.
    """
    # The model first, then the usages, then the registries. A device X-ray
    # does not know yet is never called unused, so one added while the
    # usages are read cannot be called unused for a place read before it.
    # A device the model knows has its places read after it, at every ask:
    # the usages compare every place with what they kept. Nothing is
    # awaited after the usages, so the devices are the ones of then.
    model = await async_get_xray(hass).async_index()
    usages = await async_get_xray_usage(hass).async_usages()
    house = House(hass)

    new, left_out = _new_devices(house, since)
    rows = [_device_row(hass, house, model, usages, device) for device in new]
    return rows, left_out, usages


async def _async_discovered(hass: HomeAssistant, language: str) -> list[JsonObjectType]:
    """Return the discoveries that wait to be set up, or ignored.

    Each with the short flow ID Home Assistant's own flow tools take, made
    longer where two flows of an integration end the same.
    """
    in_progress = hass.config_entries.flow.async_progress()
    short_ids = format_short_ids(
        (flow["handler"], flow["flow_id"]) for flow in in_progress
    )
    flows = [flow for flow in in_progress if is_discovery(flow)]
    found = await async_get_integrations(hass, {flow["handler"] for flow in flows})

    rows: list[JsonObjectType] = []
    for flow in flows:
        integration = found.get(flow["handler"])
        rows.append(
            {
                "flow_id": short_ids[flow["flow_id"]],
                "integration": flow["handler"],
                "integration_name": integration.name
                if isinstance(integration, Integration)
                else flow["handler"],
                "title": await async_flow_title(hass, flow, language),
                "source": flow["context"].get("source"),
            }
        )
    return sorted(rows, key=lambda row: str(row["title"]).casefold())


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what is still to do for the devices added lately."""

    domain = DOMAIN
    name = "spook__new_devices_review"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "spook:devices-plus"
    title = "Review new devices"
    description = (
        "What came into this house lately, and what is still to do for it. "
        "Use it when someone just added, paired or installed a device and "
        "asks what is new, or what is left to do or set up for it. The "
        "devices added in the last days (default 7) or hours, newest first, "
        "each with its to-do: no_area (in no room), default_name (kept the "
        "integration's name; often fine), not_used (no automation, script or "
        "scene uses it, also not through its area), not_exposed (Assist could "
        "control it, but nothing of it is exposed), entities_unavailable, and "
        "entities_disabled_by_integration (mostly diagnostics, on purpose). "
        "Each to-do names the tool that does it, and what each kind means is "
        "said once, under kinds. Service devices, and phones of the companion "
        "app, need no area, and say so under needs_no_area; disabled devices "
        "are left out and counted. Also lists the discoveries that wait to be "
        "set up, as new hardware often shows up there first. For how the "
        "whole house is sorted, use spook__organizing_audit. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "since_days",
                description=(
                    "Devices added in this many days "
                    f"(default: {_DEFAULT_DAYS}, max: {_MAX_DAYS})."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=_MAX_DAYS)),
            probatio.Optional(
                "since_hours",
                description=(
                    "Devices added in this many hours, instead of days "
                    f"(max: {_MAX_DAYS * 24})."
                ),
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_DAYS * 24)
            ),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description=(
                    "Skip this many devices first, to read on where the last "
                    "answer stopped (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the new devices, and what is left to do for each."""
        if "since_days" in args and "since_hours" in args:
            return error("Give since_days or since_hours, not both.")

        since = _since(args)

        discovered = await _async_discovered(
            hass, conversation_language(hass, llm_context)
        )
        rows, left_out, usages = await _async_review(hass, since)
        counts = Counter(todo["kind"] for row in rows for todo in row["todo"])

        offset, limit = args["offset"], args["limit"]
        shown = rows[offset : offset + limit]

        data: JsonObjectType = {
            "since": since.isoformat(),
            "total": len(rows),
            "counts": {kind: counts[kind] for kind in KINDS if counts[kind]},
            "devices": shown,
            "kinds": {kind: _KIND_SAYS[kind] for kind in KINDS if counts[kind]},
            "discovered": discovered,
        }
        if discovered:
            data["discovered_next"] = _DISCOVERY_NEXT
        data["what_else"] = _ON_THE_NETWORK
        if left_out:
            data["left_out"] = dict(left_out)

        # Whether Assist takes new entities on its own: when it does not,
        # every new device is unexposed, and that may well be on purpose.
        if counts[NOT_EXPOSED]:
            data["assist_exposes_new_entities"] = exposed_entities(
                hass
            ).async_get_expose_new_entities(ASSIST)

        # Unused is what X-ray could read: what it could not is said, so a
        # device is not taken for unused on that alone.
        if counts[NOT_USED]:
            data["not_read"] = not_read_says(async_not_read(hass, usages).as_dict())

        if (left := len(rows) - offset - len(shown)) > 0:
            data["next"] = f"{left} more. Ask again with offset {offset + len(shown)}."
        return ToolResult(data=data)
