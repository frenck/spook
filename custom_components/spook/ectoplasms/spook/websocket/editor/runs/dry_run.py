"""Tell the editor what a draft would do now, and run it nowhere."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......dry_run.editor import Question, async_editor_dry_run, empty_answer
from ......dry_run.facts import reason
from ......dry_run.run import BY_HAND
from ......dry_run.why import why
from ......dry_run.without_texts import without_texts
from ......runs.editor_why import moment_argument
from ......runs.loaded import loaded_config, loaded_entity, loaded_revision
from ......writing.managed_editor import SCRIPTS, InvalidDraftError
from ......writing.saved_version import (
    CAN_RUN,
    async_is_loaded,
    async_saved,
    async_saved_of,
    revision_of,
)
from ....editor.capabilities import DRY_RUN
from ....editor.session import EditorCommand

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from ......writing.managed_editor import ManagedEditor
    from ......writing.saved_version import Saved

# How many values somebody can pretend at once. They change them by hand.
_ASSUMED: Final = 200


async def _async_may_tell(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether the text of a script that is called may be in an answer.

    The walk reads what Home Assistant has loaded, with the secrets filled in.
    What the editor opens never has those, so when that is the same text,
    there are none.
    """
    saved = await async_saved_of(hass, SCRIPTS, entity_id)
    return await async_is_loaded(hass, SCRIPTS, saved)


async def _async_told(
    hass: HomeAssistant, editor: ManagedEditor, saved: Saved, draft: dict[str, Any]
) -> dict[str, Any]:
    """Return what there is to know of the saved version next to what is asked."""
    if saved.problem is not None:
        return {"problem": reason(why(saved.problem))}
    try:
        same = revision_of(editor, saved, draft) == saved.document.revision
    except InvalidDraftError:
        same = False
    return {
        "revision": saved.document.revision,
        "same": same,
        "loaded": await async_is_loaded(hass, editor, saved),
    }


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(EditorCommand):
    """Walk a draft, or a saved item, and report what it would do."""

    command = DRY_RUN
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(tuple(CAN_RUN)),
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
    async def async_answer(self, hass: HomeAssistant, msg: dict[str, Any]) -> Any:
        """Walk what is loaded, or the draft with what is saved next to it."""
        about = _async_of_loaded if msg["loaded"] else _async_answer
        return await about(hass, msg)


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
    editor = CAN_RUN[msg["kind"]]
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
