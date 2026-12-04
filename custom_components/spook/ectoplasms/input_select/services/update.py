"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.input_select import DOMAIN, STORAGE_FIELDS
from homeassistant.components.input_select.const import CONF_INITIAL
from homeassistant.const import CONF_OPTIONS

from ....helper_collections import AbstractSpookUpdateHelperService
from . import async_store_onto_an_option

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookUpdateHelperService):
    """Input select service to change a dropdown made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS

    def _changed(
        self, entity_id: str, stored: Mapping[str, Any], data: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Return the dropdown as changed, without a starting option it lost.

        New options without the one it starts at: as with removing options,
        it is no longer where it starts. One given in the same call is kept,
        for Home Assistant to judge.
        """
        changed = super()._changed(entity_id, stored, data)

        if (
            CONF_INITIAL not in data
            and CONF_INITIAL in changed
            and changed[CONF_INITIAL] not in changed[CONF_OPTIONS]
        ):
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
