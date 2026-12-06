"""Spook - Your homie. What the tools that write blueprints share.

Blueprints live in `blueprints/<domain>/` in the configuration folder, one
file each. Home Assistant's blueprint integration reads, writes and deletes
them through `DomainBlueprints`, one for automations and one for scripts.
These tools go through it too, so a file looks the way the editor's import
leaves it, and the automations and scripts made from it are reloaded the
way Home Assistant reloads them.
"""

from __future__ import annotations

import os
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.blueprint import DOMAIN as BLUEPRINT_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.helpers.entity_component import DATA_INSTANCES

if TYPE_CHECKING:
    from homeassistant.components.blueprint import DomainBlueprints
    from homeassistant.core import HomeAssistant

KINDS: Final = (AUTOMATION_DOMAIN, SCRIPT_DOMAIN)

# Past this, a blueprint as it was is not handed back to save again: the
# same cap the tools that save automations hand one back by.
_BEFORE_CHARACTERS: Final = 20_000


class BlueprintPathError(ValueError):
    """A path that is not a blueprint file in the blueprint folder."""


def domain_blueprints(hass: HomeAssistant, domain: str) -> DomainBlueprints | None:
    """Return the blueprints of automations or scripts, None if not set up."""
    blueprints: dict[str, DomainBlueprints] = hass.data.get(BLUEPRINT_DOMAIN, {})
    return blueprints.get(domain)


def blueprint_path(path: str) -> str:
    """Return a blueprint path the way Home Assistant keeps it, or raise.

    Relative to the folder of its domain, with forward slashes and ending in
    `.yaml`, like `frenck/motion_light.yaml`. The same check Home Assistant
    makes before it reads or writes one: after normalizing, it has to be in
    the folder. Links are not resolved, so one linked in from elsewhere is
    still taken, like Home Assistant takes it.
    """
    path = path.strip().replace("\\", "/")
    if not path.endswith(".yaml"):
        path = f"{path}.yaml"

    pure = PurePosixPath(path)
    if pure.is_absolute() or ".." in pure.parts or pure.name == ".yaml":
        msg = (
            f"{path} is not a path in the blueprint folder. Give one like "
            "'spook/motion_light.yaml', relative to blueprints/<domain>/."
        )
        raise BlueprintPathError(msg)
    return str(pure)


def blueprint_file(blueprints: DomainBlueprints, path: str) -> Path:
    """Return the file of a blueprint path, checked to be in its folder.

    The way `DomainBlueprints` finds it: joined to the folder, normalized
    without resolving links, and refused when that is outside the folder.
    """
    folder = Path(os.path.normpath(blueprints.blueprint_folder))
    file = Path(os.path.normpath(folder / path))
    if file == folder or not file.is_relative_to(folder):
        msg = f"{path} is not in the blueprint folder."
        raise BlueprintPathError(msg)
    return file


def read_text(file: Path) -> str | None:
    """Return what the file holds, None if there is no such file.

    Does I/O: run it in the executor.
    """
    try:
        return file.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None


def users(hass: HomeAssistant, domain: str, path: str) -> list[dict[str, str]]:
    """Return the automations or scripts made from this blueprint.

    What Home Assistant itself asks before it deletes one: the ones loaded
    now. Each with its name, so the person knows which one it is. Unlike
    Home Assistant, which compares the path as written, by the file it
    opens for them: `./frenck/a.yaml`, or the whole path of the file, is
    the file of `frenck/a.yaml` too. Those say how they write it.
    """
    component = hass.data.get(DATA_INSTANCES, {}).get(domain)
    if component is None or (blueprints := domain_blueprints(hass, domain)) is None:
        return []

    wanted = blueprint_file(blueprints, path)
    named: list[dict[str, str]] = []
    for entity in sorted(component.entities, key=lambda entity: entity.entity_id):
        if (written := entity.referenced_blueprint) is None:
            continue

        # Resolved the way Home Assistant resolves it to load it. One that
        # resolves outside the folder is never this file. One that does not
        # load but points at it counts, the way Home Assistant counts one
        # that failed to load: it needs the blueprint to be fixed.
        try:
            if blueprint_file(blueprints, written) != wanted:
                continue
        except BlueprintPathError:
            continue

        user = {"entity_id": entity.entity_id}
        if (state := hass.states.get(entity.entity_id)) is not None:
            user["name"] = state.name
        if written != path:
            user["written_as"] = written
        named.append(user)
    return named


def as_it_was(text: str) -> dict[str, str]:
    """Return a blueprint file as it was, for an assistant to save back."""
    if len(text) <= _BEFORE_CHARACTERS:
        return {"before": text}
    return {
        "before_left_out": (
            f"It was {len(text)} characters, too big to hand back whole. A "
            "backup of Home Assistant made before holds it, if there is one."
        )
    }
