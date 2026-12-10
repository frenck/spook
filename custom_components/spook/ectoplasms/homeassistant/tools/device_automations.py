"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.device_automation import (
    DeviceAutomationType,
    InvalidDeviceAutomationConfig,
    async_get_device_automation_platform,
    async_get_device_automations,
)
from homeassistant.components.device_automation.exceptions import EntityNotFound
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import CONF_DOMAIN, CONF_ENTITY_ID, CONF_PLATFORM
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.llm import ToolResult

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_KINDS: Final = {
    "trigger": DeviceAutomationType.TRIGGER,
    "condition": DeviceAutomationType.CONDITION,
    "action": DeviceAutomationType.ACTION,
}

_PREFER_STATE: Final = (
    "Items with an entity can also be written as a state or numeric state "
    "trigger or condition, or an action on that entity, which reads better "
    "and survives replacing the device. Device items without an entity, "
    "like button presses, have no such form."
)


def _paste_ready(kind: str, automation: dict[str, Any]) -> dict[str, Any]:
    """Return the config the way it goes into an automation.

    Home Assistant adds metadata for its editor, which an automation does
    not take. A trigger still comes with `platform`, the key the editor
    and the documentation call `trigger` these days.
    """
    config = {key: value for key, value in automation.items() if key != "metadata"}
    if kind == "trigger" and CONF_PLATFORM in config:
        config = {"trigger": config.pop(CONF_PLATFORM), **config}
    return config


async def _async_fields(
    hass: HomeAssistant,
    automation_type: DeviceAutomationType,
    automation: dict[str, Any],
) -> list[Any]:
    """Return the extra fields an automation takes, like `for` or brightness.

    What the device_automation/*/capabilities websocket commands answer, the
    way they answer it. Their own function is private, so the same steps
    are taken here with what device_automation offers. Like there, an
    integration without the platform, or an entity that is gone, has no
    extra fields rather than an error.
    """
    try:
        platform = await async_get_device_automation_platform(
            hass, automation[CONF_DOMAIN], automation_type
        )
    except InvalidDeviceAutomationConfig:
        return []

    get_capabilities = getattr(
        platform, automation_type.value.get_capabilities_func, None
    )
    if get_capabilities is None:
        return []

    try:
        capabilities = await get_capabilities(hass, automation)
    except EntityNotFound, InvalidDeviceAutomationConfig:
        return []

    if (extra_fields := capabilities.get("extra_fields")) is None:
        return []
    return probatio.to_field_list(extra_fields, custom_serializer=cv.custom_serializer)


async def _async_item(
    hass: HomeAssistant,
    kind: str,
    automation: dict[str, Any],
) -> JsonObjectType:
    """Return one device automation, with the fields it takes on top."""
    item: JsonObjectType = {"config": _paste_ready(kind, automation)}

    # The editor saves the entity by its registry ID, which survives a
    # rename. Ready to paste as it is, unreadable to a person.
    if (entity := automation.get(CONF_ENTITY_ID)) is not None:
        item["entity"] = er.async_resolve_entity_id(er.async_get(hass), entity)
    if automation.get("metadata", {}).get("secondary"):
        item["secondary"] = True

    # Integration code: one that fails takes only its own item along.
    try:
        item["fields"] = await _async_fields(hass, _KINDS[kind], automation)
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        item["fields_error"] = (
            f"{automation.get(CONF_DOMAIN)} could not tell the extra fields: "
            f"{str(err) or type(err).__name__}"
        )
    return item


def _order(automation: dict[str, Any]) -> tuple[bool, bool]:
    """Sort what has no entity first, and the entities the editor hides last.

    What has no entity is what only a device automation can do.
    """
    return (
        CONF_ENTITY_ID in automation,
        bool(automation.get("metadata", {}).get("secondary")),
    )


