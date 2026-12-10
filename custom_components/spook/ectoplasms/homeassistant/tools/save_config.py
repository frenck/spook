"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....base.configuration_cache import read_once
from ....const import LOGGER
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....ui_helpers.writing import caller
from ....writing.config_writing import (
    KINDS,
    SAVE_ANYWAY_DESCRIPTION,
    Kind,
    as_it_was,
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
    without_id,
    writing,
)
from ....writing.draft_checking import DraftError, draft_config
from ....writing.draft_findings import refuse_findings
from ....writing.guide import best_practices_for
from ....writing.lint_rules import Family, Hit, Rule, lint, lint_rows
from ..icon_and_category import Dressing, DressingError, dress, dressing_for

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# What the linter found is handed back the worst first, this many of it,
# and the rest counted: spook__check_draft lists them all.
_LINT_SHOWN: Final = 10

_CHANGED_MEANWHILE = (
    "It changed while Spook was checking it, in the editor or by somebody "
    "else. Nothing was saved. Look at it again before saving."
)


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
        return isinstance(self.before, dict) and without_id(self.before) == self.config


def _asked_for(
    hass: HomeAssistant, args: dict[str, Any]
) -> tuple[Kind, dict[str, Any], Dressing] | ToolResult:
    """Return the kind, the configuration to save and its icon and category.

    Or why not.
    """
    kind = kind_of(args["kind"])
    if kind.domain not in hass.config.components:
        return error(
            f"Home Assistant has no {kind.domain} set up here, so there is "
            "nothing to save it to. Nothing was saved."
        )

    try:
        config = without_id(draft_config(args["config"]))
    except DraftError as err:
        return error(f"{err} Nothing was saved.")

    try:
        dressing = dressing_for(hass, kind.domain, config, args)
    except DressingError as err:
        return error(str(err))
    return kind, config, dressing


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


type _Linted = list[tuple[Rule, Hit]]


def _lint(hass: HomeAssistant, save: _Save) -> _Linted | None:
    """Return what the linter finds in how it is written, None if it tripped.

    The same rules spook__check_draft holds a draft to. Before anything
    validates it: Home Assistant's validation rewrites an old `service` to
    `action` in place, and then the linter would never see it.

    What it finds informs, it never holds a save back. It reads a draft
    nobody checked yet, so anything can be in it, and a linter that trips
    over that must not cost the assistant the save, or the refusal.
    """
    try:
        with read_once():
            return lint(hass, save.kind.domain, save.config)
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.exception(
            "Spook could not lint the %s it was asked to save; it was handled "
            "without the linter. Please report this issue at "
            "https://github.com/frenck/spook/issues",
            save.kind.domain,
        )
        return None


def _lint_answer(linted: _Linted | None) -> dict[str, Any]:
    """Return what the linter found the way a save hands it back.

    Within the token budget: counted by family, and the worst of it in
    full. Where the guide says how to write it, `next` names the topic.
    """
    if linted is None:
        return {
            "lint_error": (
                "Spook's linter could not read this, so it was not linted. "
                "Home Assistant's log says why."
            )
        }
    if not linted:
        return {}

    families = list(Family)
    worst_first = sorted(linted, key=lambda found: families.index(found[0].family))
    shown = worst_first[:_LINT_SHOWN]
    answer: dict[str, Any] = {
        "lint_counts": {
            family.value: count
            for family in Family
            if (count := sum(rule.family is family for rule, _ in linted))
        },
        **lint_rows(shown),
    }

    next_steps: list[str] = []
    if read := best_practices_for(rule for rule, _ in linted):
        next_steps.append(read)
    if len(shown) < len(linted):
        next_steps.append(
            f"This shows {len(shown)} of {len(linted)}: spook__check_draft "
            "with the same configuration lists them all."
        )

    if next_steps:
        answer["next"] = " ".join(next_steps)
    return answer


def _lint_note(linted: _Linted | None) -> str:
    """Return what the note says about what the linter found, if anything."""
    if not linted:
        return ""
    if any(rule.family is not Family.ADVICE for rule, _ in linted):
        return " The linter found something to fix in how it is written: see lint."
    return " The linter has advice on how it is written: see lint."


def _with_note_hint(answer: dict[str, Any]) -> None:
    """Add to next: offer to write down why it changed.

    The configuration says what it does, not why, and the next conversation
    only has the configuration. Offered, never written unasked: a note is
    for the person to want. Only on one Home Assistant set up: a note goes
    on its entity.
    """
    if (entity_id := answer.get("entity_id")) is None:
        return

    hint = (
        "If the person said why they wanted this, offer to write that down "
        f"on {entity_id} with spook__add_note, so a later conversation knows."
    )
    answer["next"] = f"{answer['next']} {hint}" if "next" in answer else hint


def _undo(save: _Save) -> dict[str, Any]:
    """Return what was there before, and how a following turn undoes the save."""
    if save.before is None:
        return {
            "before": None,
            "undo": "It is new, so nothing was there before. To undo, delete it "
            "with spook__delete_config.",
        }

    before = as_it_was(save.before)
    if "before" in before:
        before["undo"] = (
            "To undo, save before back with spook__save_config and this entity_id."
        )
    return before


