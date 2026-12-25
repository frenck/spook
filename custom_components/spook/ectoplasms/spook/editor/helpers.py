"""Creating a helper for the editor, under exactly the ID that was typed."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import CONF_ID, MAX_LENGTH_STATE_ENTITY_ID
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.helpers import entity_registry as er

from ....ui_helpers.managing import (
    EntityIdTakenError,
    async_create_stored_helper,
    async_get_storage_collection,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

# The helpers that are only a name and a few settings. The other ones have a
# dialog of their own, and get their entity ID from what is chosen there.
KINDS: Final = frozenset(
    {
        "counter",
        "input_boolean",
        "input_button",
        "input_datetime",
        "input_number",
        "input_select",
        "input_text",
        "schedule",
        "timer",
    }
)


def can_be_created(entity_id: str) -> bool:
    """Return whether Home Assistant can have a helper by exactly this ID."""
    return (
        len(entity_id) <= MAX_LENGTH_STATE_ENTITY_ID
        and valid_entity_id(entity_id)
        and split_entity_id(entity_id)[0] in KINDS
    )


async def async_create_helper(
    hass: HomeAssistant,
    entity_id: str,
    helper: dict[str, Any],
    check: Callable[[], None],
) -> None:
    """Create a helper that works right away, or raise with nothing made.

    Home Assistant remembers a helper that was removed, and gives a new one
    with the same name everything the old one had. One that was disabled
    would come back disabled, under the name somebody gave it back then.

    Another one may be made first. `check` says whether the editor may still
    make this one when its turn comes, and raises when not.
    """

    async def prepare(data: dict[str, Any]) -> dict[str, Any]:
        """Check right before it is made, and make it as it was asked for."""
        check()
        return data

    domain, _ = split_entity_id(entity_id)
    item, made = await async_create_stored_helper(
        hass, domain, helper, entity_id, prepare
    )
    collection = async_get_storage_collection(hass, domain)

    # Without an entity by this ID, the helper is not what was asked for.
    registry = er.async_get(hass)
    if made != entity_id or (entry := registry.async_get(entity_id)) is None:
        await collection.async_delete_item(item[CONF_ID])
        raise EntityIdTakenError(entity_id)

    if not (entry.name or entry.hidden_by or entry.disabled_by):
        return
    registry.async_update_entity(entity_id, name=None, hidden_by=None, disabled_by=None)

    # Enabling it only counts for the next time it is set up, and that is what
    # making it again does.
    if entry.disabled_by:
        await collection.async_delete_item(item[CONF_ID])
        await async_create_stored_helper(hass, domain, helper, entity_id, prepare)
