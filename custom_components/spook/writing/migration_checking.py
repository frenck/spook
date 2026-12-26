"""Spook - Your homie. The linter's rules over everything saved.

Read the way the repairs read it: automations and scripts from what Home
Assistant keeps of their configuration, scenes from what they set, and
dashboards as they load. What is found is reported with where it is, and
changed nowhere: a fix goes through the editor, or for one written in YAML,
through the YAML.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from homeassistant.components import automation, lovelace, script
from homeassistant.components.lovelace.const import MODE_YAML
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ..base.configuration_cache import read_once, reading_for
from ..ectoplasms.lovelace.dashboards import async_dashboard_configs
from ..references.extraction import config_to_judge
from ..repairs import INSPECTION_YIELD_INTERVAL
from .lint_rules import RULES, Family, LintKind, Rule, lint

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.core import HomeAssistant

# Where Home Assistant keeps its scenes, the ones from YAML and the editor.
_SCENES = "homeassistant_scene"

MIGRATION_KINDS: tuple[LintKind, ...] = ("automation", "script", "scene", "dashboard")


@dataclass(frozen=True, slots=True)
class Saved:
    """One saved configuration, and what to call it by."""

    kind: LintKind
    id: str
    name: str
    config: dict[str, Any]
    # Written in YAML without an ID: no editor can change it, only the YAML.
    yaml: bool = False
    # Made from a blueprint: what is found is the blueprint's to fix.
    blueprint: str | None = None
    # The automation or script it belongs to, to keep what is read from it
    # with, the way the repairs keep it. None for one put together here.
    owner: Any = None


@dataclass(slots=True)
class MigrationCheck:
    """What the rules found in everything saved, and what they looked at."""

    findings: list[dict[str, Any]] = field(default_factory=list)
    checked: dict[str, int] = field(default_factory=dict)
    unreadable: list[str] = field(default_factory=list)


async def _async_automations_and_scripts(hass: HomeAssistant) -> AsyncIterator[Saved]:
    """Yield every automation and script, as Home Assistant keeps it."""
    instances = hass.data.get(DATA_INSTANCES, {})

    for domain in (automation.DOMAIN, script.DOMAIN):
        if (component := instances.get(domain)) is None:
            continue

        # A snapshot, like the repairs take: a reload during a pause changes
        # the collection.
        for index, entity in enumerate(list(component.entities)):
            if index and index % INSPECTION_YIELD_INTERVAL == 0:
                await asyncio.sleep(0)

            # One that failed to load has nothing kept: Home Assistant
            # reports that one itself.
            if not isinstance(config := getattr(entity, "raw_config", None), dict):
                continue

            yield Saved(
                kind=domain,
                id=entity.entity_id,
                name=entity.name or entity.entity_id,
                config=config,
                # A script always has an ID, its key, whether the editor can
                # change it or not. So only an automation tells.
                yaml=domain == automation.DOMAIN and entity.unique_id is None,
                blueprint=getattr(entity, "referenced_blueprint", None),
                owner=entity,
            )


def scene_settings(scene: Any) -> dict[str, Any]:
    """Return what a scene sets, the way the scene editor writes it."""
    return {
        "entities": {
            entity_id: {**state.attributes, "state": state.state}
            for entity_id, state in scene.scene_config.states.items()
        }
    }


def _scenes(hass: HomeAssistant) -> list[Saved]:
    """Return every scene, with what it sets as the scene editor writes it."""
    if (scenes := hass.data.get(_SCENES)) is None:
        return []

    return [
        Saved(
            kind="scene",
            id=entity.entity_id,
            name=entity.name or entity.entity_id,
            config=scene_settings(entity),
            yaml=entity.unique_id is None,
        )
        for entity in list(scenes.entities.values())
    ]


async def _async_dashboards(
    hass: HomeAssistant, unreadable: set[str]
) -> AsyncIterator[Saved]:
    """Yield every dashboard that has a configuration."""
    if (lovelace_data := hass.data.get(lovelace.DOMAIN)) is None:
        return

    async for dashboard, url_path, config in async_dashboard_configs(
        lovelace_data.dashboards, unreadable=unreadable
    ):
        if not isinstance(config, dict):
            continue

        # The default dashboard has no item of its own, so no title either.
        title = (dashboard.config or {}).get("title")
        yield Saved(
            kind="dashboard",
            id=url_path,
            name=title or url_path,
            config=config,
            yaml=dashboard.mode == MODE_YAML,
        )


async def _async_saved(
    hass: HomeAssistant, kinds: tuple[LintKind, ...], unreadable: set[str]
) -> AsyncIterator[Saved]:
    """Yield every saved configuration of the kinds asked for."""
    if "automation" in kinds or "script" in kinds:
        async for saved in _async_automations_and_scripts(hass):
            if saved.kind in kinds:
                yield saved

    if "scene" in kinds:
        for saved in _scenes(hass):
            yield saved

    if "dashboard" in kinds:
        async for saved in _async_dashboards(hass, unreadable):
            yield saved


# What everything saved is held to when nobody says which rules: what is
# wrong or outdated. Advice is for whoever asks for it by name. In a house
# of hundreds of automations it would bury the rest, and what reads these
# findings to say what needs doing has no place for "works, but".
WITHOUT_ADVICE: tuple[Rule, ...] = tuple(
    rule for rule in RULES if rule.family is not Family.ADVICE
)


async def async_migration_check(
    hass: HomeAssistant,
    kinds: tuple[LintKind, ...] = MIGRATION_KINDS,
    rules: tuple[Rule, ...] = WITHOUT_ADVICE,
) -> MigrationCheck:
    """Return what the rules find in everything saved of these kinds.

    A rule that cannot see what it looks for in a saved configuration is
    skipped: it would only ever say everything is fine. So is advice on one
    a blueprint made: that is for the blueprint's author, who is not here.
    """
    rules = tuple(rule for rule in rules if rule.seen_when_saved)
    without_advice = tuple(rule for rule in rules if rule.family is not Family.ADVICE)
    result = MigrationCheck()
    unreadable: set[str] = set()

    async for saved in _async_saved(hass, kinds, unreadable):
        result.checked[saved.kind] = result.checked.get(saved.kind, 0) + 1

        # Kept with its automation or script, or not kept at all: a scene
        # is put together here, and a dashboard is read again next time.
        # What a blueprint switches off with a template is left out, the way
        # the repairs leave it out: those steps never run.
        with reading_for(saved.owner) if saved.owner is not None else read_once():
            config = config_to_judge(saved.owner, saved.config)
            found = lint(
                hass, saved.kind, config, without_advice if saved.blueprint else rules
            )

        for rule, hit in found:
            row: dict[str, Any] = {
                "kind": saved.kind,
                "id": saved.id,
                "name": saved.name,
                "rule": rule.id,
                "where": hit.where,
                "found": hit.found,
            }
            if saved.yaml:
                row["yaml"] = True
            if saved.blueprint:
                row["blueprint"] = saved.blueprint
            result.findings.append(row)

    result.unreadable = sorted(unreadable)
    return result