async def _async_checked(
    hass: HomeAssistant, save: _Save, linted: _Linted | None, *, save_anyway: bool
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

        # Home Assistant says where it stopped reading, not how to write it.
        # Where a rule of the linter is about that, the guide says how.
        if linted and (read := best_practices_for(rule for rule, _ in linted)):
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
    hass: HomeAssistant, save: _Save, llm_context: LLMContext, dressing: Dressing
) -> dict[str, Any]:
    """Reload it, and return whether it loaded, or why not.

    Then give its entity the icon and category asked for: only once it is
    loaded is there one, for a new one.
    """
    try:
        await async_reload(
            hass, save.kind, save.key, caller(llm_context), saved=save.config
        )
    except HomeAssistantError as err:
        answer: dict[str, Any] = {
            "loaded": False,
            "load_error": f"The reload failed: {err}",
        }
    else:
        answer = loaded(hass, save.kind, save.key)

    entity_id = entity_id_of(hass, save.kind, save.key)
    return {**answer, **dress(hass, save.kind.domain, entity_id, dressing)}


async def _async_unchanged(
    hass: HomeAssistant, save: _Save, llm_context: LLMContext, dressing: Dressing
) -> ToolResult:
    """Return the answer for a save of what the file holds already.

    Linted all the same: what the file holds can be written the old way,
    and handing it in again is no reason to keep quiet about that. Nothing
    to undo, as nothing was written.
    """
    linted = _lint(hass, save)
    answer = {
        "action": "unchanged",
        "kind": save.kind.domain,
        "id": save.key,
        **await _async_reloaded(hass, save, llm_context, dressing),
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
    answer["note"] += _lint_note(linted)
    answer.update(_lint_answer(linted))
    return ToolResult(data=answer)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Save one automation, script or scene, the way the editor does."""

    domain = DOMAIN
    name = "spook__save_config"
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:robot-outline"
    title = "Save an automation, script or scene"
    description = (
        "Make a new automation, script or scene, or change one made in the "
        "UI, through the same code the editor saves with: Home Assistant "
        "validates it, writes it to automations.yaml, scripts.yaml or "
        "scenes.yaml, and reloads it. Use it when someone wants to create, "
        "add, write, edit, change, fix or update an automation, script or "
        "scene. For a helper, use spook__create_helper or "
        "spook__update_helper; for a dashboard card, "
        "spook__save_card. Give the whole configuration: it replaces the old "
        "one. Format every template you wrote or changed in it with "
        "spook__format_template first. Leave entity_id out to make a new one. It is checked the way "
        "spook__check_draft checks a draft, so there is no need to check it "
        "first. One naming something that does not exist is not saved, and "
        "what was found comes back. What Home Assistant does not take is not "
        "saved either, and where a rule of the linter says why, the error "
        "names the topic of spook__best_practices to read. How it is written "
        "never holds a save back: what the linter found comes back under "
        "lint, the worst first, with next naming the topic to read. After "
        "saving, says whether it loaded, or why not, and returns what was "
        "there before under before, to save back for an undo. One written by "
        "hand in YAML elsewhere is refused, with where it is. Its entity ID "
        "never changes. Give a new one an icon and a category: a script or "
        "scene keeps its icon in its configuration, an automation has none "
        "there, so its icon is set on its entity once it loads, also when "
        "written in its config. The category has to be on that page already. "
        "What was set, and where, comes back under icon and category."
    )
    prompt_hint = (
        "Use spook__save_config to make or change an automation, script or "
        "scene, with an icon and a category for a new one. It checks and "
        "lints what it saves: read what it reports back."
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
                "icon",
                description=(
                    "The icon to show it with, like 'mdi:water-alert'. Find "
                    "one with spook__search_icons."
                ),
            ): str,
            probatio.Optional(
                "category",
                description=(
                    "The category on the automations, scripts or scenes page, "
                    "by name or ID. It has to be there: spook__list_categories "
                    "lists them, spook__set_category with create makes one."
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
        kind, config, dressing = asked_for

        async with writing(hass):
            if isinstance(
                save := await _async_plan(hass, kind, config, args), ToolResult
            ):
                return save

            # Nothing to write, but what runs may still be an older version:
            # a reload that failed after the last save leaves it behind.
            # Reloaded, so what runs is what is stored.
            if save.unchanged:
                return await _async_unchanged(hass, save, llm_context, dressing)

            linted = _lint(hass, save)
            findings = await _async_checked(
                hass, save, linted, save_anyway=args["save_anyway"]
            )
            if isinstance(findings, ToolResult):
                return findings

            if (failed := await _async_save(hass, save)) is not None:
                return failed

        action = "created" if save.before is None else "changed"
        answer: dict[str, Any] = {
            "action": action,
            "kind": kind.domain,
            "id": save.key,
            **await _async_reloaded(hass, save, llm_context, dressing),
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
        answer["note"] += _lint_note(linted)
        answer.update(_lint_answer(linted))
        _with_note_hint(answer)
        answer.update(_undo(save))
        return ToolResult(data=answer)
