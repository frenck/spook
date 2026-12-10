"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, override

from annotatedyaml import Input
import probatio

from homeassistant.components.blueprint import BLUEPRINT_SCHEMA, DOMAIN
from homeassistant.components.blueprint.const import CONF_AUTHOR, CONF_SOURCE_URL
from homeassistant.components.blueprint.errors import FileAlreadyExists
from homeassistant.components.blueprint.models import Blueprint
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import slugify, yaml as yaml_util

from ....dashboards.tools import fingerprint
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....writing.blueprint_writing import (
    KINDS,
    BlueprintPathError,
    as_it_was,
    blueprint_file,
    blueprint_path,
    domain_blueprints,
    read_text,
    users,
)
from ....writing.config_writing import writing

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.components.blueprint import DomainBlueprints
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NOT_WHAT_WAS_SHOWN: Final = (
    "The blueprint, or what uses it, is not what the preview with this "
    "confirm token showed: something changed since, or the token is of "
    "another preview. Nothing was saved. Call again without confirm, show "
    "the person that preview, and confirm with its token."
)

# How a model writes an input when it hands the blueprint over as JSON,
# where there is no YAML tag to write it with.
_INPUT_PREFIX: Final = "!input "


def _with_inputs(node: Any) -> Any:
    """Return a mapping with every '!input name' string made an input again."""
    if isinstance(node, dict):
        return {key: _with_inputs(value) for key, value in node.items()}
    if isinstance(node, list):
        return [_with_inputs(value) for value in node]
    if isinstance(node, str) and node.startswith(_INPUT_PREFIX):
        return Input(node.removeprefix(_INPUT_PREFIX).strip())
    return node


def _parsed(args: dict[str, Any]) -> dict[str, Any] | ToolResult:
    """Return the blueprint asked to save, as Home Assistant reads one."""
    if ("yaml" in args) == ("blueprint" in args):
        return error(
            "Give the blueprint once: as YAML text in yaml, or as a mapping "
            "in blueprint. Nothing was saved."
        )

    if "blueprint" in args:
        return _with_inputs(args["blueprint"])

    try:
        parsed = yaml_util.parse_yaml(args["yaml"])
    except HomeAssistantError as err:
        return error(f"The YAML does not read: {err}. Nothing was saved.")
    if not isinstance(parsed, dict):
        return error(
            "The YAML is not a blueprint: it has to be a mapping with a "
            "blueprint key. Nothing was saved."
        )
    return parsed


def _validated(data: dict[str, Any]) -> Blueprint | ToolResult:
    """Return the blueprint, validated the way Home Assistant saves one."""
    try:
        blueprint = Blueprint(data, schema=BLUEPRINT_SCHEMA)
    except HomeAssistantError as err:
        return error(f"Home Assistant does not take this blueprint: {err}")

    if blueprint.domain not in KINDS:
        return error(
            f"A blueprint for {blueprint.domain} is not one Spook saves: only "
            "automation and script blueprints. Nothing was saved."
        )
    return blueprint


def _default_path(blueprint: Blueprint) -> str:
    """Return where a blueprint goes when the caller does not say.

    In a folder named after its author, like the ones the editor imports
    land in, and Spook's own folder for one without an author.
    """
    author = slugify(str(blueprint.metadata.get(CONF_AUTHOR) or "")) or "spook"
    return f"{author}/{slugify(blueprint.name) or 'blueprint'}.yaml"


def _same(existing: str, blueprint: Blueprint) -> bool:
    """Return whether the file holds this blueprint already.

    Read and compared as data: a file written by hand can say the same in
    other words.
    """
    try:
        return yaml_util.parse_yaml(existing) == yaml_util.parse_yaml(blueprint.yaml())
    except HomeAssistantError:
        return False


def _source_url(existing: str) -> str | None:
    """Return where the blueprint in the file was imported from, if anywhere."""
    try:
        parsed = yaml_util.parse_yaml(existing)
    except HomeAssistantError:
        return None
    if not isinstance(parsed, dict) or not isinstance(
        metadata := parsed.get("blueprint"), dict
    ):
        return None
    source_url = metadata.get(CONF_SOURCE_URL)
    return str(source_url) if source_url else None


