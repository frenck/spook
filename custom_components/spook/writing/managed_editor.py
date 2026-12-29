"""Manage UI-managed automations, scenes and scripts by revision."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from dataclasses import dataclass, field
import json
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import CONF_USE_BLUEPRINT
from homeassistant.components.blueprint.const import CONF_INPUT
from homeassistant.components.scene import DOMAIN as SCENE_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import (
    CONF_ALIAS,
    CONF_DEFAULT,
    CONF_ID,
    CONF_NAME,
    CONF_PATH,
    CONF_SELECTOR,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.selector import selector

from . import config_writing
from .blueprint_writing import domain_blueprints
from .revisions import InvalidDraftError, config_revision

# Home Assistant added conditional visibility in 2027.1.
try:
    from homeassistant.helpers.field_visibility import get_hidden_fields
except ImportError:
    get_hidden_fields = None

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.blueprint import Blueprint
    from homeassistant.core import Context, HomeAssistant


class NotEditableError(Exception):
    """The document does not belong to the editor."""


@dataclass(frozen=True, slots=True)
class Document:
    """One editable document, with its identity kept out of the draft."""

    key: str
    config: dict[str, Any]
    revision: str


@dataclass(frozen=True, slots=True)
class SaveResult:
    """The write succeeded. Reloading it can still have failed."""

    revision: str
    loaded: bool
    load_error: str | None


@dataclass(frozen=True, slots=True)
class DeleteResult:
    """The file was updated, even if runtime cleanup could not be confirmed."""

    deleted: bool = True
    loaded: bool = True
    load_error: str | None = None


@dataclass(frozen=True, slots=True)
class CreateResult(SaveResult):
    """Report the assigned key even if reload did not register the entity."""

    key: str
    entity_id: str | None


@dataclass(frozen=True, slots=True)
class Index:
    """What is in an editor file, by entity. Only to look at."""

    #: What opens in the editor: its key and its configuration.
    files: dict[str, tuple[str, dict[str, Any]]] = field(default_factory=dict)
    #: Those that share a key. They are there, but none of them opens.
    twins: dict[str, tuple[str, list[dict[str, Any]]]] = field(default_factory=dict)
    #: Every key in the file, so an invalid item never looks hand-written.
    stored_keys: set[str] = field(default_factory=set)


def _check_ids(current: Any, file: str, key: str | None) -> None:
    """Prevent the editor from guessing which of two documents is meant.

    Only the ID of the document itself matters. What is wrong with another one
    is no reason to refuse this one: somebody pastes an automation and forgets
    its ID, and that should not lock all the others.
    """
    if not isinstance(current, list) or any(
        not isinstance(item, dict) for item in current
    ):
        message = f"{file} must contain a list of mappings."
        raise NotEditableError(message)
    if key is not None and _ids(current)[key] > 1:
        message = f"The ID {key} is in {file} more than once."
        raise NotEditableError(message)


def _ids(items: list[dict[str, Any]]) -> Counter[str]:
    """Count how often each ID is there. Quoted or not, it is the same one."""
    return Counter(str(item[CONF_ID]) for item in items if CONF_ID in item)


def _visible_inputs(blueprint: Blueprint, inputs: dict[str, Any]) -> dict[str, Any]:
    """Evaluate visibility with defaults before Home Assistant replaces hidden values."""
    if get_hidden_fields is None:
        return inputs
    defaults = {
        name: field[CONF_DEFAULT]
        for name, field in blueprint.inputs.items()
        if field and CONF_DEFAULT in field
    }
    hidden = get_hidden_fields(blueprint.input_visibility, defaults | inputs)
    return {name: value for name, value in inputs.items() if name not in hidden}


async def _async_check_blueprint_inputs(
    hass: HomeAssistant,
    domain: str,
    config: dict[str, Any],
    before: dict[str, Any] | None,
) -> None:
    """Check supplied names and selectors before validating the expanded draft."""
    blueprints = domain_blueprints(hass, domain)
    if blueprints is None:
        message = "Blueprints are unavailable for this document."
        raise InvalidDraftError(message)
    try:
        instance = await blueprints.async_inputs_from_config(deepcopy(config))
        definitions = instance.blueprint.inputs
        previous = before.get(CONF_USE_BLUEPRINT) if before else None
        existing = (
            previous.get(CONF_INPUT)
            if isinstance(previous, dict)
            and previous.get(CONF_PATH) == config[CONF_USE_BLUEPRINT][CONF_PATH]
            else None
        )
        # A previously hidden input is newly active, even if its raw value
        # has not changed. Check its selector on the first edit exposing it.
        old = (
            _visible_inputs(instance.blueprint, existing)
            if isinstance(existing, dict)
            else {}
        )
        for name, value in _visible_inputs(instance.blueprint, instance.inputs).items():
            # A renamed or stricter selector must not block unrelated edits.
            # Compare JSON types too, including nested booleans and numbers.
            if name in old and json.dumps(old[name], sort_keys=True) == json.dumps(
                value, sort_keys=True
            ):
                continue
            if name not in definitions:
                message = "The blueprint has no such input."
                raise InvalidDraftError(message)
            definition = definitions[name]
            if definition and CONF_SELECTOR in definition:
                selector(definition[CONF_SELECTOR])(value)
    except (HomeAssistantError, probatio.Invalid) as err:
        message = "Check that the blueprint is installed and its inputs are valid."
        raise InvalidDraftError(message) from err


@dataclass(frozen=True, slots=True)
class ManagedEditor:
    """Edit one kind of configuration in its Home Assistant editor file."""

    kind: config_writing.Kind

    def _check_storage(self, current: Any, key: str | None = None) -> None:
        """Scripts use mapping keys. Automations and scenes carry their IDs in each item.

        With the key of a document, that one also has to be the only one with it.
        """
        if self.kind.domain != SCRIPT_DOMAIN:
            _check_ids(current, self.kind.file, key)
        elif not isinstance(current, dict):
            message = "scripts.yaml must contain a mapping."
            raise NotEditableError(message)

    def _revision(self, key: str, item: dict[str, Any]) -> str:
        """Return which version of the document this is."""
        return config_revision(self.kind.domain, key, item)

    def _check_revision(
        self, hass: HomeAssistant, current: Any, key: str, revision: str
    ) -> dict[str, Any]:
        """Return the document only if it still matches what the editor opened."""
        item = config_writing.stored(hass, self.kind, current, key)
        if not isinstance(item, dict) or self._revision(key, item) != revision:
            raise config_writing.ConfigConflictError
        return item

    async def async_files(
        self, hass: HomeAssistant
    ) -> dict[str, tuple[str, dict[str, Any]]]:
        """Resolve registered entities from one read of the editor file.

        Only to look at: the configurations are shared with every other reader.
        """
        return (await self.async_index(hass)).files

    async def async_index(self, hass: HomeAssistant) -> Index:
        """Return everything in the file, also what does not open."""
        current = await config_writing.async_current(hass, self.kind, snapshot=True)
        self._check_storage(current)
        if self.kind.domain == SCRIPT_DOMAIN:
            items = current.items()
            ids = Counter()
        else:
            items = ((item[CONF_ID], item) for item in current if CONF_ID in item)
            ids = _ids(current)
        index = Index()
        for key, item in items:
            index.stored_keys.add(str(key))
            # Quoted or not, it is the same ID. So before looking at its type.
            if ids[str(key)] > 1:
                self._add_twin(hass, index, str(key), item)
                continue
            if (
                not isinstance(key, str)
                or not key.strip()
                or not isinstance(item, dict)
            ):
                continue
            if self.kind.domain == SCRIPT_DOMAIN and CONF_ID in item:
                continue
            if entity_id := config_writing.entity_id_of(hass, self.kind, key):
                index.files[entity_id] = (key, item)
        return index

    def _add_twin(
        self, hass: HomeAssistant, index: Index, key: str, item: dict[str, Any]
    ) -> None:
        """Remember one that shares its key, if there is an entity with that key."""
        if entity_id := config_writing.entity_id_of(hass, self.kind, key):
            index.twins.setdefault(entity_id, (key, []))[1].append(item)

    async def async_open(self, hass: HomeAssistant, entity_id: str) -> Document:
        """Open the stored document, never a package or its running expansion."""
        if config_writing.domain_of(entity_id) != self.kind.domain:
            raise NotEditableError(entity_id)
        current = await config_writing.async_current(hass, self.kind, snapshot=True)
        self._check_storage(current)
        key = await config_writing.async_stored_key(hass, self.kind, entity_id, current)
        if isinstance(key, ToolResult):
            raise NotEditableError(key.data["error"])
        self._check_storage(current, key)
        item = config_writing.stored(hass, self.kind, current, key)
        if not isinstance(item, dict) or (
            self.kind.domain == SCRIPT_DOMAIN and CONF_ID in item
        ):
            raise NotEditableError(entity_id)
        return self.document(key, deepcopy(item))

    def document(self, key: str, item: dict[str, Any]) -> Document:
        """Expose the same draft and revision for file searches and direct opens."""
        return Document(key, config_writing.without_id(item), self._revision(key, item))

    async def _async_validate(
        self,
        hass: HomeAssistant,
        key: str,
        draft: dict[str, Any],
        before: dict[str, Any] | None = None,
    ) -> str:
        """Validate a copy, keeping the revision tied to what we will write."""
        new_revision = self._revision(
            key,
            draft if self.kind.domain == SCRIPT_DOMAIN else {CONF_ID: key, **draft},
        )
        if self.kind.domain != SCENE_DOMAIN and CONF_USE_BLUEPRINT in draft:
            await _async_check_blueprint_inputs(hass, self.kind.domain, draft, before)
        if (
            invalid := await config_writing.async_validate(
                hass, self.kind, key, deepcopy(draft)
            )
        ) is not None:
            if CONF_USE_BLUEPRINT in draft:
                # Validation errors can quote private values after substitution.
                invalid = "The blueprint and inputs produce an invalid configuration."
            raise InvalidDraftError(invalid)
        return new_revision

    def _check_available(self, hass: HomeAssistant, current: Any, key: str) -> None:
        """Reject identities already owned by a file, package or integration."""
        self._check_storage(current)
        if config_writing.entity_id_of(hass, self.kind, key) is not None:
            raise config_writing.ConfigConflictError
        if self.kind.domain == SCRIPT_DOMAIN:
            entity_id = f"{SCRIPT_DOMAIN}.{key}"
            if (
                key in current
                or er.async_get(hass).async_get(entity_id) is not None
                or hass.states.get(entity_id) is not None
                or hass.services.has_service(SCRIPT_DOMAIN, key)
            ):
                raise config_writing.ConfigConflictError
        elif key in _ids(current):
            raise config_writing.ConfigConflictError

    async def async_create(
        self,
        hass: HomeAssistant,
        config: dict[str, Any],
        context: Context,
        *,
        check_access: Callable[[], None],
    ) -> CreateResult:
        """Assign a new identity and never replace an existing document."""
        alias = config.get(
            CONF_NAME if self.kind.domain == SCENE_DOMAIN else CONF_ALIAS
        )
        if CONF_ID in config or not isinstance(alias, str) or not alias.strip():
            message = "A new document needs a name and cannot specify an ID."
            raise InvalidDraftError(message)
        async with config_writing.writing(hass):
            key = config_writing.new_key(self.kind, config)
            if not key:
                message = "The name cannot be used as a script ID."
                raise InvalidDraftError(message)
            current = await config_writing.async_current(hass, self.kind, snapshot=True)
            self._check_available(hass, current, key)
            revision = await self._async_validate(hass, key, config)

            def guard(latest: Any) -> None:
                check_access()
                self._check_available(hass, latest, key)

            await config_writing.async_commit(
                hass, config_writing.Save(self.kind, key, None, config), guard=guard
            )

        saved = await self._async_reload(hass, key, config, context, revision)
        return CreateResult(
            revision,
            saved.loaded,
            saved.load_error,
            key,
            config_writing.entity_id_of(hass, self.kind, key),
        )

    async def async_delete(
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        *,
        check_access: Callable[[], None],
    ) -> DeleteResult:
        """Delete only the opened revision, under the Home Assistant editor lock."""
        async with (
            config_writing.writing(hass),
            config_writing.mutation_lock(hass, self.kind),
        ):
            current = await config_writing.async_current_to_change(hass, self.kind)
            check_access()
            self._check_storage(current, key)
            self._check_revision(hass, current, key, revision)
            entity_id = config_writing.entity_id_of(hass, self.kind, key)
            if entity_id is None:
                raise config_writing.ConfigConflictError
            config_writing.remove(hass, self.kind, current, key)
            try:
                await config_writing.async_write(hass, self.kind, current)
            except (HomeAssistantError, OSError) as err:
                message = f"Could not write {self.kind.file}: {err}."
                raise config_writing.ConfigStorageError(message) from err

            # Home Assistant removes the registry entry instead of reloading.
            # The entity ID may have been reassigned while the file was written.
            if config_writing.entity_id_of(hass, self.kind, key) != entity_id:
                return DeleteResult(
                    loaded=False,
                    load_error="The registry changed during deletion.",
                )
            er.async_get(hass).async_remove(entity_id)
        return DeleteResult()

    async def async_save(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        config: dict[str, Any],
        context: Context,
        *,
        check_access: Callable[[], None],
    ) -> SaveResult:
        """Update an existing document only if the opened revision still matches."""
        async with config_writing.writing(hass):
            current = await config_writing.async_current(hass, self.kind, snapshot=True)
            self._check_storage(current, key)
            before = self._check_revision(hass, current, key, revision)
            if config.get(CONF_ID, key) != key or (
                self.kind.domain == SCRIPT_DOMAIN and CONF_ID in config
            ):
                message = "The document ID cannot be changed."
                raise InvalidDraftError(message)
            draft = config_writing.without_id(config)
            new_revision = await self._async_validate(hass, key, draft, before)

            def guard(latest: Any) -> None:
                check_access()
                self._check_storage(latest, key)
                # Python equality treats False and 0 as equal. Compare the exact
                # stored revision again, including changes made during validation.
                self._check_revision(hass, latest, key, revision)

            await config_writing.async_commit(
                hass,
                config_writing.Save(self.kind, key, before, draft),
                guard=guard,
            )

        return await self._async_reload(hass, key, draft, context, new_revision)

    async def _async_reload(
        self,
        hass: HomeAssistant,
        key: str,
        draft: dict[str, Any],
        context: Context,
        new_revision: str,
    ) -> SaveResult:
        """Distinguish a saved edit from one verified to be running."""

        def failure(error: str) -> SaveResult:
            if CONF_USE_BLUEPRINT in draft:
                error = "Home Assistant could not load the blueprint instance."
            return SaveResult(new_revision, loaded=False, load_error=error)

        try:
            await config_writing.async_reload(
                hass, self.kind, key, context, saved=draft
            )
        except HomeAssistantError as err:
            return failure(str(err))
        # Reload runs outside the mutation lock. Another editor can win here.
        # Never hand out that editor's revision as the basis for our next save.
        try:
            current = await config_writing.async_current(hass, self.kind, snapshot=True)
            self._check_storage(current, key)
            latest = config_writing.stored(hass, self.kind, current, key)
            if (
                not isinstance(latest, dict)
                or self._revision(key, latest) != new_revision
            ):
                return SaveResult(
                    new_revision,
                    loaded=False,
                    load_error=f"The {self.kind.domain} changed during reload.",
                )
        except (
            config_writing.ConfigStorageError,
            NotEditableError,
            InvalidDraftError,
        ) as err:
            return failure(str(err))
        result = config_writing.loaded(hass, self.kind, key)
        if not result["loaded"]:
            return failure(result["load_error"])
        return SaveResult(new_revision, loaded=True, load_error=None)


AUTOMATIONS: Final = ManagedEditor(config_writing.kind_of(AUTOMATION_DOMAIN))
SCRIPTS: Final = ManagedEditor(config_writing.kind_of(SCRIPT_DOMAIN))
SCENES: Final = ManagedEditor(config_writing.kind_of(SCENE_DOMAIN))

# By the domain of what they edit.
EDITORS: Final = {
    AUTOMATION_DOMAIN: AUTOMATIONS,
    SCRIPT_DOMAIN: SCRIPTS,
    SCENE_DOMAIN: SCENES,
}


def editors(*, include_scenes: bool) -> tuple[ManagedEditor, ...]:
    """Return the editors to list. Who knows no scenes does not ask for them."""
    return (AUTOMATIONS, SCRIPTS, SCENES) if include_scenes else (AUTOMATIONS, SCRIPTS)
