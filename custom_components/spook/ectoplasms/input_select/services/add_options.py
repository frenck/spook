"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.input_select import DOMAIN
from homeassistant.const import CONF_OPTIONS

from ....helper_collections import AbstractSpookChangeHelperService, with_changes
from . import OPTIONS_SCHEMA, async_store_onto_an_option

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookChangeHelperService):
    """Input select service to add options to a dropdown made in the UI.

    `input_select.set_options` changes the options until the next restart.
    These stay. An option the dropdown has already stays where it is, so
    the same call twice changes nothing the second time.
    """

    domain = DOMAIN
    service = "add_options"
    schema = OPTIONS_SCHEMA

    def _changed(
        self,
        entity_id: str,  # noqa: ARG002
        stored: Mapping[str, Any],
        data: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Return the dropdown with the new options at the end, in order given."""
        options = stored[CONF_OPTIONS]
        added = [
            option
            for option in dict.fromkeys(data[CONF_OPTIONS])
            if option not in options
        ]
        return with_changes(stored, {CONF_OPTIONS: [*options, *added]})

    async def _async_store(
        self,
        collection: DictStorageCollection,
        entity: Entity,
        item_id: str,
        helper: dict[str, Any],
    ) -> None:
        """Store it, at its first option when the one it is at goes."""
        await async_store_onto_an_option(collection, entity, item_id, helper)
