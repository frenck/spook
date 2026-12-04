"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import CONF_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....config_writing import (
    KINDS,
    SAVE_ANYWAY_DESCRIPTION,
    Kind,
    async_new_findings,
    async_read,
    async_reload,
    async_stored_key,
    async_validate,
    async_write,
    domain_of,
    entity_id_of,
    kind_of,
    loaded,
    mutation_lock,
    new_key,
    put,
    stored,
    writing,
)
from ....configuration_cache import read_once
from ....const import LOGGER
from ....draft_checking import DraftError, draft_config
from ....draft_findings import refuse_findings
from ....guide import best_practices_for
from ....helper_writing import caller
from ....lint_rules import lint
from ....llm_tools import AbstractSpookTool, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_CHANGED_MEANWHILE = (
    "It changed while Spook was checking it, in the editor or by somebody "
    "else. Nothing was saved. Look at it again before saving."
)


def _without_id(config: dict[str, Any]) -> dict[str, Any]:
    """Return a configuration without its ID, which Spook picks and keeps."""
    return {key: value for key, value in config.items() if key != CONF_ID}


async def _async_existing(
    hass: HomeAssistant, kind: Kind, entity_id: str, current: Any
) -> str | ToolResult:
    """Return the ID the one to change is stored under, or why it cannot be.

    Only what the editor's file holds. Anything else is written by hand.
    """
    entity_id = entity_id.strip().lower()
    if domain_of(entity_id) != kind.domain:
        return error(f"{entity_id} is not a {kind.domain}. Nothing was saved.")
    return await async_stored_key(hass, kind, entity_id, current)


def _new(
    hass: HomeAssistant, kind: Kind, config: dict[str, Any], current: Any
) -> str | ToolResult:
    """Return the ID a new one gets, or why it cannot be made."""
    if (key := new_key(kind, config)) is None:
        return error(
            "A new script needs an alias: its ID is made from it, the way "
            "the editor does. Nothing was saved."
        )
    if stored(hass, kind, current, key) is not None or entity_id_of(hass, kind, key):
        return error(
            f"There is a {kind.domain} with the ID {key} already. Give its "
            "entity_id to change it, or pick another alias. Nothing was saved."
        )
    return key


@dataclass(frozen=True, slots=True)
class _Save:
    """One save, worked out and ready to check and write."""

    kind: Kind
    #: The ID it is stored under.
    key: str
    #: What is stored under that ID now, None for a new one.
    before: Any
    #: What it is saved as.
    config: dict[str, Any]

    @property
    def unchanged(self) -> bool:
        """Return whether the file holds this already."""
        return isinstance(self.before, dict) and _without_id(self.before) == self.config


def _asked_for(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Kind, dict[str, Any]] | ToolResult:
    """Return the kind and the configuration to save, or why not."""
    kind = kind_of(args["kind"])
    if kind.domain not in hass.config.components:
        return error(
            f"Home Assistant has no {kind.domain} set up here, so there is "
            "nothing to save it to. Nothing was saved."
        )

    try:
        return kind, _without_id(draft_config(args["config"]))
    except DraftError as err:
        return error(f"{err} Nothing was saved.")


async def _async_plan(
    hass: HomeAssistant, kind: Kind, config: dict[str, Any], args: dict[str, Any]
) -> _Save | ToolResult:
    """Return the save asked for: of the one given, or of a new one.

    Or why it cannot be saved.
    """
    if isinstance(current := await async_read(hass, kind), ToolResult):
        return current

    if "entity_id" in args:
        key = await _async_existing(hass, kind, args["entity_id"], current)
    else:
        key = _new(hass, kind, config, current)
    if isinstance(key, ToolResult):
        return key

    return _Save(kind, key, stored(hass, kind, current, key), config)


def _where_to_read(hass: HomeAssistant, save: _Save) -> str | None:
    """Return where the guide says how to write what Home Assistant refused.

    Home Assistant says where it stopped reading, not how to write it. Where
    a rule of the linter is about that, the guide says how.

    This is extra on top of the refusal, and it reads a draft Home Assistant
    just refused, so anything can be in it. A linter that trips over that
    must not cost the assistant the refusal itself.
    """
    try:
        with read_once():
            broken = lint(hass, save.kind.domain, save.config)
        return best_practices_for(rule for rule, _ in broken)
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.exception(
            "Spook could not look up advice for the %s Home Assistant refused; "
            "the refusal was returned without it. Please report this issue "
            "at https://github.com/frenck/spook/issues",
            save.kind.domain,
        )
        return None


async def _async_checked(
    hass: HomeAssistant, save: _Save, *, save_anyway: bool
) -> dict[str, list[Any]] | ToolResult:
    """Return what Spook's check found, to save anyway, or why not to save.

    Home Assistant's own validation first, the one the editor runs: what
    it does not take, Spook does not need to look at.
    """
    kind = save.kind
    if (invalid := await async_validate(hass, kind, save.key, save.config)) is not None:
        message = (
            f"Home Assistant does not take this {kind.domain}: {invalid}. "
            "Nothing was saved."
        )

        if read := _where_to_read(hass, save):
            message += f" {read}"
        return error(message)

    findings = await async_new_findings(hass, kind, save.key, save.before, save.config)
    if isinstance(findings, ToolResult):
        return findings
    if findings and not save_anyway:
        return refuse_findings(findings)
    return findings


