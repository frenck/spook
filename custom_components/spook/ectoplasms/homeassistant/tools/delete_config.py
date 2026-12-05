"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....config_writing import (
    Kind,
    as_it_was,
    async_read,
    async_stored_key,
    async_used_by,
    async_write,
    domain_of,
    kind_of,
    mutation_lock,
    new_key,
    remove,
    stored,
    writing,
)
from ....llm_tools import DEFAULT_LIMIT, AbstractSpookTool, error
from ....usage_finding import dashboards_not_read

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


async def _async_lookup(
    hass: HomeAssistant, entity_id: str
) -> tuple[Kind, str] | ToolResult:
    """Return the kind and the ID it is stored under, or why it cannot go.

    Only what the editor's file holds. Anything else is written by hand.
    """
    if (domain := domain_of(entity_id)) is None:
        return error(
            f"{entity_id} is not an automation, script or scene. Nothing was deleted."
        )

    kind = kind_of(domain)
    if kind.domain not in hass.config.components:
        return error(
            f"Home Assistant has no {domain} set up here. Nothing was deleted."
        )

    if isinstance(current := await async_read(hass, kind), ToolResult):
        return current
    if isinstance(
        key := await async_stored_key(hass, kind, entity_id, current), ToolResult
    ):
        return key
    return kind, key


async def _async_delete(
    hass: HomeAssistant, kind: Kind, key: str, entity_id: str
) -> dict[str, Any] | ToolResult:
    """Take it out of the file, and return what it was, or why it could not.

    Read once more right before the write: finding the usages waited, and
    the editor can have saved meanwhile. Under the editor's own lock, so its
    save cannot land in between.
    """
    async with mutation_lock(hass, kind):
        if isinstance(current := await async_read(hass, kind), ToolResult):
            return current
        if (deleted := stored(hass, kind, current, key)) is None:
            return error(f"{entity_id} was deleted just now. Nothing was deleted.")

        remove(hass, kind, current, key)
        try:
            await async_write(hass, kind, current)
        except (HomeAssistantError, OSError) as err:
            return error(f"Could not write {kind.file}: {err}. Nothing was deleted.")
    return deleted


def _undo(kind: Kind, deleted: Any) -> dict[str, Any]:
    """Return what it was, and how a following turn makes it again."""
    before = as_it_was(deleted)
    if "before" not in before:
        return before

    before["undo"] = (
        "To undo, save before with spook__save_config, without entity_id. "
        "It comes back as a new one, under a new ID."
    )

    # Made again, it gets its ID the way a new one does. A script takes it
    # from its alias, and one stored without an alias cannot be made again.
    if isinstance(deleted, dict) and new_key(kind, deleted) is None:
        before["undo"] += (
            " It has no alias, and a new script needs one: add an alias to "
            "before when saving it back."
        )
    return before


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete one automation, script or scene, after showing what uses it."""

    domain = DOMAIN
    name = "spook__delete_config"
    title = "Delete an automation, script or scene"
    description = (
        "Delete one automation, script or scene made in the UI, the way the "
        "editor deletes it. Two steps: called without confirm, it deletes "
        "nothing, and returns every automation, script, scene, dashboard "
        "and helper that uses it. Show that to the person. Only after they "
        "agree, call again with confirm set to true, which looks again and "
        "deletes, and returns what it was under before, to save again for "
        "an undo. Anything that used it then points at something that is "
        "not there. One written by hand in YAML is refused, with where it is."
    )
    prompt_hint = (
        "Before deleting an automation, script or scene, call "
        "spook__delete_config without confirm and show the person what uses it."
    )
    # A deleted automation does not come back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The one to delete, like 'automation.wake_up'.",
            ): str,
            probatio.Optional(
                "confirm",
                description=(
                    "True to delete, once the person has seen what uses it "
                    "(default: false, which only shows that)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Show what uses it, or delete it when that is confirmed."""
        entity_id: str = args["entity_id"].strip().lower()

        # Looked up again on the confirming call, right before the delete:
        # what the person agreed to may have changed in between.
        async with writing(hass):
            if isinstance(found := await _async_lookup(hass, entity_id), ToolResult):
                return found
            kind, key = found

            unreadable: set[str] = set()
            used_by = await async_used_by(
                hass, entity_id, unreadable_dashboards=unreadable
            )
            described: dict[str, Any] = {
                "kind": kind.domain,
                "entity_id": entity_id,
                "id": key,
                "file": kind.file,
                "used_by_total": len(used_by),
                "used_by": used_by[:DEFAULT_LIMIT],
            }

            # A dashboard that would not load was not read: said, so the
            # person does not take the list for all of it.
            if not_read := dashboards_not_read(unreadable):
                described["not_looked_at"] = list(not_read)

            if not args["confirm"]:
                return ToolResult(
                    data={
                        "action": "nothing_deleted",
                        **described,
                        "next": (
                            "Show the person what uses it. Only when they "
                            "agree, call again with confirm set to true."
                        ),
                    }
                )

            deleted = await _async_delete(hass, kind, key, entity_id)
            if isinstance(deleted, ToolResult):
                return deleted

            # What the editor's view does after a delete: the registry entry
            # goes, and the entity with it. No reload needed.
            registry = er.async_get(hass)
            if registry.async_get(entity_id) is not None:
                registry.async_remove(entity_id)

        return ToolResult(
            data={
                "action": "deleted",
                **described,
                **_undo(kind, deleted),
                "note": (
                    f"The {kind.domain} {entity_id} was deleted from "
                    f"{kind.file}. Nothing else changed"
                    + (
                        ", so what used it now points at something that is not there."
                        if used_by
                        else "."
                    )
                ),
            }
        )
