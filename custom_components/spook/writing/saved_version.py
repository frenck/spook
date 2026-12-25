"""The saved version of an automation or script, and whether that one runs.

Home Assistant runs what it loaded, and that can be older than what is saved.
Before something runs, or a walk says what would, both have to be known.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import (
    BlueprintException,
    is_blueprint_instance_config,
)
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ..runs.loaded import loaded_config
from . import config_writing
from .blueprint_writing import domain_blueprints
from .managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    ManagedEditor,
    NotEditableError,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .managed_editor import Document

# A scene has nothing to run.
CAN_RUN: Final = {AUTOMATION_DOMAIN: AUTOMATIONS, SCRIPT_DOMAIN: SCRIPTS}


@dataclass(frozen=True, slots=True)
class Saved:
    """The saved version of what is asked about, as far as there is one."""

    entity_id: str | None = None
    document: Document | None = None
    #: Why there is none to read, as a code.
    problem: str | None = None


async def async_saved(
    hass: HomeAssistant, editor: ManagedEditor, key: str | None
) -> Saved:
    """Return the saved version under a key."""
    if key is None:
        return Saved(problem="not_saved")
    entity_id = config_writing.entity_id_of(hass, editor.kind, key)
    if entity_id is None:
        return Saved(problem="not_saved")
    return await async_saved_of(hass, editor, entity_id)


async def async_saved_of(
    hass: HomeAssistant, editor: ManagedEditor, entity_id: str
) -> Saved:
    """Return the saved version of an entity."""
    try:
        return Saved(entity_id, await editor.async_open(hass, entity_id))
    except NotEditableError:
        return Saved(entity_id, problem="not_managed")
    except config_writing.ConfigStorageError:
        return Saved(entity_id, problem="saved_unreadable")


async def async_is_loaded(
    hass: HomeAssistant, editor: ManagedEditor, saved: Saved
) -> bool:
    """Return whether Home Assistant runs the version that is saved.

    It keeps the configuration it loaded, for one made from a blueprint the
    blueprint with the inputs filled in. So a blueprint that changed since
    counts too.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(editor.kind.domain)
    entity = None if component is None else component.get_entity(saved.entity_id)
    if saved.document is None or entity is None:
        return False
    if (loaded := loaded_config(hass, entity)) is None:
        return False

    config = saved.document.config
    if is_blueprint_instance_config(config):
        try:
            blueprints = domain_blueprints(hass, editor.kind.domain)
            inputs = await blueprints.async_inputs_from_config(dict(config))
            config = inputs.async_substitute()
        except BlueprintException, HomeAssistantError:
            return False

    try:
        return revision_of(editor, saved, config) == revision_of(editor, saved, loaded)
    except InvalidDraftError:
        return False


def revision_of(editor: ManagedEditor, saved: Saved, config: dict[str, Any]) -> str:
    """Return the revision a configuration has, or would have when it is saved."""
    key = saved.document.key if saved.document else ""
    with_id = (
        config if editor.kind.domain == SCRIPT_DOMAIN else {**config, CONF_ID: key}
    )
    return editor.document(key, with_id).revision