async def _async_section(
    hass: HomeAssistant,
    kind: str,
    device_id: str,
    entity_id: str | None,
    limit: int,
) -> JsonObjectType:
    """Return the automations of one kind the device offers."""
    try:
        found = await async_get_device_automations(hass, _KINDS[kind], [device_id])
    # One integration failing to list fails this kind for the device, and
    # Home Assistant does not say which. The other kinds still answer.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:  # noqa: BLE001
        return {
            "error": (
                f"Home Assistant could not list the device {kind}s: "
                f"{str(err) or type(err).__name__}"
            )
        }

    entity_registry = er.async_get(hass)
    automations = found.get(device_id, [])
    if entity_id is not None:
        automations = [
            automation
            for automation in automations
            if CONF_ENTITY_ID in automation
            and er.async_resolve_entity_id(entity_registry, automation[CONF_ENTITY_ID])
            == entity_id
        ]

    ordered = sorted(automations, key=_order)
    items = await asyncio.gather(
        *(_async_item(hass, kind, automation) for automation in ordered[:limit])
    )

    section: JsonObjectType = {"total": len(automations), "items": list(items)}
    if len(automations) > limit:
        section["next"] = (
            f"{len(automations) - limit} more {kind}s. Narrow it down to one "
            f"entity, or ask again with a higher limit (max {MAX_LIMIT})."
        )
    return section


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the device triggers, conditions and actions of one device."""

    domain = DOMAIN
    name = "spook__device_automations"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:automation-trigger"
    title = "List what a device offers to automations"
    description = (
        "List the device triggers, conditions and actions Home Assistant "
        "offers for one device, the ones the automation editor shows under "
        "Device. Use it when someone wants to automate a remote, button, "
        "scene controller or doorbell press, or asks what device triggers, "
        "conditions or actions a device has. "
        "Each item has its config ready to paste into an automation "
        "(device_id, domain, type, subtype, entity_id as the editor saves "
        "it), the entity it is about, and the extra fields it takes, like "
        "'for' or 'brightness_pct', with their types or selectors. Never "
        "guess a device trigger config: copy it from here. When to use a "
        "device trigger: for what only fires an event and has no entity "
        "that changes, like the buttons of a remote, a ZHA or Z-Wave scene "
        "controller, or a doorbell press without an event entity; those "
        "items have no entity and come first. Anything with an entity is "
        "better written as a state or numeric state trigger or condition, "
        "or an action on that entity: it reads plainly, and keeps working "
        "when the device is replaced. An integration that fails to tell "
        "the extra fields is noted on its item. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device",
                description="The device: its device ID, or its name.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "kinds",
                description=(
                    "Only these kinds: 'trigger', 'condition', 'action'. "
                    "All three when left out."
                ),
            ): probatio.All([probatio.In(tuple(_KINDS))], probatio.Length(min=1)),
            probatio.Optional(
                "entity",
                description=(
                    "Only what is about this entity of the device, like "
                    "'light.hallway'."
                ),
            ): cv.entity_id,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of items of each kind to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List what the device offers, kind by kind."""
        try:
            thing = async_find_thing(hass, args["device"].strip(), "device")
        except ThingNotFoundError as err:
            return error(str(err))

        device = dr.async_get(hass).async_get(thing.id)
        if device is None:
            return error(f"The device {args['device']!r} is gone.")

        entity_id: str | None = args.get("entity")
        if entity_id is not None:
            entry = er.async_get(hass).async_get(entity_id)
            if entry is None or entry.device_id != device.id:
                return error(
                    f"{entity_id} is not an entity of this device. Leave the "
                    "entity out to see everything the device offers."
                )

        kinds = [kind for kind in _KINDS if kind in args.get("kinds", _KINDS)]
        sections = await asyncio.gather(
            *(
                _async_section(hass, kind, device.id, entity_id, args["limit"])
                for kind in kinds
            )
        )

        data: JsonObjectType = {
            "device": {
                "device_id": device.id,
                "name": device.name_by_user or device.name,
            },
        }
        data.update(
            {f"{kind}s": section for kind, section in zip(kinds, sections, strict=True)}
        )
        if any(
            "entity" in item
            for section in sections
            for item in section.get("items", [])
        ):
            data["hint"] = _PREFER_STATE
        return ToolResult(data=data)
