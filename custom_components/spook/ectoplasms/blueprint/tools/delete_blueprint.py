"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.blueprint import DOMAIN
from homeassistant.components.blueprint.const import CONF_BLUEPRINT, CONF_SOURCE_URL
from homeassistant.components.blueprint.errors import BlueprintInUse
from homeassistant.const import CONF_NAME
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult
from homeassistant.util import yaml as yaml_util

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
    "The blueprint is not what the preview with this confirm token showed: "
    "its file changed since, or the token is of another preview. Nothing "
    "was deleted. Call again without confirm, show the person that preview, "
    "and confirm with its token."
)


def _in_use(domain: str, path: str, used_by: list[dict[str, str]]) -> ToolResult:
    """Return why a blueprint something is made from stays, and what uses it."""
    names = ", ".join(
        f"{user['entity_id']} (written as {user['written_as']})"
        if "written_as" in user
        else user["entity_id"]
        for user in used_by
    )
    return error(
        f"blueprints/{domain}/{path} is in use, by {names}. Home Assistant "
        "does not delete a blueprint that is in use, and neither does Spook. "
        "Nothing was deleted. Delete those first with spook__delete_config, "
        "or make them plain config with spook__take_control."
    )


def _asked_for(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[DomainBlueprints, str, Path] | ToolResult:
    """Return the blueprints of the domain, the path and its file, or why not."""
    domain: str = args["domain"]
    if (blueprints := domain_blueprints(hass, domain)) is None:
        return error(
            f"Home Assistant has no {domain} set up here. Nothing was deleted."
        )

    try:
        path = blueprint_path(args["path"])
        file = blueprint_file(blueprints, path)
    except BlueprintPathError as err:
        return error(f"{err} Nothing was deleted.")
    return blueprints, path, file


def _described(domain: str, path: str, existing: str) -> dict[str, Any]:
    """Return which blueprint this is: its name, and where it came from.

    Read from the file as it is now, not from what Home Assistant loaded
    before: the person may have edited it since. One that does not read is
    still a file to delete.
    """
    described: dict[str, Any] = {"domain": domain, "path": path}
    try:
        parsed = yaml_util.parse_yaml(existing)
    except HomeAssistantError:
        return described
    if not isinstance(parsed, dict) or not isinstance(
        metadata := parsed.get(CONF_BLUEPRINT), dict
    ):
        return described

    if name := metadata.get(CONF_NAME):
        described["name"] = str(name)
    if source_url := metadata.get(CONF_SOURCE_URL):
        described["imported_from"] = str(source_url)
    return described


async def _async_delete(
    hass: HomeAssistant,
    blueprints: DomainBlueprints,
    path: str,
    existing: str,
    described: dict[str, Any],
) -> ToolResult:
    """Delete it through Home Assistant, and hand back what it was."""
    domain = blueprints.domain
    try:
        await blueprints.async_remove_blueprint(path)
    except BlueprintInUse:
        return _in_use(domain, path, users(hass, domain, path))
    except OSError as err:
        return error(
            f"Could not delete blueprints/{domain}/{path}: {err}. Nothing was deleted."
        )

    before = as_it_was(existing)
    if "before" in before:
        before["undo"] = (
            "To undo, save before with spook__save_blueprint and this path."
        )
    return ToolResult(
        data={
            "action": "deleted",
            **described,
            **before,
            "note": (
                f"blueprints/{domain}/{path} was deleted. Nothing was made "
                "from it, so nothing else changed."
            ),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Delete a blueprint nothing is made from, after a preview."""

    domain = DOMAIN
    name = "spook__delete_blueprint"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:blueprint"
    title = "Delete a blueprint"
    description = (
        "Delete a blueprint for automations or scripts from the blueprints "
        "folder, the way Home Assistant deletes one. Use it when someone "
        "wants to delete, remove or clean up a blueprint they no longer "
        "use. For an automation or script, use spook__delete_config; to "
        "list the blueprints, blueprint__list_blueprints. It refuses while "
        "any automation or script is made from it, naming them, like Home "
        "Assistant does. Two steps: without confirm it deletes nothing, and "
        "returns the blueprint's name and where it was imported from, with "
        "a confirm token. Show that to the person. Only after they agree, "
        "call again with confirm set to that token. It refuses when the "
        "file changed since. Once deleted, the file comes back under before, "
        "to save again with spook__save_blueprint for an undo."
    )
    # A deleted blueprint does not come back but for what the answer holds.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "domain", description="What the blueprint is for."
            ): probatio.In(KINDS),
            probatio.Required(
                "path",
                description=(
                    "The blueprint, as blueprint__list_blueprints lists it, "
                    "like 'frenck/motion_light.yaml'."
                ),
            ): str,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to delete it. Left out, it only previews."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Refuse one in use, preview the delete, or delete when confirmed."""
        if isinstance(asked_for := _asked_for(hass, args), ToolResult):
            return asked_for
        blueprints, path, file = asked_for
        domain = blueprints.domain

        # Looked at again on the confirming call, right before the delete:
        # the file may have changed, or something may use it now.
        async with writing(hass):
            existing = await hass.async_add_executor_job(read_text, file)
            if existing is None:
                return error(
                    f"There is no blueprint at blueprints/{domain}/{path}. "
                    "blueprint__list_blueprints lists the ones there are. "
                    "Nothing was deleted."
                )

            if used_by := users(hass, domain, path):
                return _in_use(domain, path, used_by)

            described = _described(domain, path, existing)
            token = fingerprint([described, existing])
            if (confirm := args.get("confirm")) is None:
                return ToolResult(
                    data={
                        "action": "nothing_deleted",
                        **described,
                        "used_by": [],
                        "confirm": token,
                        "next": (
                            "Nothing is made from it. Show the person which "
                            "blueprint this is. Only when they agree, call "
                            "again with confirm set to this confirm token."
                        ),
                    }
                )
            if confirm != token:
                return error(_NOT_WHAT_WAS_SHOWN)

            return await _async_delete(hass, blueprints, path, existing, described)
