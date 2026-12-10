"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ..nodes import (
    ZWAVE_JS_DOMAIN,
    NodeNotFoundError,
    async_describe_node,
    async_node_of_device,
)

if TYPE_CHECKING:
    from zwave_js_server.model.value import ConfigurationValue

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# A parameter with a handful of choices gets all of them, so a model can
# say which other one to pick. Some have a hundred, like a colour per
# number: those would swamp a page of fifty parameters, and the meaning of
# the value and of the default is there anyway.
_MAX_STATES: Final = 16


def _meaning(parameter: ConfigurationValue, value: Any) -> str | None:
    """Return what a value means, by the states of the parameter.

    Z-Wave JS keys those by the value as text.
    """
    if value is None:
        return None
    return parameter.metadata.states.get(str(value))


def _matches(parameter: ConfigurationValue, search: str) -> bool:
    """Return whether the parameter number, label or description match.

    A number is a parameter number: "1" is parameter 1, not every label
    with a 1 in it.
    """
    if search.isdigit():
        return search == str(parameter.property_)

    metadata = parameter.metadata
    wanted = search.casefold()
    return any(
        wanted in text.casefold()
        for text in (metadata.label, metadata.description)
        if text
    )


def _row(parameter: ConfigurationValue) -> JsonObjectType:
    """Return one parameter: its number, what it is, its value and range.

    What Z-Wave JS does not know is left out, rather than told as None: a
    value it never read, a unit a number does not have.
    """
    metadata = parameter.metadata
    fields: JsonObjectType = {
        "property": parameter.property_,
        "property_key": parameter.property_key,
        "endpoint": parameter.endpoint,
        "label": metadata.label,
        "description": metadata.description,
        "value": parameter.value,
        "value_meaning": _meaning(parameter, parameter.value),
        "default": metadata.default,
        "default_meaning": _meaning(parameter, metadata.default),
        "min": metadata.min,
        "max": metadata.max,
        "unit": metadata.unit,
        "writeable": metadata.writeable,
        "readable": metadata.readable,
    }
    row: JsonObjectType = {
        key: value for key, value in fields.items() if value is not None
    }
    if (states := metadata.states) and len(states) <= _MAX_STATES:
        row["states"] = states
    elif states:
        row["state_count"] = len(states)
    return row


def _next(total: int, offset: int, shown: int, *, search: str) -> str:
    """Return what to call now: the rest of the list, or how to change one."""
    if offset and offset >= total:
        return (
            f"The offset {offset} is past the end: there are {total} "
            "parameters. Ask again with a lower offset."
        )
    if not total:
        if search:
            return "spook__zwave_config_parameters without search for all of them."
        return (
            "Z-Wave JS knows no configuration parameters for this device: "
            "there is nothing to change."
        )

    steps = []
    if total > offset + shown:
        steps.append(
            "spook__zwave_config_parameters with the same device_id and "
            f"search and an offset of {offset + shown} for the rest of the "
            f"{total} parameters"
        )
    steps.append(
        "the action zwave_js.set_config_parameter with the parameter number, "
        "and the property_key for a partial one, to change one once the "
        "person agrees"
    )
    return "; ".join(steps) + "."


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how a Z-Wave device is configured, and what each setting means."""

    domain = ZWAVE_JS_DOMAIN
    name = "spook__zwave_config_parameters"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:z-wave"
    title = "Z-Wave configuration parameters"
    description = (
        "The configuration parameters of one Z-Wave device, as its device "
        "page shows them: parameter number (property), partial key, "
        "endpoint, label, description, the value now and what it means, "
        "the default and what it means, the range and unit, and whether it "
        "can be written. "
        "Use it when someone wants to change a Z-Wave device setting, like "
        "LED color, sensitivity, reporting interval or button behaviour, or "
        "asks what a parameter does. "
        "The possible states only when there are few. "
        "Search by number, label or description. Change one with the "
        "action zwave_js.set_config_parameter."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "device_id",
                description="The device ID of the Z-Wave device.",
            ): str,
            probatio.Optional(
                "search",
                description=(
                    "Only the parameters with this number, or with this text "
                    "in their label or description."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of parameters "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description=(
                    "How many parameters to skip, for the next page (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the parameters Z-Wave JS knows for the node."""
        try:
            _, node = async_node_of_device(hass, args["device_id"])
        except NodeNotFoundError as err:
            return error(str(err))

        # What Home Assistant's own configuration page reads, in the order
        # Z-Wave JS keeps them.
        parameters = list(node.get_configuration_values().values())
        if search := args.get("search", "").strip():
            parameters = [
                parameter for parameter in parameters if _matches(parameter, search)
            ]

        offset: int = args["offset"]
        page = parameters[offset : offset + args["limit"]]
        data: JsonObjectType = {
            **async_describe_node(hass, node),
            "total": len(parameters),
            "parameters": [_row(parameter) for parameter in page],
        }

        if not node.ready:
            data["warning"] = (
                "The interview of this node is not complete: these "
                "parameters can be missing, or hold values from before. "
                "Do not trust or change them until it is."
            )

        data["next"] = _next(len(parameters), offset, len(page), search=search)
        return ToolResult(data=data)
