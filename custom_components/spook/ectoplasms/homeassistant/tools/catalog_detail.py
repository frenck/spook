"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....const import LOGGER
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....search.catalog_detail import async_example, async_selector_labels, detail
from ....search.catalog_search import KINDS
from ....search.catalog_search_words import ACTION, HELPER
from .search_catalog import async_catalog_search

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....search.catalog_search import CatalogIndex, CatalogItem

# Enough to see the right one among them, not a second search.
_CLOSEST = 5

# A classic one that is not written from its keys. What a device offers is
# up to its integration, and only Home Assistant knows the config: a guessed
# one fails when it loads.
_CLASSIC_NEXT = {
    "device": (
        "Never guess a device trigger, condition or action: "
        "spook__device_automations with the device gives each one it offers, "
        "ready to paste."
    ),
}


def _next(item: CatalogItem) -> str:
    """Return how the item is used, in a sentence."""
    if item.kind == HELPER:
        return f"Make it with spook__create_helper, helper '{item.id}'."
    if item.building_block:
        return f"A step of a script, written as its ID: '{item.id}: ...'."
    if item.kind == ACTION:
        return (
            "Call it with homeassistant__call_action, or write it as a step "
            "of an automation or script."
        )
    if item.described and item.target is not None:
        return (
            f"Write it as '{item.kind}: {item.id}', its options under "
            "'options:' and what it is about under 'target:'."
        )
    if item.described:
        # Without a target, the validator refuses a 'target:' key.
        return f"Write it as '{item.kind}: {item.id}', its options under 'options:'."
    return _CLASSIC_NEXT.get(
        item.id, f"Write it as '{item.kind}: {item.id}', its options next to it."
    )


async def _async_unknown(
    hass: HomeAssistant, index: CatalogIndex, item_id: str, kind: str | None
) -> ToolResult:
    """Return that there is no such item, and what comes closest.

    Found the way the search finds things, off the event loop.
    """
    hits = await hass.async_add_executor_job(
        partial(index.search, [item_id], kind=kind)
    )
    closest = [{"kind": hit.thing.kind, "id": hit.thing.id} for hit in hits[:_CLOSEST]]
    what = kind or "action, trigger, condition or helper"
    message = (
        f"There is no {what} {item_id!r} in this house. Find its ID with "
        "spook__search_catalog."
    )
    if closest:
        message += " Closest: " + ", ".join(
            f"{row['kind']} {row['id']}" for row in closest
        )
    return ToolResult(data={"error": message, "closest": closest}, error=True)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell all there is to know to write one action, trigger or condition."""

    domain = DOMAIN
    name = "spook__catalog_detail"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:book-open-page-variant-outline"
    title = "Details of an action, trigger or condition"
    description = (
        "All Home Assistant says about one action, trigger, condition, "
        "building block or helper, by its ID as spook__search_catalog gives "
        "it. Use it when someone asks how to use an action (service), "
        "trigger or condition, what fields or options it takes, or for an "
        "example in YAML. It gives its name and description in the house's "
        "language, what its "
        "target takes, and each field or option in order with its "
        "description, whether it is required, its default, its example, and "
        "its selector: the type of value with its range, unit, step or "
        "choices. A filter on a field says which entities it applies to. An "
        "action says whether it answers: none, optional or only. Where every "
        "required field has a documented example or default, and Home "
        "Assistant accepts the result, an example in YAML comes along. It "
        "leaves the target out. A classic trigger or condition, like state, and "
        "a building block, like delay, only come with their keys."
    )
    prompt_hint = (
        "Use spook__catalog_detail before writing an action, trigger or "
        "condition, for what each of its fields takes."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "id",
                description=(
                    "The ID as spook__search_catalog gives it, like "
                    "'light.turn_on', 'sun.sunset' or 'state'."
                ),
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "kind",
                description=(
                    "Which kind it is, when an ID is more than one: 'state' "
                    "is a trigger and a condition."
                ),
            ): probatio.In(KINDS),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the item in the catalog the search keeps, and tell all of it."""
        item_id: str = args["id"].strip()
        kind: str | None = args.get("kind")

        try:
            index = await async_catalog_search(hass).async_index()
        # Reading every description can fail in an integration's files, and
        # the model is better off told than left waiting.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            LOGGER.warning("Spook could not read what Home Assistant can do: %s", err)
            return error(
                "Home Assistant could not describe what it can do right now. "
                "Try homeassistant__search_actions instead."
            )

        found = [
            item
            for item in index.items
            if item.id == item_id and kind in (None, item.kind)
        ]
        if not found:
            return await _async_unknown(hass, index, item_id, kind)

        if len(found) > 1:
            kinds = " and a ".join(item.kind for item in found)
            return error(f"'{item_id}' is a {kinds}. Send the kind along to say which.")

        item = found[0]
        labels = (
            await async_selector_labels(hass, item.domain)
            if item.kind != HELPER
            else {}
        )
        example = await async_example(hass, item)
        return ToolResult(data={**detail(item, labels, example), "next": _next(item)})
