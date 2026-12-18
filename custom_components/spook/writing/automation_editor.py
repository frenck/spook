"""Open and save existing UI-managed automations by revision."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
import json
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolResult

from . import config_writing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import Context, HomeAssistant

_KIND: Final = config_writing.kind_of(AUTOMATION_DOMAIN)


class AutomationNotEditableError(Exception):
    """The automation does not belong to the editor."""


class InvalidAutomationError(Exception):
    """Home Assistant cannot accept the proposed configuration."""


@dataclass(frozen=True, slots=True)
class AutomationDocument:
    """One editable automation, with its identity kept out of the draft."""

    key: str
    config: dict[str, Any]
    revision: str


@dataclass(frozen=True, slots=True)
class AutomationSave:
    """The write succeeded. Reloading it can still have failed."""

    revision: str
    loaded: bool
    load_error: str | None


def _revision(item: dict[str, Any]) -> str:
    """Bind the revision to the stored ID and content, independent of layout."""
    try:
        content = json.dumps(item, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError) as err:
        message = "The automation cannot be represented as JSON."
        raise InvalidAutomationError(message) from err
    return sha256(content.encode()).hexdigest()


def _check_automation_ids(current: Any) -> None:
    """Prevent the editor from assigning missing IDs or replacing duplicates."""
    if not isinstance(current, list) or any(
        not isinstance(item, dict) or CONF_ID not in item for item in current
    ):
        message = "Each item in automations.yaml needs an ID before it can be edited."
        raise AutomationNotEditableError(message)
    ids = [str(item[CONF_ID]) for item in current]
    if len(set(ids)) != len(ids):
        message = "Automation IDs in automations.yaml must be unique."
        raise AutomationNotEditableError(message)


def _check_revision(
    hass: HomeAssistant, current: Any, key: str, revision: str
) -> dict[str, Any]:
    """Return the document only if it still matches what the editor opened."""
    item = config_writing.stored(hass, _KIND, current, key)
    if item is None or _revision(item) != revision:
        raise config_writing.ConfigConflictError
    return item


async def async_open_automation(
    hass: HomeAssistant, entity_id: str
) -> AutomationDocument:
    """Open the stored automation, never a package or its running expansion."""
    if config_writing.domain_of(entity_id) != AUTOMATION_DOMAIN:
        raise AutomationNotEditableError(entity_id)
    current = await config_writing.async_current(hass, _KIND)
    _check_automation_ids(current)
    key = await config_writing.async_stored_key(hass, _KIND, entity_id, current)
    if isinstance(key, ToolResult):
        raise AutomationNotEditableError(key.data["error"])
    item = config_writing.stored(hass, _KIND, current, key)
    return AutomationDocument(key, config_writing.without_id(item), _revision(item))


async def async_save_automation(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    key: str,
    revision: str,
    config: dict[str, Any],
    context: Context,
    *,
    check_access: Callable[[], None] | None = None,
) -> AutomationSave:
    """Update an existing automation only if the opened revision still matches."""
    async with config_writing.writing(hass):
        current = await config_writing.async_current(hass, _KIND)
        _check_automation_ids(current)
        before = _check_revision(hass, current, key, revision)
        if config.get(CONF_ID, key) != key:
            message = "The automation ID cannot be changed."
            raise InvalidAutomationError(message)
        draft = config_writing.without_id(config)
        new_revision = _revision({CONF_ID: key, **draft})
        if (
            invalid := await config_writing.async_validate(
                hass, _KIND, key, deepcopy(draft)
            )
        ) is not None:
            raise InvalidAutomationError(invalid)

        def guard(latest: Any) -> None:
            if check_access is not None:
                check_access()
            _check_automation_ids(latest)
            # Python equality treats False and 0 as equal. Compare the exact
            # stored revision again, including changes made during validation.
            _check_revision(hass, latest, key, revision)

        await config_writing.async_commit(
            hass,
            config_writing.Save(_KIND, key, before, draft),
            guard=guard,
        )

    return await _async_reload_automation(hass, key, draft, context, new_revision)


async def _async_reload_automation(
    hass: HomeAssistant,
    key: str,
    draft: dict[str, Any],
    context: Context,
    new_revision: str,
) -> AutomationSave:
    """Distinguish a saved edit from one verified to be running."""
    try:
        await config_writing.async_reload(hass, _KIND, key, context, saved=draft)
    except HomeAssistantError as err:
        return AutomationSave(new_revision, loaded=False, load_error=str(err))
    # Reload runs outside the mutation lock. Another editor can win here.
    # Never hand out that editor's revision as the basis for our next save.
    try:
        current = await config_writing.async_current(hass, _KIND)
        _check_automation_ids(current)
        latest = config_writing.stored(hass, _KIND, current, key)
        if latest is None or _revision(latest) != new_revision:
            return AutomationSave(
                new_revision,
                loaded=False,
                load_error="The automation changed during reload.",
            )
    except (
        config_writing.ConfigStorageError,
        AutomationNotEditableError,
        InvalidAutomationError,
    ) as err:
        return AutomationSave(new_revision, loaded=False, load_error=str(err))
    result = config_writing.loaded(hass, _KIND, key)
    return AutomationSave(new_revision, result["loaded"], result.get("load_error"))
