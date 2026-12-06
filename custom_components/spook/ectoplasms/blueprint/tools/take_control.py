"""Spook - Your homie."""

from __future__ import annotations

from copy import deepcopy
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.blueprint import (
    CONF_USE_BLUEPRINT,
    DOMAIN,
    is_blueprint_instance_config,
)
from homeassistant.const import CONF_DESCRIPTION, CONF_PATH
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util.yaml import UndefinedSubstitution

from ....blueprint_writing import KINDS, domain_blueprints
from ....config_writing import (
    Kind,
    as_it_was,
    async_read,
    async_reload,
    async_stored_key,
    async_validate,
    async_write,
    domain_of,
    kind_of,
    loaded,
    mutation_lock,
    put,
    stored,
    without_id,
    writing,
)
from ....dashboard_tools import fingerprint
from ....helper_writing import caller
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_WHAT_WAS_SHOWN: Final = (
    "It, or its blueprint, is not what the preview with this confirm token "
    "showed: something changed since, or the token is of another preview. "
    "Nothing was saved. Call again without confirm, show the person that "
    "preview, and confirm with its token."
)

_CHANGED_MEANWHILE: Final = (
    "It changed while Spook was filling it in, in the editor or by somebody "
    "else. Nothing was saved. Look at it again."
)


async def _async_lookup(
    hass: HomeAssistant, entity_id: str
) -> tuple[Kind, str, dict[str, Any]] | ToolResult:
    """Return the kind, the ID it is stored under and its config, or why not.

    Only what the editor's file holds: one written by hand in YAML is left
    alone, with where it is.
    """
    if (domain := domain_of(entity_id)) not in KINDS:
        return error(
            f"{entity_id} is not an automation or script, and only those are "
            "made from a blueprint. Nothing was saved."
        )

    kind = kind_of(domain)
    if kind.domain not in hass.config.components:
        return error(f"Home Assistant has no {domain} set up here. Nothing was saved.")

    if isinstance(current := await async_read(hass, kind), ToolResult):
        return current
    if isinstance(
        key := await async_stored_key(hass, kind, entity_id, current), ToolResult
    ):
        return key

    config = stored(hass, kind, current, key)
    if not isinstance(config, dict) or not is_blueprint_instance_config(config):
        return error(
            f"{entity_id} is not made from a blueprint: it is plain config "
            "already. Change it with spook__save_config. Nothing was saved."
        )
    return kind, key, config


async def _async_filled_in(
    hass: HomeAssistant, kind: Kind, key: str, config: dict[str, Any]
) -> dict[str, Any] | ToolResult:
    """Return the config with the blueprint's inputs filled in, or why not.

    What the editor's take control asks Home Assistant for, and what Home
    Assistant itself runs: the blueprint with the inputs put in, and what
    the automation or script sets itself, like its alias, on top.
    """
    if (blueprints := domain_blueprints(hass, kind.domain)) is None:
        return error(
            f"Home Assistant has no {kind.domain} blueprints set up here. "
            "Nothing was saved."
        )

    try:
        # A copy: what is read stays as the file holds it, to compare with
        # right before the write.
        inputs = await blueprints.async_inputs_from_config(deepcopy(config))
        filled_in = inputs.async_substitute()
    except (HomeAssistantError, UndefinedSubstitution) as err:
        return error(
            f"Home Assistant could not fill in the blueprint: {err}. Nothing was saved."
        )

    filled_in = without_id(filled_in)

    # The editor shows the name and description first, so that is where
    # they go: the blueprint put them last.
    first = {
        key: filled_in.pop(key)
        for key in ("alias", CONF_DESCRIPTION)
        if key in filled_in
    }
    filled_in = {**first, **filled_in}

    # What the editor's view would check before it saves.
    if (invalid := await async_validate(hass, kind, key, filled_in)) is not None:
        return error(
            f"Home Assistant does not take the filled-in {kind.domain}: "
            f"{invalid}. Nothing was saved."
        )
    return filled_in


async def _async_save(
    hass: HomeAssistant, kind: Kind, key: str, before: Any, config: dict[str, Any]
) -> ToolResult | None:
    """Write it to the file, unless it changed since it was read.

    Under the editor's own lock, so a save in the editor cannot land between
    this read and the write.
    """
    async with mutation_lock(hass, kind):
        if isinstance(current := await async_read(hass, kind), ToolResult):
            return current
        if stored(hass, kind, current, key) != before:
            return error(_CHANGED_MEANWHILE)

        put(hass, kind, current, key, config)
        try:
            await async_write(hass, kind, current)
        except (HomeAssistantError, OSError) as err:
            return error(f"Could not write {kind.file}: {err}. Nothing was saved.")
    return None