def _warnings(blueprint: Blueprint) -> dict[str, Any]:
    """Return what Home Assistant says about running it here, if anything."""
    if problems := blueprint.validate():
        return {"warnings": problems}
    return {}


@dataclass(frozen=True, slots=True)
class _Save:
    """One save, worked out and ready to write."""

    blueprint: Blueprint
    blueprints: DomainBlueprints
    #: Where in the blueprint folder of its domain.
    path: str
    file: Path

    @property
    def where(self) -> str:
        """Return the file the way a person finds it."""
        return f"blueprints/{self.blueprint.domain}/{self.path}"

    def described(self) -> dict[str, Any]:
        """Return what every answer says about it."""
        return {
            "domain": self.blueprint.domain,
            "path": self.path,
            "name": self.blueprint.name,
            **_warnings(self.blueprint),
        }


def _asked_for(hass: HomeAssistant, args: dict[str, Any]) -> _Save | ToolResult:
    """Return the save asked for, or why it cannot be."""
    if isinstance(data := _parsed(args), ToolResult):
        return data
    if isinstance(blueprint := _validated(data), ToolResult):
        return blueprint
    if (blueprints := domain_blueprints(hass, blueprint.domain)) is None:
        return error(
            f"Home Assistant has no {blueprint.domain} set up here, so there "
            "is nothing to save it for. Nothing was saved."
        )

    try:
        path = blueprint_path(args.get("path") or _default_path(blueprint))
        file = blueprint_file(blueprints, path)
    except BlueprintPathError as err:
        return error(f"{err} Nothing was saved.")
    return _Save(blueprint, blueprints, path, file)


async def _async_write(save: _Save, *, overwrite: bool) -> ToolResult | None:
    """Write it through Home Assistant's own blueprint code, or say why not.

    Saved over, Home Assistant reloads what is made from it itself.
    """
    try:
        await save.blueprints.async_add_blueprint(
            save.blueprint, save.path, allow_override=overwrite
        )
    except FileAlreadyExists:
        return error(
            f"Something saved {save.where} while Spook was checking it. "
            "Nothing was saved. Look at it again."
        )
    except OSError as err:
        return error(f"Could not write {save.where}: {err}. Nothing was saved.")
    return None


async def _async_create(save: _Save) -> ToolResult:
    """Save a blueprint where there is none yet."""
    if failed := await _async_write(save, overwrite=False):
        return failed
    return ToolResult(
        data={
            "action": "created",
            **save.described(),
            "note": (
                f"Saved as {save.where}. Nothing uses it yet: make an "
                "automation or script from it with spook__save_config and "
                "use_blueprint."
            ),
        }
    )


def _preview(
    described: dict[str, Any], source_url: str | None, token: str
) -> ToolResult:
    """Return what saving over the file would change, with its token."""
    next_step = (
        "Show the person which automations and scripts change with it. Only "
        "when they agree, call again with the same blueprint, overwrite and "
        "confirm set to this confirm token."
    )
    if source_url is not None:
        described["imported_from"] = source_url
        next_step = (
            f"The blueprint there now was imported from {source_url}: say so, "
            "as saving over it replaces what its author wrote. " + next_step
        )

    return ToolResult(
        data={
            "action": "nothing_saved",
            **described,
            "confirm": token,
            "next": next_step,
        }
    )