async def _async_save(hass: HomeAssistant, save: _Save) -> ToolResult | None:
    """Write it to the file, unless it changed since it was read.

    Read once more right before the write: the checks waited, and the
    editor can have saved this one meanwhile. Under the editor's own lock,
    so a save in the editor cannot land between this read and the write.
    """
    kind = save.kind
    async with mutation_lock(hass, kind):
        if isinstance(current := await async_read(hass, kind), ToolResult):
            return current
        if stored(hass, kind, current, save.key) != save.before:
            return error(_CHANGED_MEANWHILE)

        put(hass, kind, current, save.key, save.config)
        try:
            await async_write(hass, kind, current)
        except (HomeAssistantError, OSError) as err:
            return error(f"Could not write {kind.file}: {err}. Nothing was saved.")
    return None


async def _async_reloaded(
    hass: HomeAssistant, save: _Save, llm_context: LLMContext
) -> dict[str, Any]:
    """Reload it, and return whether it loaded, or why not."""
    try:
        await async_reload(hass, save.kind, save.key, caller(llm_context))
    except HomeAssistantError as err:
        return {"loaded": False, "load_error": f"The reload failed: {err}"}
    return loaded(hass, save.kind, save.key)


async def _async_unchanged(
    hass: HomeAssistant, save: _Save, llm_context: LLMContext
) -> ToolResult:
    """Return the answer for a save of what the file holds already."""
    answer = {
        "action": "unchanged",
        "kind": save.kind.domain,
        "id": save.key,
        **await _async_reloaded(hass, save, llm_context),
    }
    answer["note"] = (
        f"The {save.kind.domain} is like this in {save.kind.file} already, so "
        "nothing was written. It was reloaded, and "
        + (
            "runs like this now."
            if answer["loaded"]
            else "did not load: see load_error."
        )
    )
    return ToolResult(data=answer)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save one automation, script or scene, the way the editor does."""

    domain = DOMAIN
    name = "spook__save_config"
    title = "Save an automation, script or scene"
    description = (
        "Make a new automation, script or scene, or change one made in the "
        "UI, through the same code the editor saves with: Home Assistant "
        "validates it, writes it to automations.yaml, scripts.yaml or "
        "scenes.yaml, and reloads it. Give the whole configuration: it "
        "replaces the old one. Leave entity_id out to make a new one. It is "
        "checked the way Spook's repairs check it first: one naming "
        "something that does not exist is not saved, and what was found "
        "comes back. What Home Assistant does not take is not saved either, "
        "and where a rule of spook__check_draft says why, the error names "
        "the topic of spook__best_practices to read. After saving, says "
        "whether it loaded, or why not. One "
        "written by hand in YAML elsewhere is refused, with where it is. "
        "Its entity ID never changes."
    )
    prompt_hint = (
        "Use spook__save_config to make or change an automation, script or scene."
    )
    # A change replaces the whole configuration: what the caller left out
    # of it is gone. Making a new one twice makes two.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("kind", description="What to save."): probatio.In(KINDS),
            probatio.Required(
                "config",
                description=(
                    "The whole automation, script or scene, as the JSON object "
                    "the editor saves, like {'alias': 'Wake up', 'triggers': "
                    "[...], 'actions': [...]}. Its ID is Spook's to pick and "
                    "keep: an 'id' in here is left out."
                ),
            ): dict,
            probatio.Optional(
                "entity_id",
                description=(
                    "The one to change, like 'automation.wake_up'. Leave it "
                    "out to make a new one."
                ),
            ): str,
            probatio.Optional(
                "save_anyway", description=SAVE_ANYWAY_DESCRIPTION, default=False
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Validate, check and save, then reload and see whether it loaded."""
        if isinstance(asked_for := _asked_for(hass, args), ToolResult):
            return asked_for
        kind, config = asked_for

        async with writing(hass):
            if isinstance(
                save := await _async_plan(hass, kind, config, args), ToolResult
            ):
                return save

            # Nothing to write, but what runs may still be an older version:
            # a reload that failed after the last save leaves it behind.
            # Reloaded, so what runs is what is stored.
            if save.unchanged:
                return await _async_unchanged(hass, save, llm_context)

            findings = await _async_checked(hass, save, save_anyway=args["save_anyway"])
            if isinstance(findings, ToolResult):
                return findings

            if (failed := await _async_save(hass, save)) is not None:
                return failed

        action = "created" if save.before is None else "changed"
        answer: dict[str, Any] = {
            "action": action,
            "kind": kind.domain,
            "id": save.key,
            **await _async_reloaded(hass, save, llm_context),
        }

        name = answer.get("entity_id", save.key)
        answer["note"] = f"The {kind.domain} {name} was {action} in {kind.file}" + (
            " and loaded."
            if answer["loaded"]
            else ", but did not load: see load_error."
        )
        answer["note"] += " Nothing else changed."
        if findings:
            answer["found"] = findings
            answer["note"] += (
                " Saved anyway, naming what does not exist: Spook reports it "
                "as a repair."
            )
        return ToolResult(data=answer)
