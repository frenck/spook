"""Spook - Your homie. What Spook's own rules found."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import callback

from ...base.settings import async_get_settings
from ...const import DOMAIN
from ...repairs import LookOutcome
from ..catalogue import CHECKS
from ..readings import CheckState, Reading
from .domains import async_has_something_to_look_at

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from ...repairs import AbstractSpookRepair, SpookRepairManager
    from .issues import Issues

SPOOK_RULES: Final = tuple(check.key for check in CHECKS if check.spook_rule)


def _findings_of(rule_id: str) -> Callable[[ir.IssueEntry], bool]:
    """Return a test for whether an issue is a finding of this rule.

    A repair files every issue under its own name and an underscore, and no
    rule is another followed by one. Spook's other issues, the restart it
    asks for and those made with the `repairs.create` action, are no rule's.
    """
    prefix = f"{rule_id}_"

    def is_finding(issue: ir.IssueEntry) -> bool:
        return issue.domain == DOMAIN and issue.issue_id.startswith(prefix)

    return is_finding


def _looked_fine(repair: AbstractSpookRepair | None) -> bool:
    """Return whether the last look of a running repair was a whole one."""
    if repair is None or repair.last_look is None:
        return False

    return repair.last_look.outcome is LookOutcome.FINE


def _found_nothing_to_look_at(repair: AbstractSpookRepair | None) -> bool:
    """Return whether the last look of a running repair had nothing to inspect.

    The rule says so itself, like a dashboard rule in a home without a
    dashboard of its own.
    """
    if repair is None or repair.last_look is None:
        return False

    return repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


@callback
def async_read_spook_rules(
    hass: HomeAssistant, manager: SpookRepairManager, issues: Issues
) -> dict[str, Reading]:
    """Return what each of Spook's rules found, by the key of the rule.

    In this order. Off is off. A finding that is open fails the rule, also
    when its last look went wrong: not being able to look never makes a home
    better. Then a rule with only ignored findings. Then whether there is
    anything for it to look at: the domain it is about, then what its last
    look said it found. And only then whether it could look: a rule
    that did not load, did not set up, has not looked yet, or whose last look
    failed or could not be done.
    """
    settings = async_get_settings(hass)
    rules = manager.rules
    running = {repair.repair: repair for repair in manager.repairs}

    readings: dict[str, Reading] = {}
    for rule_id in SPOOK_RULES:
        if not settings.is_enabled(rule_id):
            readings[rule_id] = Reading(CheckState.OFF)
            continue

        found = issues.reading(_findings_of(rule_id))
        if found.state is not CheckState.PASSED:
            readings[rule_id] = found
            continue

        # Its module did not load, so Spook does not know what it is about.
        if (rule := rules.get(rule_id)) is None:
            readings[rule_id] = Reading(CheckState.COULD_NOT_LOOK)
            continue

        if not async_has_something_to_look_at(hass, rule.domain):
            readings[rule_id] = Reading(CheckState.NOTHING_TO_LOOK_AT)
            continue

        repair = running.get(rule_id)
        if _found_nothing_to_look_at(repair):
            readings[rule_id] = Reading(CheckState.NOTHING_TO_LOOK_AT)
            continue

        if not _looked_fine(repair):
            readings[rule_id] = Reading(CheckState.COULD_NOT_LOOK)
            continue

        readings[rule_id] = found

    return readings


@callback
def async_rules_still_to_look(manager: SpookRepairManager) -> set[str]:
    """Return the scored rules that run and have not looked yet.

    What Spook waits for after a start before it has a word to say. A rule
    that is off, or did not load or set up, is not coming, so it is not
    waited for. Neither is a noticed one, which moves no number.
    """
    scored = {check.key for check in CHECKS if check.spook_rule and not check.noticed}
    return {
        repair.repair
        for repair in manager.repairs
        if repair.repair in scored and repair.last_look is None
    }
