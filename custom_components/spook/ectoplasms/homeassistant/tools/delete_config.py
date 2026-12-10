"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.tools import fingerprint
from ....llm_tools.base import MAX_LIMIT, AbstractSpookTool, ToolGroup, error
from ....usage.finding import dashboards_not_read
from ....writing.config_writing import (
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

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_WHAT_WAS_SHOWN: Final = (
    "It, or what uses it, is not what the list with this confirm token "
    "showed: something changed since, or the token is of another list. "
    "Nothing was deleted. List again without confirm, show the person that "
    "list, and confirm with its token."
)


async def _async_lookup(
    hass: HomeAssistant, entity_id: str
) -> tuple[Kind, str, str] | ToolResult:
    """Return the kind, the ID it is stored under and a hash of it, or why not.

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
    return kind, key, fingerprint(stored(hass, kind, current, key))


async def _async_delete(
    hass: HomeAssistant, kind: Kind, key: str, seen: str
) -> dict[str, Any] | ToolResult:
    """Take it out of the file, and return what it was, or why it could not.

    Read once more right before the write: finding the usages waited, and
    the editor can have saved meanwhile. Under the editor's own lock, so its
    save cannot land in between. `seen` is the hash of what the list was
    made from: anything else is not what the person agreed to.
    """
    async with mutation_lock(hass, kind):
        if isinstance(current := await async_read(hass, kind), ToolResult):
            return current
        deleted = stored(hass, kind, current, key)
        if deleted is None or fingerprint(deleted) != seen:
            return error(_NOT_WHAT_WAS_SHOWN)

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


def _not_looked_at(unreadable: set[str]) -> dict[str, Any]:
    """Return the dashboards that would not load, if there are any."""
    if not_read := dashboards_not_read(unreadable):
        return {"not_looked_at": list(not_read)}
    return {}


def _held_back(
    described: dict[str, Any], seen: str, confirm: str | None
) -> ToolResult | None:
    """Return the list to show, or why the confirm is refused, None to delete.

    The token is of everything the list shows, and of what is stored now.
    """
    token = fingerprint([described, seen])

    # A confirm only deletes what the person saw, so a list too long to
    # show gets no token.
    if (total := described["used_by_total"]) > MAX_LIMIT:
        return ToolResult(
            data={
                "action": "nothing_deleted",
                **described,
                "next": (
                    f"{total} places use it, more than the {MAX_LIMIT} one "
                    "answer can show. A confirm only deletes what the "
                    "person saw. Delete it in the editor instead."
                ),
            }
        )

    if confirm is None:
        return ToolResult(
            data={
                "action": "nothing_deleted",
                **described,
                "confirm": token,
                "next": (
                    "Show the person what uses it. Only when they agree, "
                    "call again with confirm set to this confirm token."
                ),
            }
        )
    if confirm != token:
        return error(_NOT_WHAT_WAS_SHOWN)
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete one automation, script or scene, after showing what uses it."""

    domain = DOMAIN
    name = "spook__delete_config"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:robot-outline"
    title = "Delete an automation, script or scene"
    description = (
        "Delete one automation, script or scene made in the UI, the way the "
        "editor deletes it. Use it when someone wants to delete or remove "
        "one, or clean up the ones they no longer use. For a helper, use "
        "spook__delete_helper instead. "
        "Two steps: without confirm it deletes nothing, "
        "and returns every automation, script, scene, dashboard and helper "
        "that uses it, naming any dashboard it could not read, with a "
        "confirm token. Show that to the person. Only after they agree, call "
        "again with confirm set to that token. It refuses when anything in "
        "the list changed since. Once deleted, it returns what it was under "
        "before, to save again for an undo. Anything that used it then "
        "points at something that is not there. One written by hand in YAML "
        "is refused, with where it is."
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
                    "The confirm token of the list the person saw and agreed "
                    "to, to delete it. Left out, it only lists."
                ),
            ): str,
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
            kind, key, seen = found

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
                "used_by": used_by[:MAX_LIMIT],
                # A dashboard that would not load was not read: said, so the
                # person does not take the list for all of it.
                **_not_looked_at(unreadable),
            }

            if (held := _held_back(described, seen, args.get("confirm"))) is not None:
                return held

            deleted = await _async_delete(hass, kind, key, seen)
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
