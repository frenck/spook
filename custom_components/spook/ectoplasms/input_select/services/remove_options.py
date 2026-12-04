"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.input_select import DOMAIN
from homeassistant.components.input_select.const import CONF_INITIAL
from homeassistant.const import CONF_OPTIONS
from homeassistant.exceptions import ServiceValidationError

from ....const import DOMAIN as SPOOK_DOMAIN
from ....helper_collections import AbstractSpookChangeHelperService, with_changes
from . import OPTIONS_SCHEMA, async_store_onto_an_option

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookChangeHelperService):
    """Input select service to remove options from a dropdown made in the UI.

    An option the dropdown does not have is nothing to remove, so the same
    call twice changes nothing the second time. A dropdown needs one option
    at least: removing every one of them is refused.
    """

    domain = DOMAIN
    service = "remove_options"
    schema = OPTIONS_SCHEMA

    def _changed(
        self, entity_id: str, stored: Mapping[str, Any], data: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Return the dropdown without the options to remove."""
        removed = set(data[CONF_OPTIONS])
        options = [option for option in stored[CONF_OPTIONS] if option not in removed]
        if not options:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="input_select_needs_an_option",
                translation_placeholders={
                    "entity_id": entity_id,
                },
            )

        changed = with_changes(stored, {CONF_OPTIONS: options})

        # The option it starts at, gone with the rest: Home Assistant refuses
        # a dropdown starting at an option it does not have. Without one, a
        # restart picks up where it was, or at the first option.
        if changed.get(CONF_INITIAL) in removed:
            del changed[CONF_INITIAL]

        return changed

    async def _async_store(
        self,
        collection: DictStorageCollection,
        entity: Entity,
        item_id: str,
        helper: dict[str, Any],
    ) -> None:
        """Store it, at its first option when the one it is at goes."""
        await async_store_onto_an_option(collection, entity, item_id, helper)
