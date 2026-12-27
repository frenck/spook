"""What Spook's panel shows as ignored, for the editor to leave alone too.

The panel's list is the list. Nothing is remembered here: every answer is
read from the issues, the snoozes, the rules and the exclusions, and every
change is made on the issue, the way the panel makes it.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from ....base.settings import async_get_settings
from ....const import DOMAIN
from ....issues.exclusions import async_get_exclusions, async_get_issue_owners
from ....issues.ignoring import (
    IgnoreError,
    async_change_ignored,
    async_get_repair_snoozes,
    async_issue_to_ignore,
    async_visible_issue,
)
from ....writing.config_writing import ConfigConflictError
from ..repair_issues import is_ignored
from ..rules import rule_of_issue

if TYPE_CHECKING:
    from collections.abc import Container, Mapping

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from ....issues.exclusions import IssueOwner

# How the rules about each kind of document start.
_RULES_OF: Final = {
    "automation": "automation",
    "script": "script",
    "dashboard": "lovelace",
}

KINDS: Final = tuple(_RULES_OF)

# What the editor warns about, and the end of the rule that says the same. Only
# where both mean the same and name it the same.
_SAYS_THE_SAME: Final = {
    "entity": "unknown_entity_references",
    "device": "unknown_device_references",
    "area": "unknown_area_references",
    "floor": "unknown_floor_references",
    "label": "unknown_label_references",
    "action": "unknown_service_references",
    "state": "unknown_state_references",
    "attribute": "unknown_attribute_references",
    "trigger_id": "unknown_trigger_id_references",
}

# By the rule, the kind of document it is about and what it finds missing. A
# rule Spook does not have, like one about trigger IDs on a dashboard, never
# comes up.
_RULES: Final[Mapping[str, tuple[str, str]]] = {
    f"{start}_{end}": (kind, finds)
    for kind, start in _RULES_OF.items()
    for finds, end in _SAYS_THE_SAME.items()
}


@callback
def async_ignored(
    hass: HomeAssistant, rule_ids: Container[str], items: list[dict[str, str]]
) -> dict[str, Any]:
    """Return what is ignored of these items, and what Spook leaves out.

    What Spook finds missing in an item comes along whole, ignored or not:
    an ignore is about all of it at once, so the editor has to be able to
    name it before anybody decides.
    """
    settings = async_get_settings(hass)
    found: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for issue_id, owner in async_get_issue_owners(hass).items():
        if (rule_id := rule_of_issue(_RULES, issue_id)) is None:
            continue
        if (issue := async_visible_issue(hass, DOMAIN, issue_id)) is None:
            continue

        kind, finds = _RULES[rule_id]
        found.setdefault((kind, owner.thing_id), []).append(
            {"finds": finds, **_describe(hass, issue, owner)}
        )

    return {
        "switched_off": [
            {"kind": kind, "finds": finds, "rule_id": rule_id}
            for rule_id, (kind, finds) in _RULES.items()
            if rule_id in rule_ids and not settings.is_enabled(rule_id)
        ],
        "items": [
            {
                "kind": item["kind"],
                "key": item["key"],
                "excluded": _is_excluded(hass, item["kind"], owner_id),
                "findings": found.get((item["kind"], owner_id), []),
            }
            for item in items
            if (owner_id := _owner_id(hass, item["kind"], item["key"])) is not None
        ],
    }


@callback
def async_ignore_for_all(
    hass: HomeAssistant, issue_id: str, findings: list[str], *, ignored: bool
) -> None:
    """Ignore exactly what somebody was shown, or take exactly that back.

    Raises `ConfigConflictError` when it is not there like that any more, so
    nothing goes quiet that nobody was asked about.
    """
    owner = async_get_issue_owners(hass).get(issue_id)
    if (
        owner is None
        or rule_of_issue(_RULES, issue_id) is None
        or sorted(owner.findings) != sorted(findings)
    ):
        raise ConfigConflictError

    try:
        issue = async_issue_to_ignore(hass, DOMAIN, issue_id)
    except IgnoreError as err:
        raise ConfigConflictError from err

    # Already ignored by somebody else, maybe until a time. That is what was
    # asked for, and no reason to make it for good.
    if ignored and is_ignored(issue):
        return
    async_change_ignored(hass, issue, ignore=ignored)


def _describe(
    hass: HomeAssistant, issue: ir.IssueEntry, owner: IssueOwner
) -> dict[str, Any]:
    """Describe one issue, and whether and until when it is ignored."""
    ignored = is_ignored(issue)
    snoozes = async_get_repair_snoozes(hass)
    until = (
        snoozes.async_ignored_until(DOMAIN, issue.issue_id)
        if ignored and snoozes is not None
        else None
    )
    return {
        "issue_id": issue.issue_id,
        "ids": list(owner.findings),
        "ignored": ignored,
        "until": None if until is None else until.isoformat(),
    }


def _owner_id(hass: HomeAssistant, kind: str, key: str) -> str | None:
    """Return what the rules file issues about this item under.

    By the key it is stored under, as the entity ID of an automation or a
    script can change while it is open.
    """
    if kind == "dashboard":
        return key
    return er.async_get(hass).async_get_entity_id(kind, kind, key)


def _is_excluded(hass: HomeAssistant, kind: str, owner_id: str) -> bool:
    """Return whether Spook's list or label keeps this item out."""
    return async_get_exclusions(hass).is_excluded(
        "dashboard" if kind == "dashboard" else "entity", owner_id
    )
