"""Spook - Your homie. Spook's happiness by thing: what hits each one, and why."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import callback, valid_entity_id
from homeassistant.helpers import entity_registry as er, issue_registry as ir

from ..const import DOMAIN
from ..issues.exclusions import async_get_issue_owners
from ..references.entity_renames import async_get_entity_renames
from ..references.removal_evidence import async_deleted_entry, is_registry_id_shaped
from .catalogue import CHECKS

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from ..issues.exclusions import IssueOwner

# Spook's own rules that count, in the order of the catalogue. A noticed
# rule costs nothing, so it has no place in what a thing costs.
_SCORED_RULES = [check.key for check in CHECKS if check.spook_rule and check.weight]

# The rules whose findings are entity IDs, as they are, and nothing else.
# Only those are asked about a rename or a removal: a missing icon or theme
# can be spelled like an entity ID, and would borrow the history of an
# entity it has nothing to do with. The template rule writes "(disabled)"
# after some, and the notify group's members are services, so they are not
# among them.
_ENTITY_FINDINGS = frozenset(
    {
        "alert_unknown_entity_references",
        "automation_unknown_entity_references",
        "group_unknown_members",
        "homekit_unknown_entity_references",
        "lovelace_unknown_entity_references",
        "proximity_unknown_tracked_entities",
        "scene_unknown_entity_references",
        "script_unknown_entity_references",
    }
)


def _check_of(issue_id: str) -> str | None:
    """Return the scored rule an issue of Spook's is a finding of, if any.

    The same way the model counts them: the key of the rule and an
    underscore start the issue ID, and no key is another key plus one.
    """
    return next((key for key in _SCORED_RULES if issue_id.startswith(f"{key}_")), None)


@callback
def _async_why(hass: HomeAssistant, check: str, finding: str) -> dict[str, Any]:
    """Return what Spook knows about why a finding is not there.

    Only for an entity, and only from what Home Assistant or Spook wrote down
    at the time: renamed, from the rename log, or removed, from the entity
    registry's record of deleting it. Anything else is no reason, and says
    nothing rather than guess.
    """
    why: dict[str, Any] = {
        "finding": finding,
        "renamed_to": None,
        "renamed_at": None,
        "removed_at": None,
    }

    if check not in _ENTITY_FINDINGS or not (
        valid_entity_id(finding) or is_registry_id_shaped(finding)
    ):
        return why

    # Still there, then nothing went anywhere: the rule found something else
    # about it, like an attribute it never has.
    if er.async_get(hass).async_get(finding) is not None:
        return why

    if (
        renamed := async_get_entity_renames(hass).async_renamed_to(finding)
    ) is not None:
        why["renamed_to"] = renamed.entity_id
        why["renamed_at"] = renamed.renamed_at.isoformat()
        return why

    if (deleted := async_deleted_entry(hass, finding)) is not None:
        # Home Assistant stamps a deleted record when it deletes it.
        why["removed_at"] = deleted.modified_at.isoformat()

    return why


@callback
def async_describe_things(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Return every thing a scored rule of Spook's has an open issue on.

    Per thing, by the kind and ID its issues are filed under: the rules
    that hit it, what they found in it, and why each finding is not there
    where Spook knows. With each rule, how many things it hits: a rule
    passes once none are left, so fixing one of several moves nothing yet.

    Ignored issues are left out: they cost nothing. So are the checks that
    are not about one thing, like a backup or an integration.
    """
    owners = async_get_issue_owners(hass)
    issues = ir.async_get(hass).issues

    # By thing, then by rule, in the order the issues come.
    hits: dict[tuple[str, str], dict[str, list[tuple[str, IssueOwner]]]] = {}
    for issue_id, owner in owners.items():
        issue = issues.get((DOMAIN, issue_id))
        if issue is None or not issue.active or issue.dismissed_version is not None:
            continue

        if (check := _check_of(issue_id)) is None:
            continue

        thing = (owner.kind, owner.thing_id)
        hits.setdefault(thing, {}).setdefault(check, []).append((issue_id, owner))

    things_per_check: dict[str, int] = {}
    for checks in hits.values():
        for check in checks:
            things_per_check[check] = things_per_check.get(check, 0) + 1

    described = []
    for (kind, thing_id), checks in sorted(hits.items()):
        described.append(
            {
                "kind": kind,
                "thing_id": thing_id,
                "checks": [
                    {
                        "check": check,
                        "issue_ids": sorted(issue_id for issue_id, _ in checks[check]),
                        "things": things_per_check[check],
                        "findings": [
                            _async_why(hass, check, finding)
                            for finding in sorted(
                                {
                                    finding
                                    for _, owner in checks[check]
                                    for finding in owner.findings
                                }
                            )
                        ],
                    }
                    for check in _SCORED_RULES
                    if check in checks
                ],
            }
        )

    return described
