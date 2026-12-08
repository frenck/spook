"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.tag import DOMAIN
from homeassistant.const import CONF_NAME
from homeassistant.helpers import entity_registry as er

from ....base.errors import entity_not_found
from ....ui_helpers.managing import AbstractSpookUpdateHelperService
from ..fields import DESCRIPTION, TAG_FIELDS

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity


class SpookService(AbstractSpookUpdateHelperService):
    """Tag service to change the name or description of tags, and keep it.

    A tag keeps its name on its entity, not where it is stored: Home
    Assistant moves it there when the tag is stored. So the name is
    compared, and put back, on the entity.
    """

    domain = DOMAIN
    fields = TAG_FIELDS

    def _shown_name(self, entity_id: str) -> str | None:
        """Return the name the entity of a tag shows."""
        if (entry := er.async_get(self.hass).async_get(entity_id)) is None:
            return None
        return entry.name or entry.original_name

    def _changed(
        self,
        entity_id: str,
        stored: Mapping[str, Any],
        data: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Return the fields to store, and only those.

        Home Assistant puts them on top of the stored tag itself. A tag
        made since the last start still has the name it was made with
        there, and Home Assistant gives that to the entity again on every
        change: so a change without a name sends the one it shows now.
        """
        changed = dict(data)

        # Home Assistant has no way to take a description away, so `null`
        # leaves it empty.
        if DESCRIPTION in changed and changed[DESCRIPTION] is None:
            changed[DESCRIPTION] = ""

        if (
            CONF_NAME not in changed
            and CONF_NAME in stored
            and (shown := self._shown_name(entity_id))
        ):
            changed[CONF_NAME] = shown

        return changed

    def _item_id(self, entity: Entity, collection: DictStorageCollection) -> str:
        """Return the ID the tag is stored by.

        Tags are made in the UI only, or by scanning one, so there is no
        tag from YAML to refuse.
        """
        if (item_id := entity.unique_id) is None or item_id not in collection.data:
            raise entity_not_found(entity.entity_id)
        return item_id

    async def _async_planned(
        self,
        collection: DictStorageCollection,
        entity_id: str,
        item_id: str,
        data: Mapping[str, Any],
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Return what to store for one tag, and what it is stored as.

        Not by asking Home Assistant what it would store, like for a helper:
        for a tag, that already renames its entity. Its fields are checked
        already: the action takes them with the checks Home Assistant has.
        """
        stored = collection.data[item_id]
        changed = self._changed(entity_id, stored, data)
        checked = collection.UPDATE_SCHEMA(changed)  # type: ignore[attr-defined]

        # The name it shows: one nobody gave it is its tag ID, and giving it
        # that same name changes nothing anybody sees.
        shown = self._shown_name(entity_id)
        if all(
            shown == value if key == CONF_NAME else stored.get(key) == value
            for key, value in checked.items()
        ):
            return None
        return changed, {**stored, **checked}

    def _held(self, entity: Entity) -> Any:
        """Return the name the entity of the tag has, which a change moves.

        In a tuple, as it is in the entity registry: `None` there is a name
        too, the one of a tag nobody named, which shows its tag ID.
        """
        if (entry := er.async_get(self.hass).async_get(entity.entity_id)) is None:
            return None
        return (entry.name,)

    async def _async_put_back(
        self,
        collection: DictStorageCollection,
        entity: Entity,
        item_id: str,
        stored: dict[str, Any],
        held: Any,
    ) -> None:
        """Store a tag again exactly as it was before this call, its name too.

        Home Assistant only puts a change on top of a stored tag, so a
        description the tag did not have cannot be taken away that way. The
        tag as it was goes in place first, and storing nothing on top of it
        has Home Assistant save it and tell the rest. That also hands the
        entity any name stored with the tag, so the name the entity had goes
        back after, also when something told about it fails. Renamed by
        something else since, `held` is None: then it keeps the name it has
        now. Renamed while the others were told, it keeps that name.
        """
        entity_registry = er.async_get(self.hass)
        if held is None:
            held = self._held(entity)

        # What storing it leaves on the entity, before anything is told.
        left = stored.get(CONF_NAME) or self._held(entity)
        if isinstance(left, str):
            left = (left,)

        collection.data[item_id] = dict(stored)
        try:
            await collection.async_update_item(item_id, {})
        finally:
            now = self._held(entity)
            if held is not None and now is not None and now == left:
                entity_registry.async_update_entity(entity.entity_id, name=held[0])
