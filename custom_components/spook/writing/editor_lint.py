"""Place Spook lint findings on the fields of a managed YAML draft."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from ..base.configuration_cache import read_once
from .lint_rules import RULES, Family, lint

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .lint_rules import Hit, LintKind

# Advice belongs in an explicit style review, not the editor's Problems list.
_RULES: Final = tuple(rule for rule in RULES if rule.family is not Family.ADVICE)
_FIELD: Final = {
    "trigger_platform": "platform",
    "service_renamed": "service",
    "numeric_state_never": "above",
    "response_not_given": "response_variable",
    "wait_without_timeout": "continue_on_timeout",
}


def _field(code: str, hit: Hit) -> str | None:
    """Narrow a finding on a step to the field that a quick fix can change."""
    if code == "template_keys":
        return hit.found.partition(" ")[0]
    if code == "dashboard_call_service":
        return hit.found.partition(":")[0]
    if code == "light_mireds":
        return hit.found
    return _FIELD.get(code)


def _path(config: dict[str, Any], code: str, hit: Hit) -> list[str | int] | None:
    """Follow a lint location like actions[0].then[1] in the original draft."""
    path: list[str | int] = []
    node: Any = config
    rest = hit.where
    while rest:
        if isinstance(node, dict):
            if path:
                rest = rest.removeprefix(".")
            # A user-defined key can itself contain a dot or a list index.
            # Only follow the path when exactly one key can start it.
            keys = [
                key
                for key in node
                if rest == key or rest.startswith((key + ".", key + "["))
            ]
            if len(keys) != 1 or not keys[0]:
                return None
            key = keys[0]
            path.append(key)
            node = node[key]
            rest = rest[len(key) :]
        elif isinstance(node, list):
            match = re.match(r"\[(\d+)\]", rest)
            if not match or (index := int(match[1])) >= len(node):
                return None
            path.append(index)
            node = node[index]
            rest = rest[match.end() :]
        else:
            return None

    field = _field(code, hit)
    if field and isinstance(node, dict) and field in node:
        path.append(field)
    return path or None


def editor_lint(
    hass: HomeAssistant, kind: LintKind, config: dict[str, Any]
) -> list[dict[str, Any]]:
    """Check a transient draft and report findings with resolvable source locations."""
    with read_once():
        found = lint(hass, kind, config, _RULES)
    return [
        {
            "path": path,
            "message": rule.says,
            "severity": "info" if rule.family is Family.RENAMED else "warning",
            "code": rule.id,
        }
        for rule, hit in found
        if (path := _path(config, rule.id, hit)) is not None
    ]
