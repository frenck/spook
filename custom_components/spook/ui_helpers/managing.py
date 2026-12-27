"""Spook - Your homie. Creating, changing and deleting UI helpers from actions."""

from __future__ import annotations

from abc import abstractmethod
import asyncio
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.input_datetime import valid_initial
from homeassistant.const import CONF_ENTITY_ID, CONF_ID, CONF_NAME
from homeassistant.core import SupportsResponse, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.collection import CollectionEntity
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ..base.errors import entity_not_found
from ..const import DOMAIN, LOGGER
from ..services import (
    AbstractSpookAdminService,
    AbstractSpookBatchedEntityComponentService,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Mapping

    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse
    from homeassistant.helpers.collection import DictStorageCollection
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.typing import VolDictType

# What a helper needs that its collection does not check before storing. A
# date and time helper with an initial value that does not parse is stored,
# and then fails to load.
CHECKS_THE_COLLECTION_SKIPS: dict[
    str, tuple[Callable[[dict[str, Any]], dict[str, Any]], ...]
] = {"input_datetime": (valid_initial,)}


@callback
def async_get_storage_collection(
    hass: HomeAssistant, domain: str
) -> DictStorageCollection:
    """Return the collection a helper domain keeps its UI-made helpers in.

    Home Assistant does not keep it anywhere public. The websocket command
    the frontend lists helpers with is bound to it, so that is where it is
    reached from. This is the one place that knows that, so the day core
    moves it, this breaks here, and says so, rather than in every action.
    """
    try:
        handler = hass.data["websocket_api"][f"{domain}/list"][0]
        storage_collection = handler.__self__.storage_collection
    except (KeyError, IndexError, AttributeError) as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="helpers_unreachable",
            translation_placeholders={
                "domain": domain,
            },
        ) from err

    return storage_collection  # type: ignore[no-any-return]


def with_changes(
    stored: Mapping[str, Any], changes: Mapping[str, Any]
) -> dict[str, Any]:
    """Return a stored UI helper with changes on top, without the ID it is stored by.

    Home Assistant replaces the whole stored helper with what it is given,
    the way the settings dialog sends every field. So a change goes on top
    of what is stored: renaming a counter keeps its step, a select its
    options.
    """
    return {key: value for key, value in stored.items() if key != CONF_ID} | dict(
        changes
    )


def null_or(validator: Any) -> Callable[[Any], Any]:
    """Return a validator that takes `null` too, for a field to be taken away.

    Not `vol.Any`: that swaps the validator's own message, like why a number
    is refused, for a vague one.
    """
    schema = vol.Schema(validator)

    def validate(value: Any) -> Any:
        if value is None:
            return None
        return schema(value)

    return validate


def not_blank(value: str) -> str:
    """Validate a name that has something in it, not only spaces."""
    if not value.strip():
        message = "A name cannot be empty"
        raise vol.Invalid(message)
    return value


def trimmed(value: str) -> str:
    """Return a name without spaces around it, the way a dialog saves it.

    One of only spaces is refused, as `not_blank` refuses it.
    """
    return not_blank(value).strip()


def checked(domain: str, helper: dict[str, Any]) -> dict[str, Any]:
    """Run the checks the collection of a helper domain skips.

    Raises what Home Assistant's own checks raise for a helper that is not
    right, so both read the same.
    """
    for validator in CHECKS_THE_COLLECTION_SKIPS.get(domain, ()):
        helper = validator(helper)
    return helper


