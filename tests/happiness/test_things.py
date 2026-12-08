"""Tests for Spook's happiness by thing: what hits each one, and why.

A thing is what an issue is filed under. Its findings come from the rule
that filed it, and the why only from what was written down at the time.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import entity_registry as er, issue_registry as ir

from custom_components.spook.const import DOMAIN
from custom_components.spook.references.entity_renames import async_setup_entity_renames
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners
from custom_components.spook.happiness.catalogue import CHECKS_BY_KEY
from custom_components.spook.happiness.things import (
    _ENTITY_FINDINGS,
    async_describe_things,
)

from ..repair_helpers import async_delete_entity

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

ENTITIES = "automation_unknown_entity_references"
ICONS = "automation_unknown_icons"
# Noticed: it never costs anything, so it has no place here.
UNUSED_LABELS = "unused_labels"


def _file(
    hass: HomeAssistant,
    rule: str,
    thing_id: str,
    findings: tuple[str, ...],
    *,
    suffix: str = "1",
) -> str:
    """File an issue the way a rule does, with its owner, and return its ID."""
    issue_id = f"{rule}_{thing_id}_{suffix}"
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=rule,
    )
    async_get_issue_owners(hass)[issue_id] = IssueOwner("entity", thing_id, findings)
    return issue_id


def _no_why(finding: str) -> dict[str, str | None]:
    """Return a finding Spook knows no reason for."""
    return {
        "finding": finding,
        "renamed_to": None,
        "renamed_at": None,
        "removed_at": None,
    }


async def test_nothing_wrong_is_no_thing(hass: HomeAssistant) -> None:
    """Test a home without issues has nothing to show."""
    assert not async_describe_things(hass)


async def test_a_thing_with_the_rules_that_hit_it(hass: HomeAssistant) -> None:
    """Test every scored rule on a thing, in catalogue order, findings sorted."""
    icons = _file(hass, ICONS, "automation.hall", ("mdi:nope",))
    entities = _file(hass, ENTITIES, "automation.hall", ("light.b", "light.a"))

    assert async_describe_things(hass) == [
        {
            "kind": "entity",
            "thing_id": "automation.hall",
            "checks": [
                {
                    "check": ENTITIES,
                    "issue_ids": [entities],
                    "things": 1,
                    "findings": [_no_why("light.a"), _no_why("light.b")],
                },
                {
                    "check": ICONS,
                    "issue_ids": [icons],
                    "things": 1,
                    "findings": [_no_why("mdi:nope")],
                },
            ],
        }
    ]


async def test_how_many_things_a_rule_hits(hass: HomeAssistant) -> None:
    """Test a rule on two things says two: fixing one passes nothing yet.

    Two issues of one rule on one thing are still one thing.
    """
    first = _file(hass, ENTITIES, "automation.hall", ("light.a",))
    second = _file(hass, ENTITIES, "automation.hall", ("light.b",), suffix="2")
    _file(hass, ENTITIES, "automation.kitchen", ("light.c",))

    things = async_describe_things(hass)

    assert [thing["thing_id"] for thing in things] == [
        "automation.hall",
        "automation.kitchen",
    ]
    hall = things[0]["checks"][0]
    assert hall["things"] == len(things)
    assert hall["issue_ids"] == sorted([first, second])
    assert [finding["finding"] for finding in hall["findings"]] == [
        "light.a",
        "light.b",
    ]


async def test_what_costs_nothing_is_left_out(hass: HomeAssistant) -> None:
    """Test ignored issues and noticed rules are not in it.

    And an issue that is gone from the registry, or one of a rule the
    happiness does not know, like the repairs action's own.
    """
    ignored = _file(hass, ENTITIES, "automation.hall", ("light.a",))
    ir.async_ignore_issue(hass, DOMAIN, ignored, ignore=True)
    _file(hass, UNUSED_LABELS, "label.old", ("label.old",))
    async_get_issue_owners(hass)["automation_unknown_icons_gone_1"] = IssueOwner(
        "entity", "automation.gone", ("mdi:x",)
    )
    _file(hass, "user", "automation.mine", ("x",))

    assert not async_describe_things(hass)


async def test_a_renamed_entity_says_to_what_and_when(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test the why of a renamed entity comes from the rename log."""
    await async_setup_entity_renames(hass)
    entity_registry.async_get_or_create(
        "light", "hue", "hall", suggested_object_id="hallway"
    )
    entity_registry.async_update_entity("light.hallway", new_entity_id="light.hall")
    _file(hass, ENTITIES, "automation.hall", ("light.hallway",))

    (finding,) = async_describe_things(hass)[0]["checks"][0]["findings"]

    assert finding["renamed_to"] == "light.hall"
    assert finding["renamed_at"] is not None
    assert finding["removed_at"] is None


async def test_a_removed_entity_says_when(hass: HomeAssistant) -> None:
    """Test the why of a removed entity comes from the registry's record."""
    async_delete_entity(hass, "sensor.gone")
    _file(hass, ENTITIES, "automation.hall", ("sensor.gone",))

    (finding,) = async_describe_things(hass)[0]["checks"][0]["findings"]

    assert finding["removed_at"] is not None
    assert finding["renamed_to"] is None


def test_every_rule_of_entity_findings_is_scored() -> None:
    """Test a rule renamed or dropped from the catalogue fails here, not quietly."""
    for key in _ENTITY_FINDINGS:
        check = CHECKS_BY_KEY[key]
        assert check.spook_rule, key
        assert not check.noticed, key


async def test_only_entity_findings_get_a_why(hass: HomeAssistant) -> None:
    """Test a finding of a rule about something else borrows no history.

    An icon or a theme can be spelled like an entity ID. A removed entity
    of that name is not why it is missing.
    """
    async_delete_entity(hass, "sensor.gone")
    _file(hass, ICONS, "automation.hall", ("sensor.gone",))

    (finding,) = async_describe_things(hass)[0]["checks"][0]["findings"]

    assert finding == _no_why("sensor.gone")


async def test_no_why_is_made_up(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a finding without a record says nothing, rather than guess.

    One that never was there, one that still is, and one that is no entity.
    """
    entity_registry.async_get_or_create(
        "light", "hue", "there", suggested_object_id="there"
    )
    _file(
        hass,
        ENTITIES,
        "automation.hall",
        ("light.never", "light.there", "not an entity"),
    )

    findings = async_describe_things(hass)[0]["checks"][0]["findings"]

    assert findings == [
        _no_why("light.never"),
        _no_why("light.there"),
        _no_why("not an entity"),
    ]