async def _async_save_over(
    hass: HomeAssistant, save: _Save, existing: str, args: dict[str, Any]
) -> ToolResult:
    """Refuse, preview or save over the blueprint in the file.

    What is made from it changes with it, so only with overwrite, and only
    once the person saw which ones those are.
    """
    domain = save.blueprint.domain
    used_by = users(hass, domain, save.path)
    source_url = _source_url(existing)
    if not args["overwrite"]:
        return error(
            f"There is a blueprint at {save.where} already, used by "
            f"{len(used_by)} {domain}{'' if len(used_by) == 1 else 's'}"
            + (f", imported from {source_url}" if source_url else "")
            + ". Nothing was saved. Pick another path, or, only when the "
            "person wants it replaced, call again with overwrite."
        )

    described = {**save.described(), "used_by": used_by}
    token = fingerprint([described, existing, save.blueprint.yaml()])
    if (confirm := args.get("confirm")) is None:
        return _preview(described, source_url, token)
    if confirm != token:
        return error(_NOT_WHAT_WAS_SHOWN)

    if failed := await _async_write(save, overwrite=True):
        return failed

    before = as_it_was(existing)
    if "before" in before:
        before["undo"] = (
            "To undo, save before back with spook__save_blueprint, this path, "
            "overwrite and a confirm."
        )
    return ToolResult(
        data={
            "action": "changed",
            **described,
            **before,
            "note": (
                f"Saved over {save.where}. Home Assistant reloads what is made "
                "from it, so each one in used_by runs the new version now."
            ),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save a blueprint for automations or scripts."""

    domain = DOMAIN
    name = "spook__save_blueprint"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:blueprint"
    title = "Save a blueprint"
    description = (
        "Save a blueprint for automations or scripts to the blueprints "
        "folder, validated the way Home Assistant validates one it saves. "
        "Use it when someone wants to write, create, add, save, change, edit "
        "or fix a blueprint of their own, or turn an automation into a "
        "blueprint. To import one from a URL, use the blueprint.import "
        "action, which answers with the path it saved it as; to make an automation from a blueprint, spook__save_config "
        "with use_blueprint; to delete one, spook__delete_blueprint; to turn "
        "one made from a blueprint into plain config, spook__take_control. "
        "Read the blueprints topic of spook__best_practices before writing "
        "one. Give the blueprint as YAML text, or as a mapping with each input "
        "written as '!input name'. Its domain comes from the blueprint. "
        "Without a path it goes to <author or spook>/<name>.yaml. A new file "
        "is saved right away. A file that is there already is refused "
        "unless overwrite is set, and then it takes two steps: without "
        "confirm it saves nothing, and returns the automations and scripts "
        "made from it, which change with it, and where it was imported "
        "from, with a confirm token. Show that to the person. Only after "
        "they agree, call again with confirm set to that token. Saved over, "
        "what was there comes back under before, to save back for an "
        "undo; one too big to hand back comes back as before_left_out "
        "instead, and then there is no undo but a backup. Say so before "
        "saving over a big one. A blueprint Home Assistant does not take is "
        "refused with why, and a path outside the blueprints folder too."
    )
    prompt_hint = "To write a blueprint, use spook__save_blueprint."
    # Saved over, the old file is gone but for what the answer hands back,
    # and what is made from it does something else. Saving the same again
    # changes nothing.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "yaml",
                description=(
                    "The whole blueprint as YAML text, with its blueprint "
                    "key, the inputs as !input tags."
                ),
            ): str,
            probatio.Optional(
                "blueprint",
                description=(
                    "The whole blueprint as a mapping, in place of yaml. An "
                    "input is the string '!input name'."
                ),
            ): dict,
            probatio.Optional(
                "path",
                description=(
                    "Where in blueprints/<domain>/ to save it, like "
                    "'frenck/motion_light.yaml'. Left out, it is made from "
                    "its author and name."
                ),
            ): str,
            probatio.Optional(
                "overwrite",
                description=(
                    "Save over a blueprint that is there already. Only when "
                    "the person said so."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to save over the file."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Validate and save it, or preview saving over the one there."""
        if isinstance(save := _asked_for(hass, args), ToolResult):
            return save

        # Looked at again on the confirming call, right before the write:
        # the file, or what uses it, may have changed in between.
        async with writing(hass):
            existing = await hass.async_add_executor_job(read_text, save.file)
            if existing is None:
                return await _async_create(save)

            if _same(existing, save.blueprint):
                return ToolResult(
                    data={
                        "action": "unchanged",
                        **save.described(),
                        "note": (
                            f"{save.where} holds this blueprint already. "
                            "Nothing was written."
                        ),
                    }
                )

            return await _async_save_over(hass, save, existing, args)
