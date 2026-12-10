"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import category_registry as cr, entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....frontend.sidebar_tools import check_icon
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ..categories import (
    SCOPES,
    async_on_helpers_page,
    async_resolve_category,
    async_scope_for_entity,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_MAX_ENTITIES: Final = MAX_LIMIT

_NOT_FOUND: Final = "There is no such entity."
_NOT_IN_REGISTRY: Final = (
    "It has no unique ID, so Home Assistant keeps no category for it. An "
    "automation or scene in YAML gets one by giving it an id."
)
_NO_PAGE: Final = (
    "No page shows a category for it: only automations, scripts, scenes and "
    "helpers have categories. Use a label to group anything else."
)


def _refusal(entity_id: str, reason: str) -> JsonObjectType:
    """Return an entity left alone, and why."""
    return {ATTR_ENTITY_ID: entity_id, "reason": reason}


def _category_of_another_scope(
    hass: HomeAssistant, scope: str, category: str
) -> str | None:
    """Return the scope a category ID belongs to, when it is not this one.

    Without this, the ID of an automation category handed in for a helper
    would make a helper category named after that ID.
    """
    category_registry = cr.async_get(hass)
    for other in SCOPES:
        if other != scope and category_registry.async_get_category(
            scope=other, category_id=category
        ):
            return other
    return None


def _find_or_make(
    hass: HomeAssistant,
    scope: str,
    category: str,
    icon: str | None,
    *,
    create: bool,
) -> tuple[cr.CategoryEntry, bool]:
    """Return the category of this scope by ID or name, made when missing and asked to.

    Raises `ValueError` with why, when there is none and none can be made.
    A name that is not there is often a typo: it is made only when asked.
    """
    try:
        return async_resolve_category(hass, scope, category), False
    except HomeAssistantError:
        pass

    if (other := _category_of_another_scope(hass, scope, category)) is not None:
        msg = (
            f"Category {category} is one of the {other} page, and this entity "
            f"sorts on the {scope} page. Each page has its own categories."
        )
        raise ValueError(msg)

    category_registry = cr.async_get(hass)
    if not create:
        existing = sorted(
            entry.name for entry in category_registry.async_list_categories(scope=scope)
        )
        msg = (
            f"The {scope} page has no category {category!r}. Its categories: "
            f"{', '.join(existing) if existing else 'none yet'}. Pick one of "
            "those, or send create: true to make this one."
        )
        raise ValueError(msg)

    return category_registry.async_create(scope=scope, name=category, icon=icon), True


def _registered(
    hass: HomeAssistant, entity_ids: list[str]
) -> tuple[list[er.RegistryEntry], list[JsonObjectType]]:
    """Return the entities the registry has, and the others with why not."""
    entity_registry = er.async_get(hass)
    entries: list[er.RegistryEntry] = []
    refused: list[JsonObjectType] = []

    for entity_id in entity_ids:
        if (entry := entity_registry.async_get(entity_id)) is not None:
            entries.append(entry)
        elif valid_entity_id(entity_id) and hass.states.get(entity_id) is not None:
            refused.append(_refusal(entity_id, _NOT_IN_REGISTRY))
        else:
            refused.append(_refusal(entity_id, _NOT_FOUND))

    return entries, refused


def _category_row(
    scope: str, category: cr.CategoryEntry, icon: str | None, *, created: bool
) -> JsonObjectType:
    """Return the category entities of one scope went into."""
    row: JsonObjectType = {
        "scope": scope,
        "category_id": category.category_id,
        "name": category.name,
        "icon": category.icon,
        "created": created,
    }
    if not created and icon is not None and icon != category.icon:
        row["icon_left_alone"] = True
    return row


def _wanted(args: dict[str, Any]) -> tuple[str | None, str | None]:
    """Return the category and the icon asked for.

    Raises `ValueError` with why, for something that cannot be done at all.
    """
    category: str | None = args.get("category")
    if category is not None and not (category := category.strip()):
        msg = (
            "The category is empty. Give a name or ID, or leave it out to "
            "take the entities out of their category. Nothing was changed."
        )
        raise ValueError(msg)

    if "icon" not in args:
        return category, None
    if category is None:
        msg = (
            "An icon is for a category this makes, and there is no category "
            "to make. Nothing was changed."
        )
        raise ValueError(msg)
    try:
        return category, check_icon(args["icon"])
    except ValueError as err:
        msg = f"{err}. Nothing was changed."
        raise ValueError(msg) from err


def _by_scope(
    entries: list[er.RegistryEntry],
    on_helpers_page: set[str],
    category: str | None,
    refused: list[JsonObjectType],
) -> dict[str, list[er.RegistryEntry]]:
    """Return the entities by the scope their category lives in.

    Taking an entity out is fine wherever its category was put. One the
    helpers page does not list gets no new one, and is added to refused.
    """
    by_scope: dict[str, list[er.RegistryEntry]] = {}
    for entry in entries:
        scope = async_scope_for_entity(entry.entity_id)
        if (
            category is not None
            and scope == "helpers"
            and entry.entity_id not in on_helpers_page
        ):
            refused.append(_refusal(entry.entity_id, _NO_PAGE))
            continue
        by_scope.setdefault(scope, []).append(entry)
    return by_scope


def _targets(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    by_scope: dict[str, list[er.RegistryEntry]],
    category: str | None,
    icon: str | None,
    refused: list[JsonObjectType],
    *,
    create: bool,
) -> tuple[dict[str, cr.CategoryEntry | None], list[JsonObjectType]]:
    """Return the category of each scope, found or made, and what it is.

    None for a scope means out of its category. The entities of a scope
    that has no category to give are added to refused, with why.
    """
    targets: dict[str, cr.CategoryEntry | None] = {}
    categories: list[JsonObjectType] = []

    for scope, entries in by_scope.items():
        if category is None:
            targets[scope] = None
            continue

        try:
            target, created = _find_or_make(hass, scope, category, icon, create=create)
        except ValueError as err:
            refused.extend(_refusal(entry.entity_id, str(err)) for entry in entries)
            continue

        targets[scope] = target
        categories.append(_category_row(scope, target, icon, created=created))

    return targets, categories


def _sort(
    hass: HomeAssistant,
    by_scope: dict[str, list[er.RegistryEntry]],
    targets: dict[str, cr.CategoryEntry | None],
) -> tuple[list[JsonObjectType], list[JsonObjectType]]:
    """Put each entity in the category of its scope, or take it out.

    Returns what changed, with what it was in before, and what already was.
    """
    entity_registry = er.async_get(hass)
    category_registry = cr.async_get(hass)
    changed: list[JsonObjectType] = []
    already: list[JsonObjectType] = []

    for scope, target in targets.items():
        target_id = target.category_id if target is not None else None
        for entry in by_scope[scope]:
            row: JsonObjectType = {
                ATTR_ENTITY_ID: entry.entity_id,
                "scope": scope,
                "category": target.name if target is not None else None,
            }
            was_id = entry.categories.get(scope)
            if was_id == target_id:
                already.append(row)
                continue

            categories = {
                key: value for key, value in entry.categories.items() if key != scope
            }
            if target_id is not None:
                categories[scope] = target_id
            entity_registry.async_update_entity(entry.entity_id, categories=categories)

            was = (
                category_registry.async_get_category(scope=scope, category_id=was_id)
                if was_id is not None
                else None
            )
            row["was"] = was.name if was is not None else None
            changed.append(row)

    return changed, already


async def _async_on_helpers_page(
    hass: HomeAssistant, entity_ids: list[str]
) -> set[str]:
    """Return the entities of these that the helpers page lists."""
    entity_registry = er.async_get(hass)
    return await async_on_helpers_page(
        hass,
        filter(
            None, (entity_registry.async_get(entity_id) for entity_id in entity_ids)
        ),
    )


def _apply(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    by_scope: dict[str, list[er.RegistryEntry]],
    category: str | None,
    icon: str | None,
    refused: list[JsonObjectType],
    *,
    create: bool,
) -> JsonObjectType:
    """Find or make the categories, sort the entities, and say what changed."""
    targets, categories = _targets(
        hass, by_scope, category, icon, refused, create=create
    )
    changed, already = _sort(hass, by_scope, targets)

    data: JsonObjectType = {"changed": changed, "already_that_way": already}
    if categories:
        data["categories"] = categories
    if refused:
        data["refused"] = refused
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Put entities in a category, or take them out of theirs."""

    domain = DOMAIN
    name = "spook__set_category"
    group = ToolGroup.ORGANIZING
    icon = "mdi:shape-outline"
    title = "Set category"
    description = (
        "Put automations, scripts, scenes and helpers in a category, many at "
        "once, or take them out of the one they are in. Use it when someone "
        "wants to sort, group, file or organize automations, scripts, scenes "
        "or helpers on their pages. To see the categories, use "
        "spook__list_categories. Each page has its own categories, so each "
        "entity lands in the category of that name on its own page: "
        "automations on the automations page, helpers on the helpers page. A "
        "category is found by ID or name, any case. One its page does not "
        "have is only made with create: true; without it the entities are "
        "refused, with the categories that page has. Leave category out to "
        "take them out of theirs. An entity that cannot have a category is "
        "left alone and listed under refused with why; the rest still "
        "changes. Says per entity what changed, and what it was in before."
    )
    prompt_hint = (
        "Use spook__set_category to sort automations, scripts, scenes and "
        "helpers into categories."
    )
    # Setting it again does the same, and what it was in is reported, so
    # it can be put back.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_ids",
                description=(
                    "The automations, scripts, scenes and helpers to sort, by "
                    f"entity ID (at most {_MAX_ENTITIES})."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_ENTITIES)),
            probatio.Optional(
                "category",
                description=(
                    "The category, by its name or ID. Null or left out takes "
                    "them out of their category."
                ),
            ): probatio.Any(None, str),
            probatio.Optional(
                "create",
                description=(
                    "Make the category where its page has none of that name. "
                    "Only when the user asked for a new category (default: "
                    "false)."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "icon",
                description=(
                    "The icon of a category this makes, like 'mdi:lightbulb' "
                    "or 'spook:pendant-lights'. Find one with "
                    "spook__search_icons. A category that exists keeps its own."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check each entity, find or make the categories, then sort them."""
        try:
            category, icon = _wanted(args)
        except ValueError as err:
            return error(str(err))

        entity_ids = list(dict.fromkeys(args["entity_ids"]))
        on_helpers_page = await _async_on_helpers_page(hass, entity_ids)

        # Nothing awaited from here on: what is reported as before is what
        # was there right before it changed.
        entries, refused = _registered(hass, entity_ids)
        by_scope = _by_scope(entries, on_helpers_page, category, refused)
        return ToolResult(
            data=_apply(hass, by_scope, category, icon, refused, create=args["create"])
        )