async def async_update_stored_helper(
    hass: HomeAssistant, domain: str, item_id: str, changes: Mapping[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Change a UI helper as its settings dialog does, and return it before and after.

    The collection checks the result as a whole, like a minimum above the
    maximum, and refuses it with nothing stored. The entity ID stays what
    it is.
    """
    collection = async_get_storage_collection(hass, domain)
    before = dict(collection.data[item_id])
    after = await collection.async_update_item(
        item_id, checked(domain, with_changes(before, changes))
    )
    return before, after


class EntityIdTakenError(HomeAssistantError):
    """The entity ID somebody asked for belongs to something else."""

    def __init__(self, entity_id: str) -> None:
        """Name the entity ID that is taken."""
        super().__init__(
            translation_domain=DOMAIN,
            translation_key="entity_id_taken",
            translation_placeholders={
                "entity_id": entity_id,
            },
        )


async def async_create_stored_helper(
    hass: HomeAssistant,
    domain: str,
    data: dict[str, Any],
    wanted_entity_id: str | None = None,
    prepare: Callable[[dict[str, Any]], Awaitable[dict[str, Any]]] | None = None,
) -> tuple[dict[str, Any], str | None]:
    """Create a UI helper as its dialog does, and return it with its entity ID.

    With an entity ID asked for, it is that one or nothing: a helper that
    cannot have it is not left behind under another. `prepare` gets the helper
    right before it is made, with nothing else made in between.
    """
    collection = async_get_storage_collection(hass, domain)
    entity_registry = er.async_get(hass)

    # Two calls asking for the same entity ID at once would both find it
    # free, and the second would end up with a suffix it did not ask for.
    async with hass.data.setdefault(f"spook_{domain}_create_lock", asyncio.Lock()):
        # The state machine also holds entity IDs reserved for entities
        # still being added, which have no state yet.
        if wanted_entity_id and (
            entity_registry.async_get(wanted_entity_id)
            or not hass.states.async_available(wanted_entity_id)
        ):
            raise EntityIdTakenError(wanted_entity_id)

        if prepare is not None:
            data = await prepare(data)
        try:
            item = await collection.async_create_item(checked(domain, data))
        except (vol.Invalid, ValueError) as err:
            # Some helpers check more than their fields, like a minimum
            # length above the maximum, and a person checks its user.
            # That refusal comes from inside the collection, and would
            # otherwise surface as an unknown error.
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="helper_create_refused",
                translation_placeholders={
                    "domain": domain,
                    "error": str(err),
                },
            ) from err
        entity_id = entity_registry.async_get_entity_id(domain, domain, item[CONF_ID])

        # Home Assistant names the entity after the helper, as the UI does.
        # When an ID was asked for, it moves there instead.
        if wanted_entity_id and entity_id and entity_id != wanted_entity_id:
            try:
                entity_registry.async_update_entity(
                    entity_id, new_entity_id=wanted_entity_id
                )
            except ValueError as err:
                # Taken after all, between the check and now. Leaving the
                # helper behind under a name nobody asked for would be a
                # failed call that still changed something.
                await collection.async_delete_item(item[CONF_ID])
                raise EntityIdTakenError(wanted_entity_id) from err
            entity_id = wanted_entity_id

    return item, entity_id


class AbstractSpookCreateHelperService(AbstractSpookAdminService):
    """Create a UI helper, the way the helper dialog does.

    Hands back the entity ID of the new helper, since a script that makes its
    own helper needs to know what it ended up being called.
    """

    service = "create"
    supports_response = SupportsResponse.OPTIONAL
    fields: VolDictType
    # Whether `<domain>_id` picks the entity ID. Not for a domain that has a
    # field by that name of its own, like the ID of a tag.
    picks_entity_id = True

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Build each domain's schema from core's own fields.

        Core's fields, not a copy, so a field core adds shows up here without
        Spook having to catch up. On top comes `<domain>_id`, to pick the
        entity ID rather than have it follow the name.
        """
        super().__init_subclass__(**kwargs)
        cls.schema = dict(cls.fields)
        if cls.picks_entity_id:
            cls.schema = {vol.Optional(f"{cls.domain}_id"): cv.slug, **cls.schema}

    async def _async_checked(self, data: dict[str, Any]) -> dict[str, Any]:
        """Return the new helper, after the checks a domain has beyond its fields.

        Nothing by default. Raise for one Home Assistant would refuse, or
        should, with nothing made yet.
        """
        return data

    def _response(
        self,
        item: dict[str, Any],  # noqa: ARG002  # pylint: disable=unused-argument
        entity_id: str | None,
    ) -> dict[str, Any]:
        """Return what the call hands back about the new helper."""
        return {CONF_ENTITY_ID: entity_id}

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        id_field = f"{self.domain}_id" if self.picks_entity_id else None
        item, entity_id = await async_create_stored_helper(
            self.hass,
            self.domain,
            {key: value for key, value in call.data.items() if key != id_field},
            f"{self.domain}.{call.data[id_field]}"
            if id_field and id_field in call.data
            else None,
            self._async_checked,
        )

        if call.return_response:
            return self._response(item, entity_id)
        return None


class AbstractSpookDeleteHelperService(AbstractSpookAdminService):
    """Delete UI helpers, the way the helper dialog does.

    Helpers set up in YAML are refused: Home Assistant cannot delete those,
    only the YAML can. Everything in the list is checked before anything is
    deleted, since a deleted helper does not come back.
    """

    service = "delete"

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Give each domain a schema that only takes its own entities."""
        super().__init_subclass__(**kwargs)
        cls.schema = {vol.Required(CONF_ENTITY_ID): cv.entities_domain(cls.domain)}

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        component = self.hass.data[DATA_INSTANCES][self.domain]
        collection = async_get_storage_collection(self.hass, self.domain)
        entity_registry = er.async_get(self.hass)

        item_ids = []
        for entity_id in call.data[CONF_ENTITY_ID]:
            # Looked up in the registry rather than among the running
            # entities: a disabled helper is not running, but it is still
            # there, and still something that can be deleted.
            entry = entity_registry.async_get(entity_id)
            if (
                entry is not None
                and entry.platform == self.domain
                and entry.unique_id in collection.data
            ):
                item_ids.append(entry.unique_id)
                continue

            if entry is None and component.get_entity(entity_id) is None:
                raise entity_not_found(entity_id)

            # It exists, but not in the collection the UI keeps: YAML.
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="yaml_helper_cannot_be_deleted",
                translation_placeholders={
                    "entity_id": entity_id,
                },
            )

        # The same helper twice in the list is still one helper. Deleting it a
        # second time would fail after the first had already gone through.
        for item_id in dict.fromkeys(item_ids):
            await collection.async_delete_item(item_id)


# What a helper holds after a write that has not come back yet.
_NOT_YET = object()


@dataclass(slots=True)
class _Written:
    """A helper a call writes, and what to put back should the call fail."""

    entity: Entity
    item_id: str
    # As it was stored before the call, its ID included.
    stored: dict[str, Any]
    # As the call stores it.
    after: dict[str, Any]
    # What the helper held before the call, and right after its write.
    held: Any
    left: Any = _NOT_YET


class AbstractSpookChangeHelperService(AbstractSpookBatchedEntityComponentService):
    """Change UI helpers as they are stored, the way their settings dialog does.

    The change stays: after a reload or a restart the helper is what this
    made it. Every helper is checked before the first one changes: one from
    YAML, or one Home Assistant would refuse the change for, stops the call
    with nothing changed on any of them. While they are written one after
    the other, something else can change one still to come, so that it is
    refused after all. The ones this call already wrote are then stored
    again as they were before it, and the call fails. Not one changed again
    since by something else: that change is not this call's to undo. One
    deleted in the meantime is skipped. A helper the change leaves as it is, is not
    written at all. The entity ID stays what it is.

    An admin action: it changes how something is set up, not what it is
    doing.
    """

    admin_only = True

    @abstractmethod
    def _changed(
        self, entity_id: str, stored: Mapping[str, Any], data: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Return the whole helper as the call would leave it, without its ID.

        `stored` is the helper as it is stored now, its ID included. Raise
        for a change that cannot be made to this helper.
        """
        raise NotImplementedError

    async def async_handle_service(
        self,
        entities: list[Entity],
        call: ServiceCall,
    ) -> None:
        """Handle the service call, for all its helpers at once."""
        collection = async_get_storage_collection(self.hass, self.domain)

        # By entity ID, so the same call refuses the same helper first, every
        # time: Home Assistant hands them over in no particular order.
        helpers = [
            (entity, self._item_id(entity, collection))
            for entity in sorted(entities, key=lambda entity: entity.entity_id)
        ]
        for entity, item_id in helpers:
            await self._async_planned(collection, entity.entity_id, item_id, call.data)

        written: list[_Written] = []
        try:
            for entity, item_id in helpers:
                # Deleted while the one before was written. Gone is gone:
                # there is nothing left to change.
                if item_id not in collection.data:
                    continue

                # Again on what it has now: while the one before was written,
                # another call may have changed this one.
                planned = await self._async_planned(
                    collection, entity.entity_id, item_id, call.data
                )
                if planned is not None:
                    changed, after = planned
                    # Noted before it is stored: Home Assistant stores it
                    # first and then tells the rest, which can still fail.
                    note = _Written(
                        entity=entity,
                        item_id=item_id,
                        stored=collection.data[item_id],
                        after=after,
                        held=self._held(entity),
                    )
                    written.append(note)
                    await self._async_store(collection, entity, item_id, changed)
                    note.left = self._held(entity)  # pylint: disable=assignment-from-none
        except Exception:
            await self._async_put_all_back(collection, written)
            raise

    async def _async_put_all_back(
        self,
        collection: DictStorageCollection,
        written: list[_Written],
    ) -> None:
        """Put back what this call stored, each helper on its own.

        Only a helper still stored as this call left it: one never stored,
        deleted, or changed by something else since, is not this call's to
        put back. The same for what it holds, like a count moved inside new
        limits: counted on since, it stays. One that fails to go back does
        not stop the others.
        """
        for note in reversed(written):
            entity = note.entity
            if collection.data.get(note.item_id) != note.after:
                LOGGER.debug(
                    "Not putting %s back: it is not stored as this call left it",
                    entity.entity_id,
                )
                continue

            held = note.held
            if note.left is not _NOT_YET and self._held(entity) != note.left:
                held = None

            try:
                await self._async_put_back(
                    collection, entity, note.item_id, note.stored, held
                )
            except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
                # Whatever it is: the others still go back, and the refusal
                # is what the call fails with.
                LOGGER.warning(
                    "Could not put %s back as it was before this call",
                    entity.entity_id,
                    exc_info=True,
                )

    def _held(
        self,
        entity: Entity,  # noqa: ARG002  # pylint: disable=unused-argument
    ) -> Any:
        """Return what a helper holds that new settings can change, or None.

        Like a value Home Assistant moves inside a new range. Nothing by
        default: most helpers hold nothing their settings change.
        """
        return None

    def _hold(
        self,
        entity: Entity,  # pylint: disable=unused-argument
        held: Any,  # pylint: disable=unused-argument
    ) -> None:
        """Give a helper back what it held, before its settings come back."""

    async def _async_store(
        self,
        collection: DictStorageCollection,
        entity: Entity,  # noqa: ARG002  # pylint: disable=unused-argument
        item_id: str,
        helper: dict[str, Any],
    ) -> None:
        """Store a helper as planned.

        The entity follows its new settings by itself, in one state change.
        """
        await collection.async_update_item(item_id, helper)

    async def _async_put_back(
        self,
        collection: DictStorageCollection,
        entity: Entity,
        item_id: str,
        stored: dict[str, Any],
        held: Any,
    ) -> None:
        """Store a helper again as it was before this call, with what it held.

        What it held goes back first, then its old settings are handed to
        it the way Home Assistant does: the one state change that brings is
        the state from before. Storing them after that changes nothing more.
        """
        if held is not None and isinstance(entity, CollectionEntity):
            self._hold(entity, held)
            await entity.async_update_config(stored)

        await collection.async_update_item(item_id, with_changes(stored, {}))

    def _item_id(self, entity: Entity, collection: DictStorageCollection) -> str:
        """Return the ID a helper is stored by, or raise for one from YAML.

        Only a helper made in the UI is stored where this can change it. The
        same error the actions on helpers with an options flow give.
        """
        if (
            not getattr(entity, "editable", False)
            or (item_id := entity.unique_id) is None
            or item_id not in collection.data
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="helper_options_from_yaml",
                translation_placeholders={
                    "entity_id": entity.entity_id,
                },
            )

        return item_id

    async def _async_planned(
        self,
        collection: DictStorageCollection,
        entity_id: str,
        item_id: str,
        data: Mapping[str, Any],
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Return what to store for one helper, and what it is stored as.

        None when it stays the same. Raises when Home Assistant would refuse
        it, with nothing stored.
        """
        stored = collection.data[item_id]
        changed = self._changed(entity_id, stored, data)

        try:
            changed = checked(self.domain, changed)
            # The check updating it runs, without storing anything. Home
            # Assistant has no way to ask for only that, and the first of
            # many helpers must not change before the last is known to pass.
            # pylint: disable-next=protected-access
            after = await collection._update_data(stored, changed)  # noqa: SLF001
        except (vol.Invalid, ValueError, HomeAssistantError) as err:
            # Some helpers check more than their fields, like a minimum above
            # the maximum, an input select raises its own error for an option
            # twice, and a person one for a user linked to another person.
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="helper_options_refused",
                translation_placeholders={
                    "entity_id": entity_id,
                    "error": str(err),
                },
            ) from err

        if after == stored:
            return None
        return changed, after


class AbstractSpookUpdateHelperService(AbstractSpookChangeHelperService):
    """Change the settings of UI helpers, any of the fields they are made with.

    What is given goes on top of what is stored; what is left out stays.
    A field a helper can be without, given as `null`, is taken away. A new
    name changes the name, not the entity ID.
    """

    service = "update"
    fields: VolDictType
    # The fields core lets a helper be without, and has no default for.
    # Given as `null`, they are taken away rather than stored.
    clearable: frozenset[str]

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Build each domain's schema from core's own fields, every one optional.

        Without the defaults core fills in for a new helper: a field left
        out keeps what the helper has, not what it was made with. Core's
        checks refuse `null`, so without taking it here, an icon once set
        could never go again.
        """
        super().__init_subclass__(**kwargs)
        cls.clearable = frozenset(
            str(marker)
            for marker in cls.fields
            if isinstance(marker, vol.Optional) and marker.default is vol.UNDEFINED
        )
        cls.schema = {
            vol.Optional(str(marker)): (
                null_or(validator) if str(marker) in cls.clearable else validator
            )
            for marker, validator in cls.fields.items()
        }

        # Not every domain refuses an empty name, and none one of only
        # spaces. A helper without a name shows nothing to pick it by.
        if CONF_NAME in cls.schema:
            cls.schema[CONF_NAME] = vol.All(cls.schema[CONF_NAME], not_blank)

    async def async_handle_service(
        self,
        entities: list[Entity],
        call: ServiceCall,
    ) -> None:
        """Handle the service call, once it says what to change."""
        if not call.data:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="helper_options_nothing_to_change",
                translation_placeholders={
                    "fields": ", ".join(str(marker) for marker in self.fields),
                },
            )

        await super().async_handle_service(entities, call)

    def _changed(
        self,
        entity_id: str,  # noqa: ARG002
        stored: Mapping[str, Any],
        data: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Return the helper with the given fields on top of what is stored."""
        return {
            key: value
            for key, value in with_changes(stored, data).items()
            if value is not None or key not in self.clearable
        }
