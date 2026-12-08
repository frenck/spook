"""Spook - Your homie. How the websocket commands describe Spook's rules.

A rule is one repair, by the name of that repair. Shared by the commands
that list, switch and follow them, so they describe a rule the same way.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir

from ...base.core_compat import async_is_issue_hidden
from ...base.settings import EXCLUSION_KINDS, async_get_settings
from ...base.websocket import ERR_NOT_LOADED
from ...const import DOMAIN
from ...issues.documentation import repair_documentation_url
from ...issues.exclusions import EXCLUDED_BY
from ...repairs import LastLook, RepairSetupState, SpookRepairManager
from .repair_issues import is_ignored

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ...base.settings import ExclusionKind
    from ...repairs import AbstractSpookRepair

# The error code of a command about the rules, called before they are there.
# The repairs set up once Home Assistant has started, so until then Spook is
# loaded and knows no rules. Its own code, so a frontend can wait for it.
ERR_NOT_SET_UP: Final = "not_set_up"

# The error code of a switch for a rule Spook does not have.
ERR_UNKNOWN_RULE: Final = "unknown_rule"

# The error code of a look asked of a rule that does not run: switched off,
# or failed to set up.
ERR_NOT_RUNNING: Final = "not_running"


@callback
def async_set_up_rules(
    hass: HomeAssistant,
    connection: ActiveConnection,
    msg: dict[str, Any],
) -> tuple[ConfigEntry, SpookRepairManager] | None:
    """Return the loaded Spook and its repair manager, or answer why not.

    Answers the message with an error when there is nothing to answer it
    with, and returns `None` then.
    """
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        # Called in the moment Spook sets up or goes, before it counts as
        # loaded or after it stopped.
        connection.send_error(
            msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
        )
        return None

    entry = entries[0]
    manager = getattr(entry, "runtime_data", None)
    if (
        not isinstance(manager, SpookRepairManager)
        or manager.setup_state is not RepairSetupState.SET_UP
    ):
        connection.send_error(
            msg["id"],
            ERR_NOT_SET_UP,
            "Spook sets up its rules once Home Assistant has started.",
        )
        return None

    return entry, manager


@callback
def async_describe_rules(
    hass: HomeAssistant,
    manager: SpookRepairManager,
    rule_ids: Iterable[str],
) -> list[dict[str, Any]]:
    """Describe these rules, sorted by rule ID.

    The issues are counted the way Home Assistant's Repairs dashboard shows
    them: an issue that is not active, like one left from before a restart
    to hold an ignore, is not up, and the issues of a disabled config entry
    are hidden.

    No names and no descriptions: the backend has no language. A frontend
    reads those from its strings, by the rule ID.

    Whether things can be kept out of it, by Spook's own list or its label,
    is of its repair, so it is known for a rule that does not run too.
    So is which kinds on the list do that, see `_excluded_by`.

    Whether it looks, and how its last look went, is of the repair that runs.
    A rule that does not run has neither: switched off, or failed to set up,
    it never looks, and how it looked before it went says nothing about now.
    """
    rules = manager.rules
    running = {repair.repair: repair for repair in manager.repairs}
    wanted = sorted(set(rule_ids))
    open_issues = dict.fromkeys(wanted, 0)
    ignored_issues = dict.fromkeys(wanted, 0)

    issue_registry = ir.async_get(hass)
    for issue in issue_registry.issues.values():
        if (
            issue.domain != DOMAIN
            or not issue.active
            or async_is_issue_hidden(issue_registry, issue)
            or (rule_id := rule_of_issue(wanted, issue.issue_id)) is None
        ):
            continue

        if is_ignored(issue):
            ignored_issues[rule_id] += 1
        else:
            open_issues[rule_id] += 1

    settings = async_get_settings(hass)
    return [
        {
            "rule_id": rule_id,
            "domain": rules[rule_id].domain,
            "enabled": settings.is_enabled(rule_id),
            "open_issues": open_issues[rule_id],
            "ignored_issues": ignored_issues[rule_id],
            "documentation_url": repair_documentation_url(rule_id),
            "excludable": rules[rule_id].excluded_by_label is not None,
            "excluded_by": _excluded_by(rules[rule_id]),
            "state": manager.rule_state(rule_id).value,
            "looking": rule_id in running and running[rule_id].is_looking,
            "last_look": (
                _describe_look(running[rule_id].last_look)
                if rule_id in running
                else None
            ),
        }
        for rule_id in wanted
    ]


def _excluded_by(repair: type[AbstractSpookRepair]) -> list[ExclusionKind]:
    """Return the kinds on Spook's list that keep things out of this rule.

    What its issues are filed under, and what that is in: a rule about
    automations is reached by an entity, a device, an area and a floor.
    In the order of the list's kinds, so the answer does not move about.
    Empty for a rule nothing can be kept out of. Less for a rule that says
    so itself, like one about alerts, which no device or area reaches.
    """
    if repair.excluded_by_label is None:
        return []

    if repair.excluded_by is not None:
        return [kind for kind in EXCLUSION_KINDS if kind in repair.excluded_by]

    reaching = {
        kind
        for filed_under in {repair.excluded_by_label, *repair.excluded_as_well}
        for kind in EXCLUDED_BY[filed_under]
    }
    return [kind for kind in EXCLUSION_KINDS if kind in reaching]


def _describe_look(look: LastLook | None) -> dict[str, Any] | None:
    """Describe how a look went, or `None` for a rule that has not looked yet.

    The detail is what the look wrote down, and nothing a person chose: the
    type of the error of a look that failed, never its message, which can
    name an entity or a path. For a look that could not be done it is the
    reason the repair gave, in Spook's own words.

    `left_out` counts the owners excluded from this look, by the list or
    the label, so a rule that found only excluded things does not read as
    a clean one.
    """
    if look is None:
        return None

    return {
        "finished": look.finished.isoformat(),
        "outcome": look.outcome.value,
        "detail": look.detail,
        "left_out": look.left_out,
    }


def rule_of_issue(rule_ids: Iterable[str], issue_id: str) -> str | None:
    """Return the rule a Spook issue belongs to, if it is one of these.

    A repair files every issue under its own name and an underscore, and no
    rule ID is the start of another followed by one.
    """
    return next(
        (rule_id for rule_id in rule_ids if issue_id.startswith(f"{rule_id}_")),
        None,
    )