async def _async_let_go(hass: HomeAssistant, kind: Kind, entity_id: str) -> None:
    """Take the running one away, so the reload makes it anew from the file.

    Home Assistant keeps one running when what it runs did not change, and
    filled in, it did not: only where it came from did. Kept, it would still
    count as made from the blueprint until a restart, and a delete of the
    blueprint would be refused for it. Its registry entry stays, so it comes
    back under the same entity ID.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(kind.domain)
    if component is None or (entity := component.get_entity(entity_id)) is None:
        return
    if entity.referenced_blueprint is not None:
        await entity.async_remove()


async def _async_answer(
    hass: HomeAssistant,
    described: dict[str, Any],
    before: dict[str, Any],
    llm_context: LLMContext,
) -> ToolResult:
    """Reload what was saved, and say whether it loaded and how to undo it."""
    kind = kind_of(described["kind"])
    entity_id: str = described["entity_id"]
    key: str = described["id"]

    await _async_let_go(hass, kind, entity_id)
    try:
        await async_reload(hass, kind, key, caller(llm_context))
    except HomeAssistantError as err:
        reloaded: dict[str, Any] = {
            "loaded": False,
            "load_error": f"The reload failed: {err}",
        }
    else:
        reloaded = loaded(hass, kind, key)

    before_answer = as_it_was(before)
    if "before" in before_answer:
        before_answer["undo"] = (
            "To undo, save before back with spook__save_config and this "
            "entity_id: it follows the blueprint again."
        )

    return ToolResult(
        data={
            "action": "taken_control",
            **described,
            **reloaded,
            **before_answer,
            "note": (
                f"{entity_id} is plain config in {kind.file} now, and no "
                "longer follows its blueprint"
                + (
                    ". It loaded."
                    if reloaded["loaded"]
                    else ", but did not load: see load_error."
                )
            ),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Turn an automation or script made from a blueprint into plain config."""

    domain = DOMAIN
    name = "spook__take_control"
    title = "Take control of an automation or script made from a blueprint"
    description = (
        "Turn an automation or script made from a blueprint into plain "
        "config of its own, with the blueprint's inputs filled in: what the "
        "editor's Take control does. Use it when someone wants to take "
        "control of, unlink, detach, convert or break away an automation or "
        "script from its blueprint, or change what one made from a "
        "blueprint does beyond its inputs. To change only its inputs, use "
        "spook__save_config; to change the blueprint for everything made "
        "from it, spook__save_blueprint. Two steps: without confirm it "
        "saves nothing, and returns the config it would save, with a "
        "confirm token. Show that to the person. Only after they agree, "
        "call again with confirm set to that token. It keeps its ID, entity "
        "ID, name and description, and no longer follows the blueprint: a "
        "later change to the blueprint does not reach it. Once saved, it "
        "says whether it loaded, and returns the blueprint config it had "
        "under before, to save back with spook__save_config for an undo. "
        "One that is not made from a blueprint is refused, and one written "
        "by hand in YAML too, with where it is."
    )
    # Saved, it no longer follows its blueprint. Saving the config before
    # back is the way back.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description=(
                    "The automation or script made from a blueprint, like "
                    "'automation.motion_light_hallway'."
                ),
            ): str,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to save it. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview the filled-in config, or save it once confirmed."""
        entity_id: str = args["entity_id"].strip().lower()

        # Looked up and filled in again on the confirming call: the
        # automation or its blueprint may have changed in between.
        async with writing(hass):
            if isinstance(found := await _async_lookup(hass, entity_id), ToolResult):
                return found
            kind, key, before = found

            config = await _async_filled_in(hass, kind, key, before)
            if isinstance(config, ToolResult):
                return config

            described: dict[str, Any] = {
                "kind": kind.domain,
                "entity_id": entity_id,
                "id": key,
                "blueprint": before[CONF_USE_BLUEPRINT][CONF_PATH],
                "config": config,
            }

            token = fingerprint([described, before])
            if (confirm := args.get("confirm")) is None:
                return ToolResult(
                    data={
                        "action": "nothing_saved",
                        **described,
                        "confirm": token,
                        "next": (
                            "Show the person the config it would become. Say "
                            "that it then no longer follows the blueprint. "
                            "Only when they agree, call again with confirm "
                            "set to this confirm token."
                        ),
                    }
                )
            if confirm != token:
                return error(_NOT_WHAT_WAS_SHOWN)

            if failed := await _async_save(hass, kind, key, before, config):
                return failed

        return await _async_answer(hass, described, before, llm_context)
