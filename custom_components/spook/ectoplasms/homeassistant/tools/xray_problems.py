"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.translation import async_get_translations

from ....house.things import ThingNotFoundError, async_find_thing
from ....llm_tools.base import (
    READ_ONLY,
    WHAT_ELSE,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
    error,
    render,
)
from ....xray.model import async_get_xray
from ....xray.problems import MARK_UNREACHABLE, NotFoundError, async_problems
from ....xray.tools import PLACE_FILTER

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....xray.model import Model

_DEFAULT_LIMIT: Final = 20
_MAX_LIMIT: Final = 100

_HINT: Final = (
    "A device that runs on a battery and is not reachable may be asleep or "
    "gone: say both, never pick one. Every repair opens on Home Assistant's "
    "repairs page; spook__list_ghosts says more about one of Spook's."
)


def _scope(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[str | None, str | None] | str:
    """Return the floor and the area asked for, or why there is none."""
    if "area" in args and "floor" in args:
        return "Ask for a floor or an area, not both."

    try:
        if "floor" in args:
            return async_find_thing(hass, args["floor"], "floor").id, None
        if "area" in args:
            return None, async_find_thing(hass, args["area"], "area").id
    except ThingNotFoundError as err:
        return str(err)

    return None, None


def _area_name(model: Model, area_id: str | None) -> str | None:
    """Return the name of an area, None for no room yet."""
    return model.areas[area_id].name if area_id in model.areas else None


async def _async_titles(
    hass: HomeAssistant, llm_context: LLMContext, repairs: dict[str, dict[str, Any]]
) -> dict[str, str]:
    """Return the title of every repair, the way the repairs page says it.

    Looked up by its translation key, else its ID, and without a title the
    integration and that key: the repairs page's own fallback.
    """
    domains = {repair["domain"] for repair in repairs.values()}
    if not domains:
        return {}

    strings = await async_get_translations(
        hass, conversation_language(hass, llm_context), "issues", domains
    )
    titles: dict[str, str] = {}
    for key, repair in repairs.items():
        looked_up = repair["translation_key"] or repair["issue_id"]
        template = strings.get(f"component.{repair['domain']}.issues.{looked_up}.title")
        titles[key] = (
            render(template, repair["placeholders"])
            if template
            else f"{repair['domain']}: {looked_up}"
        )
    return titles


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what is wrong in the home, room by room, the way X-ray does."""

    domain = DOMAIN
    name = "spook__xray_problems"
    group = ToolGroup.XRAY
    icon = "spook:devices-alert"
    title = "What wants a look in the home"
    description = (
        "Show what is wrong in the home, the way the Problems lens of X-ray "
        "in Spook's panel does: which devices are offline or not reachable, "
        "which batteries are low or running out, and the open repairs, both "
        "Spook's and Home Assistant's own, each in the room it is about. Use "
        "it when someone asks what is wrong in my home, which room has "
        "problems, what needs attention, what is broken or offline, or which "
        "batteries to replace. For the whole home, one floor, or one room. "
        "A device counts when the whole device is not reachable, or its "
        "battery is low at Spook's level (`low_at`), the same as Rooms marks "
        "it; a device with only some entities down does not, and a home "
        "battery of the energy dashboard is never low. `devices` says "
        "each device's `mark`, since when it is not reachable "
        "(`unreachable_since`, `since_exact` false means at least since "
        "then), which entity says its battery is low and how, and "
        "`on_battery`. Ignored repairs are skipped. A repair's `placed_by` "
        "says why it sits where it sits: `owner` what it is about, `named` "
        "what it names, or null when it sits nowhere in the house, like a "
        "dashboard; for the whole home those are in `not_in_house` by "
        "integration, a floor or room leaves them out. `gone` "
        "names what a repair points at that no longer exists: deleted, "
        "removed or missing. `gone_kinds` says what each of those was, as "
        "the repair that found it says: an `entity`, `device`, `area`, "
        "`floor` or `label`, or null when it is no such thing, like an "
        "action, or nobody said: then say nothing about what it was, never "
        "guess it from the ID. A repair "
        "about a floor says it in `floors`, not in `rooms`. X-ray only "
        "shows: it fixes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            **PLACE_FILTER,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of devices and repairs to name "
                    f"(default: {_DEFAULT_LIMIT}, max: {_MAX_LIMIT})."
                ),
                default=_DEFAULT_LIMIT,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_LIMIT)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read what wants a look, and say it the short way."""
        scope = _scope(hass, args)
        if isinstance(scope, str):
            return error(scope)
        floor_id, area_id = scope

        limit: int = args["limit"]
        model = await async_get_xray(hass).async_index()
        try:
            found = await async_problems(
                hass,
                model,
                floor_id=floor_id,
                area_id=area_id,
                whole=floor_id is None and area_id is None,
            )
        except NotFoundError:
            return error("That floor or room is not there any more.")

        titles = await _async_titles(hass, llm_context, found["repairs"])

        # Not reachable first, then the emptiest battery.
        devices = sorted(
            found["devices"].items(),
            key=lambda item: (
                item[1]["mark"] != MARK_UNREACHABLE,
                (item[1]["low"] or {}).get("level") or 0,
                item[1]["name"].casefold(),
            ),
        )
        data: JsonObjectType = {
            "low_at": found["low_at"],
            "counts": found["counts"],
            "rooms": [
                {
                    "area": place["area"],
                    "name": _area_name(model, place["area"]),
                    "devices": len(place["devices"]),
                    "fine": place["fine"],
                    "repairs": len(place["repairs"]),
                }
                for place in found["places"]
                if place["devices"] or place["repairs"]
            ],
            "devices": [
                {
                    "id": device_id,
                    "name": device["name"],
                    "area": _area_name(model, device["area"]),
                    "mark": device["mark"],
                    "unreachable_since": (device["unreachable"] or {}).get("at"),
                    "since_exact": (device["unreachable"] or {}).get("exact"),
                    "battery": device["low"],
                    "on_battery": device["on_battery"],
                    "repairs": device["repairs"],
                }
                for device_id, device in devices[:limit]
            ],
            "repairs": [
                {
                    "key": key,
                    "domain": repair["domain"],
                    "issue_id": repair["issue_id"],
                    "title": titles[key],
                    "severity": repair["severity"],
                    "placed_by": repair["placed_by"],
                    "rooms": [_area_name(model, area) for area in repair["areas"]],
                    # A repair about a floor sits on it, in none of its rooms.
                    "floors": [model.floors[floor].name for floor in repair["floors"]],
                    "names": repair["names"],
                    "gone": repair["gone"],
                    "gone_kinds": repair["gone_kinds"],
                }
                for key, repair in list(found["repairs"].items())[:limit]
            ],
            "not_in_house": found["not_in_house"],
            "hint": _HINT,
            "what_else": WHAT_ELSE,
        }
        return ToolResult(data=data)
