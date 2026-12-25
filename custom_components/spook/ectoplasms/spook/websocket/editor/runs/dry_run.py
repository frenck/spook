"""Tell the editor what a draft would do now, and run it nowhere."""

from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import (
    BlueprintException,
    is_blueprint_instance_config,
)
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import CONF_ID, STATE_UNAVAILABLE
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dry_run.editor import Question, async_editor_dry_run, empty_answer
from ......dry_run.facts import reason
from ......dry_run.run import BY_HAND
from ......dry_run.why import why
from ......dry_run.without_texts import without_texts
from ......runs.editor_why import moment_argument
from ......runs.loaded import loaded_config, loaded_entity, loaded_revision
from ......writing import config_writing
from ......writing.blueprint_writing import domain_blueprints
from ......writing.config_writing import ConfigStorageError
from ......writing.managed_editor import (
    AUTOMATIONS,
    SCRIPTS,
    InvalidDraftError,
    ManagedEditor,
    NotEditableError,
)
from ....editor.session import DRY_RUN, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ......writing.managed_editor import Document

EDITORS: Final = {AUTOMATION_DOMAIN: AUTOMATIONS, SCRIPT_DOMAIN: SCRIPTS}

# How many values somebody can pretend at once. They change them by hand.
_ASSUMED: Final = 200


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
    return await _async_opened(hass, editor, entity_id)


async def _async_opened(
    hass: HomeAssistant, editor: ManagedEditor, entity_id: str
) -> Saved:
    """Return the saved version of an entity."""
    try:
        return Saved(entity_id, await editor.async_open(hass, entity_id))
    except NotEditableError:
        return Saved(entity_id, problem="not_managed")
    except ConfigStorageError:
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
    state = hass.states.get(saved.entity_id or "")
    loaded = getattr(entity, "raw_config", None)
    if saved.document is None or not isinstance(loaded, dict) or state is None:
        return False
    if state.state == STATE_UNAVAILABLE:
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
        return _revision(editor, saved, config) == _revision(editor, saved, loaded)
    except InvalidDraftError:
        return False


async def _async_may_tell(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the text of a script that is called may be in an answer.

    The walk reads what Home Assistant has loaded, with the secrets filled in.
    What the editor opens never has those, so when that is the same text,
    there are none.
    """
    saved = await _async_opened(hass, SCRIPTS, entity_id)
    return await async_is_loaded(hass, SCRIPTS, saved)


def _revision(editor: ManagedEditor, saved: Saved, config: dict[str, Any]) -> str:
    """Return the revision a configuration has, or would have when it is saved."""
    key = saved.document.key if saved.document else ""
    with_id = (
        config if editor.kind.domain == SCRIPT_DOMAIN else {**config, CONF_ID: key}
    )
    return editor.document(key, with_id).revision


async def _async_told(
    hass: HomeAssistant, editor: ManagedEditor, saved: Saved, draft: dict[str, Any]
) -> dict[str, Any]:
    """Return what there is to know of the saved version next to what is asked."""
    if saved.problem is not None:
        return {"problem": reason(why(saved.problem))}
    try:
        same = _revision(editor, saved, draft) == saved.document.revision
    except InvalidDraftError:
        same = False
    return {
        "revision": saved.document.revision,
        "same": same,
        "loaded": await async_is_loaded(hass, editor, saved),
    }


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Walk a draft, or a saved item, and report what it would do."""

    command = DRY_RUN
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(tuple(EDITORS)),
        # The saved item it is about. Left out for one that was never saved.
        vol.Optional("key"): vol.All(str, vol.Length(min=1)),
        # The text to walk. Left out, it is the saved version.
        vol.Optional("config"): dict,
        # Walk what Home Assistant has loaded under this key, also when it is
        # written by hand. The text is then only held next to it.
        vol.Optional("loaded", default=False): bool,
        vol.Optional("trigger"): vol.Any(
            {
                vol.Required("index"): vol.All(int, vol.Range(min=0)),
                vol.Optional("data"): dict,
            },
            # Started by somebody, and not by a trigger.
            {vol.Required(BY_HAND): True},
        ),
        vol.Optional("variables", default=dict): dict,
        vol.Optional("skip_conditions", default=False): bool,
        vol.Optional("assume", default=dict): vol.All(dict, vol.Length(max=_ASSUMED)),
        vol.Optional("at"): moment_argument,
        # The integrations that may be set up for it, by the domains of the
        # answer that asked. The text can name another one by now.
        vol.Optional("check_devices", default=list): [str],
        vol.Optional("compare", default=False): bool,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Check the editor session before and after the walk."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            about = _async_of_loaded if msg["loaded"] else _async_answer
            answer = await about(hass, msg)
            check()
            connection.send_result(msg["id"], answer)


async def _async_of_loaded(hass: HomeAssistant, msg: dict[str, Any]) -> dict[str, Any]:
    """Return the walk of what is loaded, with none of the texts in it."""
    key = msg.get("key")
    entity = loaded_entity(hass, msg["kind"], key)
    if entity is None:
        answer = empty_answer(hass, msg["kind"], None)
        return {**answer, "problem": reason(why("not_saved"))}
    if (config := loaded_config(hass, entity)) is None:
        answer = empty_answer(hass, msg["kind"], entity.entity_id)
        return {**answer, "problem": reason(why("invalid_no_reason"))}

    revision = loaded_revision(key, config)
    answer = await async_editor_dry_run(
        hass,
        Question(
            kind=msg["kind"],
            config=config,
            entity_id=entity.entity_id,
            trigger=msg.get("trigger"),
            variables=msg["variables"],
            skip_conditions=msg["skip_conditions"],
            check_devices=frozenset(msg["check_devices"]),
        ),
    )
    return {
        **without_texts(hass, answer),
        "key": key,
        "loaded": {
            "revision": revision,
            "same": "config" in msg and loaded_revision(key, msg["config"]) == revision,
        },
    }


async def _async_answer(hass: HomeAssistant, msg: dict[str, Any]) -> dict[str, Any]:
    """Return the walk of what is asked, with what is saved next to it."""
    editor = EDITORS[msg["kind"]]
    key = msg.get("key")
    saved = await async_saved(hass, editor, key)
    config = msg.get("config", saved.document and saved.document.config)
    if config is None:
        answer = empty_answer(hass, msg["kind"], saved.entity_id)
        return {**answer, "problem": reason(why(saved.problem))}

    compares = msg["compare"] and "config" in msg
    answer = await async_editor_dry_run(
        hass,
        Question(
            kind=msg["kind"],
            config=config,
            entity_id=saved.entity_id,
            saved=saved.document.config if compares and saved.document else None,
            trigger=msg.get("trigger"),
            variables=msg["variables"],
            skip_conditions=msg["skip_conditions"],
            assume=msg["assume"],
            at=msg.get("at"),
            check_devices=frozenset(msg["check_devices"]),
            may_tell=partial(_async_may_tell, hass),
        ),
    )
    if key is not None:
        answer["key"] = key
        answer["saved"] = await _async_told(hass, editor, saved, config)
    if compares and saved.problem is not None and "problem" not in answer:
        answer["compared"] = {"problem": reason(why(saved.problem))}
    return answer
