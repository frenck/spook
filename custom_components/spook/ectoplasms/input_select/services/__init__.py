"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.input_select import InputSelect
from homeassistant.const import CONF_OPTIONS
from homeassistant.helpers import config_validation as cv

if TYPE_CHECKING:
    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity

# The options to add or remove, read the way `input_select.set_options` reads
# them. Compared as they are, the way `input_select.select_option` compares
# an option: "guest room" is not "Guest room".
OPTIONS_SCHEMA = {
    vol.Required(CONF_OPTIONS): vol.All(cv.ensure_list, [cv.string], vol.Length(min=1)),
}


class OntoAnOption:  # pylint: disable=too-few-public-methods
    """Keep an input select at an option it has, when its options change.

    Home Assistant brings new options to a stored select and leaves it at the
    option it was at, even one it no longer has: its state turns unknown, and
    an automation can trigger on that. `input_select.set_options` moves it to
    the first option instead, and so does this. Put back, it goes back to
    the option it was at. Not with an action: an action called from inside
    an entity action can wait on itself.
    """

    def _held(self, entity: Entity) -> str | None:
        """Return the option the select is at, to put back with its options."""
        return getattr(entity, "current_option", None)

    async def _async_store(
        self,
        collection: DictStorageCollection,
        entity: Entity,
        item_id: str,
        helper: dict[str, Any],
        *,
        held: str | None = None,
    ) -> None:
        """Store the select, at an option it has, as one state change."""
        options = helper[CONF_OPTIONS]
        if not isinstance(entity, InputSelect):
            await collection.async_update_item(item_id, helper)
            return

        # Where it was, when put back; otherwise where it is, or else the
        # first option.
        at = next(
            option
            for option in (held, entity.current_option, options[0])
            if option in options
        )
        if at == entity.current_option:
            await collection.async_update_item(item_id, helper)
            return

        # The options and the option it is at go on the entity before Home
        # Assistant writes its state, which it does more than once while
        # storing: the first write brings both, as one state change.
        stored = collection.data[item_id]
        was = (entity.options, entity.current_option)
        # pylint: disable-next=protected-access
        entity._attr_options, entity._attr_current_option = options, at  # noqa: SLF001
        try:
            await collection.async_update_item(item_id, helper)
        except BaseException:
            # Not stored: the select is what it was, as its state still says.
            if collection.data.get(item_id) is stored:
                # pylint: disable-next=protected-access
                entity._attr_options, entity._attr_current_option = was  # noqa: SLF001
            raise
