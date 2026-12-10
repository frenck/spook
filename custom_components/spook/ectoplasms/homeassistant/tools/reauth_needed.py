"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_REAUTH, SOURCE_RECONFIGURE
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.llm import ToolResult
from homeassistant.loader import Integration, async_get_integrations

from ....house.tools import FAILED_STATES, async_failed_entry_row
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry, ConfigFlowResult
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# What waits for the person, in the order an answer lists it: signing in
# again first, as nothing of that integration works until somebody does.
#
# An entry that could not sign in is in setup error, like any other that
# failed, and Home Assistant keeps no mark of why. Only the reauth flow it
# starts tells, and only for an integration that has one
# (`config_entries.py:795-816`). The reason it writes, "could not
# authenticate", is there only for an exception without a message, and
# Home Assistant's own exceptions always have one, even if it is "None".
REAUTH: Final = "reauth"
RECONFIGURE: Final = "reconfigure"
KINDS: Final = (REAUTH, RECONFIGURE)

# Home Assistant's repair for a reauth flow that waits on somebody, by the
# domain and entry it is about (`config_entries.py:1488-1500`).
_REAUTH_ISSUE_PREFIX: Final = "config_entry_reauth_"

_TODO: Final = {
    REAUTH: (
        "Sign in again. Open the integration in Settings, Devices & services: "
        "it asks for attention there, and Reconfigure leads through signing "
        "in. The repair under Settings, Repairs leads to the same. Until "
        "then, this entry may not work, or only partly; other entries of "
        "the same integration are not affected."
    ),
    RECONFIGURE: (
        "A reconfigure of this integration was started and not finished. "
        "Finish it, or close it, in Settings, Devices & services."
    ),
}


def _waiting_flows(hass: HomeAssistant) -> dict[str, ConfigFlowResult]:
    """Return the reauth and reconfigure flows that wait, by their entry.

    Home Assistant runs one of those per entry at most
    (`config_entries.py:1439`). Should two be there anyway, the reauth wins:
    that one is what stops the integration.
    """
    flows: dict[str, ConfigFlowResult] = {}
    for flow in hass.config_entries.flow.async_progress():
        source = flow["context"].get("source")
        entry_id = flow["context"].get("entry_id")
        if source not in (SOURCE_REAUTH, SOURCE_RECONFIGURE) or entry_id is None:
            continue
        if entry_id in flows and source == SOURCE_RECONFIGURE:
            continue
        flows[entry_id] = flow
    return flows


def _reauth_issues(hass: HomeAssistant) -> dict[str, ir.IssueEntry]:
    """Return Home Assistant's repairs asking to sign in again, by their entry."""
    return {
        issue.config_entry_id: issue
        for issue in ir.async_get(hass).issues.values()
        if issue.domain == DOMAIN
        and issue.issue_id.startswith(_REAUTH_ISSUE_PREFIX)
        and issue.active
        and issue.config_entry_id is not None
    }


def _kind(flow: ConfigFlowResult | None, issue: ir.IssueEntry | None) -> str | None:
    """Return what the entry waits on the person for, or None when nothing.

    The repair outlives no flow: Home Assistant removes it with the flow.
    Should one be there anyway, signing in again is still what it asks.
    """
    if issue is not None:
        return REAUTH
    if flow is not None:
        return flow["context"]["source"]
    return None


async def _async_integration_names(
    hass: HomeAssistant, domains: Iterable[str]
) -> dict[str, str]:
    """Return the name of each integration, the way Home Assistant shows it."""
    found = await async_get_integrations(hass, set(domains))
    return {
        domain: integration.name
        for domain, integration in found.items()
        if isinstance(integration, Integration)
    }


def _row(
    hass: HomeAssistant,
    entry: ConfigEntry,
    kind: str,
    flow: ConfigFlowResult | None,
    issue: ir.IssueEntry | None,
) -> JsonObjectType:
    """Return one entry that waits for the person."""
    row: JsonObjectType = {
        "kind": kind,
        "integration": entry.domain,
        "entry_id": entry.entry_id,
        "title": entry.title,
        "state": entry.state.value,
    }

    # Since when: the repair knows when the flow first asked. Without one,
    # the timers of Spook's happiness know since when an entry is failing.
    if issue is not None:
        row["since"] = issue.created.isoformat()
    elif entry.state in FAILED_STATES and (
        since := async_failed_entry_row(hass, entry).get("since")
    ):
        row["since"] = since

    if entry.state in FAILED_STATES and entry.reason:
        row["reason"] = entry.reason
    if flow is not None:
        row["flow_id"] = flow["flow_id"]
    if issue is not None:
        row["issue_id"] = issue.issue_id

    row["todo"] = _TODO[kind]
    row["url"] = f"/config/integrations/integration/{entry.domain}"
    return row


def _waiting(hass: HomeAssistant, wanted: str | None) -> list[JsonObjectType]:
    """Return the entries that wait for the person, of one integration or all.

    A disabled entry is never set up, and Home Assistant keeps its repair
    hidden until it is enabled again: nothing to do for now.
    """
    flows = _waiting_flows(hass)
    issues = _reauth_issues(hass)

    rows: list[JsonObjectType] = []
    for entry in hass.config_entries.async_entries(
        wanted, include_ignore=False, include_disabled=False
    ):
        flow = flows.get(entry.entry_id)
        issue = issues.get(entry.entry_id)
        if (kind := _kind(flow, issue)) is not None:
            rows.append(_row(hass, entry, kind, flow, issue))
    return rows


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell which integrations wait for the person to sign in again."""

    domain = DOMAIN
    name = "spook__reauth_needed"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:key-alert"
    title = "Integrations waiting to sign in"
    description = (
        "List the integrations that wait for the person: those asking to sign "
        "in again (reauth: a reauth flow waits, often with Home Assistant's "
        "repair for it), and reconfigures that were started and not finished "
        "(reconfigure). Use it when someone asks why an integration stopped "
        "working and wants a login again, about an expired password, token or "
        "account link, or which integrations wait for them. Per entry: the "
        "integration, the entry's title, its state, since when if known, the "
        "reason Home Assistant gave, and what the person has to do, with the "
        "page to do it on. Signing in is for the person in the UI: this tool "
        "starts, continues and closes no flow, and never asks for a password. "
        "An integration that could not sign in and has no way to ask again "
        "reads like any other that failed to set up: spook__health lists "
        "those. Changes nothing."
    )
    annotations = READ_ONLY
    # The title of an account is often the address it signs in with.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "integration",
                description="Only this integration, by its domain, like 'hue'.",
            ): probatio.All(str, probatio.Length(min=1)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find the entries that wait, signing in again first."""
        wanted = args.get("integration", "").strip().lower() or None

        names = await _async_integration_names(
            hass, {entry.domain for entry in hass.config_entries.async_entries(wanted)}
        )

        # Read after the names, with nothing awaited until the answer: the
        # entries, flows and repairs of now.
        rows = _waiting(hass, wanted)
        for row in rows:
            row["integration_name"] = names.get(row["integration"], row["integration"])

        rows.sort(
            key=lambda row: (
                KINDS.index(row["kind"]),
                str(row["integration_name"]).casefold(),
                str(row["title"]).casefold(),
            )
        )

        data: JsonObjectType = {
            "counts": {
                kind: count
                for kind in KINDS
                if (count := sum(row["kind"] == kind for row in rows))
            },
            "total": len(rows),
            "entries": rows,
        }
        if not rows:
            data["hint"] = (
                "No integration waits for anyone to sign in again. "
                "spook__health lists integrations that failed for other "
                "reasons."
            )
        return ToolResult(data=data)
