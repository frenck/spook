"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import callback
from homeassistant.helpers.llm import ToolResult

from ....house.inventory import async_get_inventory
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....search.place_names import (
    async_find_area_id,
    async_find_floor_id,
    async_find_label,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_DEVICES: Final = "devices"
_ENTITIES: Final = "entities"


def _compact(row: dict[str, Any]) -> JsonObjectType:
    """Return a row without its empty fields: a model reads every one."""
    return {key: value for key, value in row.items() if value not in (None, [])}


def _section(rows: list[dict[str, Any]], name: str, limit: int) -> JsonObjectType:
    """Return the rows of one kind, as far as the limit goes."""
    section: JsonObjectType = {
        "total": len(rows),
        "items": [_compact(row) for row in rows[:limit]],
    }
    if len(rows) > limit:
        section["next"] = (
            f"{len(rows) - limit} more {name}. Narrow it down with a filter, "
            f"or ask again with a higher limit (max {MAX_LIMIT})."
        )
    return section


@dataclass(frozen=True, kw_only=True)
class _Filters:
    """What a row has to be, to be listed. None is anything."""

    area_id: str | None = None
    floor_id: str | None = None
    # The rows name their labels, they do not hold their IDs.
    label: str | None = None
    integration: str | None = None
    domain: str | None = None
    disabled: bool | None = None

    def passes(self, row: dict[str, Any]) -> bool:
        """Return whether a row passes every filter asked for."""
        wanted = {
            "area_id": self.area_id,
            "floor_id": self.floor_id,
            "integration": self.integration,
            "domain": self.domain,
        }
        if any(
            value is not None and row[field] != value for field, value in wanted.items()
        ):
            return False
        if self.label is not None and self.label not in row["labels"]:
            return False
        return (
            self.disabled is None or (row["disabled_by"] is not None) == self.disabled
        )


@callback
def _async_filters(hass: HomeAssistant, args: dict[str, Any]) -> _Filters | str:
    """Return the filters asked for, or why one names nothing there is."""
    area_id: str | None = None
    floor_id: str | None = None
    label: str | None = None

    if (area := args.get("area")) is not None and (
        (area_id := async_find_area_id(hass, area)) is None
    ):
        return (
            f"There is no area {area!r}. Find it with spook__search and "
            "kind 'area', or leave the area out."
        )

    if (floor := args.get("floor")) is not None and (
        (floor_id := async_find_floor_id(hass, floor)) is None
    ):
        return (
            f"There is no floor {floor!r}. Find it with spook__search and "
            "kind 'floor', or leave the floor out."
        )

    if (asked_label := args.get("label")) is not None:
        if (found := async_find_label(hass, asked_label)) is None:
            return (
                f"There is no label {asked_label!r}. Find it with spook__search "
                "and kind 'label', or leave the label out."
            )
        label = found.name

    # Integrations and domains are lower case, whatever a model sends.
    integration = args.get("integration")
    domain = args.get("domain")
    return _Filters(
        area_id=area_id,
        floor_id=floor_id,
        label=label,
        integration=integration.strip().casefold() if integration else None,
        domain=domain.strip().casefold() if domain else None,
        disabled=args.get("disabled"),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the devices and entities of this Home Assistant."""

    domain = DOMAIN
    name = "spook__list_devices_and_entities"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:devices"
    title = "List devices and entities"
    description = (
        "List devices and entities, one row each, filtered by area, floor, "
        "integration, domain, label or whether they are disabled. Use it "
        "when someone asks what is in the attic or another room, area or "
        "floor, which devices an integration like ZHA has, which entities "
        "are disabled, or wants an inventory of their devices, sensors, "
        "lights or switches. A device "
        "has its make, model, firmware, integration, area, floor, labels, "
        "whether it is disabled, and how many entities it has. An entity "
        "has its name, domain, integration, device, area, floor, labels, "
        "whether it is disabled or hidden, and its state. An entity without "
        "an area of its own is where its device is. Empty fields are left "
        "out. Devices sorted by name, "
        "entities by entity ID. To find something by what people call it, "
        "use spook__search instead."
    )
    annotations = READ_ONLY
    # Every entity comes with its state, people and where they are too.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "kind",
                description="Only devices, or only entities. Both when left out.",
            ): probatio.In((_DEVICES, _ENTITIES)),
            probatio.Optional(
                "area",
                description=(
                    "Only what is in this area, by ID, name or alias. "
                    "Entities count by their own area, or else their device's."
                ),
            ): str,
            probatio.Optional(
                "floor",
                description="Only what is on this floor, by ID, name or alias.",
            ): str,
            probatio.Optional(
                "integration",
                description=(
                    "Only what this integration provides, by its domain, "
                    "like 'zha' or 'hue'."
                ),
            ): str,
            probatio.Optional(
                "domain",
                description=(
                    "Only entities of this domain, like 'light' or 'sensor'. "
                    "Leaves devices out."
                ),
            ): str,
            probatio.Optional(
                "label",
                description="Only what has this label, by ID or name.",
            ): str,
            probatio.Optional(
                "disabled",
                description=(
                    "True for only what is disabled, false for only what is "
                    "not. Both when left out."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices, and of entities, to return "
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
        """List the devices and entities that pass every filter."""
        kind = args.get("kind")
        if kind == _DEVICES and args.get("domain") is not None:
            return error(
                "Devices have no domain. Leave the domain out, or ask for entities."
            )

        filters = _async_filters(hass, args)
        if isinstance(filters, str):
            return error(filters)

        inventory = async_get_inventory(hass)
        limit = args["limit"]
        data: JsonObjectType = {}

        # A device has no domain: asked for one, only entities answer.
        if kind in (None, _DEVICES) and filters.domain is None:
            devices = [row for row in inventory[_DEVICES] if filters.passes(row)]
            data[_DEVICES] = _section(devices, _DEVICES, limit)

        if kind in (None, _ENTITIES):
            entities = [row for row in inventory[_ENTITIES] if filters.passes(row)]
            data[_ENTITIES] = _section(entities, _ENTITIES, limit)

        return ToolResult(data=data)
