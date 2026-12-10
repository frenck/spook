"""Spook - Your homie.

Applying or dismissing one suggestion of the Supervisor's resolution
center, in two steps, the way `spook__delete_config` deletes: the first
call says what happens, with a confirm token. The second reads the
resolution center again, and only goes on when the token is still the same.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override
from uuid import UUID

from aiohasupervisor import SupervisorError
import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....system.apps import AbstractSpookAppTool, supervisor_message
from ....system.resolution import (
    ISSUES,
    async_resolution,
    fix_for,
    suggestion_row,
    suggestion_token,
)

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import Issue, Suggestion

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_APPLY: Final = "apply"
_DISMISS: Final = "dismiss"

_NOT_WHAT_WAS_SHOWN: Final = (
    "The suggestion, or the issues it fixes, is not what the answer with "
    "this confirm token showed: something changed since, or the token is of "
    "another suggestion or the other action. Nothing was done. Ask again "
    "without confirm, show the person that answer, and confirm with its token."
)

#: Why a suggestion Spook can not describe is not applied.
_UNKNOWN_FIX: Final = (
    "Spook can not say what applying this suggestion does, so it does not "
    "apply it. Apply it under Settings > System > Repairs, where Home "
    "Assistant explains it, or dismiss it here."
)


def _find(suggestions: list[Suggestion], wanted: str) -> Suggestion | None:
    """Return the suggestion with this uuid, written with or without dashes."""
    try:
        uuid = UUID(wanted.strip())
    except ValueError:
        return None
    return next(
        (suggestion for suggestion in suggestions if suggestion.uuid == uuid), None
    )


def _issue(issue: Issue) -> JsonObjectType:
    """Return an issue the suggestion fixes, in short."""
    return {
        "uuid": issue.uuid.hex,
        "type": str(issue.type),
        "reference": issue.reference,
        # What some fixes act on, like the port clear_port_config frees.
        "reference_extra": issue.reference_extra,
        "explanation": ISSUES.get(str(issue.type)),
    }


def _what_happens(action: str, suggestion: Suggestion) -> str:
    """Return what the action does, in plain words."""
    if action == _DISMISS:
        return (
            "Dismisses the suggestion: the Supervisor forgets it, and does "
            "nothing it suggests. The issues it fixes stay."
        )
    if (fix := fix_for(suggestion)) is None:
        return _UNKNOWN_FIX
    return fix.does


async def _async_do(
    client: SupervisorClient,
    action: str,
    suggestion: Suggestion,
    described: JsonObjectType,
) -> ToolResult:
    """Apply or dismiss the suggestion the person agreed to."""
    if action == _DISMISS:
        await client.resolution.dismiss_suggestion(suggestion.uuid)
        return ToolResult(data={"action": "dismissed", **described})

    # A fix that fails may or may not leave the issue and the suggestion in
    # place: some fixes drop them before they find out they cannot finish.
    # Only a fresh read tells.
    try:
        await client.resolution.apply_suggestion(suggestion.uuid)
    except SupervisorError as err:
        reason = supervisor_message(str(err)) or type(err).__name__
        return error(
            f"The Supervisor's fix failed: {reason}. The issue and the "
            "suggestion may or may not be gone now: read spook__system_issues "
            "before trying again. The Supervisor's log says more."
        )

    return ToolResult(
        data={
            "action": "applied",
            **described,
            "next": (
                "The Supervisor ran the fix, and drops the issues it fixes. "
                "spook__system_issues shows what is left."
            ),
        }
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Apply or dismiss one suggestion of the Supervisor, once confirmed."""

    name = "spook__apply_suggestion"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:auto-fix"
    title = "Apply a system suggestion"
    description = (
        "Apply one suggestion of the Supervisor's resolution center, by the "
        "uuid spook__system_issues gives, or dismiss it with dismiss true. "
        "Use it when someone wants to fix a Supervisor issue, act on a system "
        "repair suggestion, or make an unhealthy or unsupported system healthy "
        "again. Two steps: without confirm it does nothing, and returns the "
        "suggestion, what it does, what it restarts and the issues it fixes, "
        "with a confirm token. Show that to the person. Only after they agree, "
        "call again with the same arguments and confirm set to that token. It "
        "refuses when the suggestion or its issues changed since. Some do real "
        "things: execute_reboot reboots the machine and adopt_data_disk "
        "reboots it too; execute_rebuild restarts Home Assistant, an app or a "
        "plugin; execute_restart restarts an app or a host service; "
        "execute_remove uninstalls an app with its data, removes network "
        "storage or an app repository; clear_full_backup deletes older full "
        "backups. A reboot or a restart of Home Assistant ends this "
        "conversation before an answer comes. A suggestion Spook can not "
        "describe is not applied, only dismissed."
    )
    prompt_hint = (
        "Before applying or dismissing a system suggestion, call "
        "spook__apply_suggestion without confirm and show the person what "
        "it does."
    )
    # A removed app, deleted backups or a reboot do not come undone.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    doing = "work with its resolution center"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "suggestion",
                description="The uuid of the suggestion, from spook__system_issues.",
            ): str,
            probatio.Optional(
                "dismiss",
                description=(
                    "Dismiss the suggestion instead of applying it (default: false)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the answer the person saw and "
                    "agreed to. Left out, it only tells what would happen."
                ),
            ): str,
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Say what happens, or do it once that is confirmed."""
        action = _DISMISS if args["dismiss"] else _APPLY

        # Read again on the confirming call: the Supervisor may have fixed,
        # dropped or changed it in between.
        resolution = await async_resolution(client)
        suggestion = _find(resolution.info.suggestions, args["suggestion"])
        if suggestion is None:
            return error(
                f"The Supervisor has no suggestion {args['suggestion']}. It may "
                "be applied or dismissed already. spook__system_issues lists "
                "what is there. Nothing was done."
            )

        issues = resolution.issues_of(suggestion)
        token = suggestion_token(action, suggestion, issues)
        described: JsonObjectType = {
            "suggestion": suggestion_row(suggestion),
            "fixes_issues": [_issue(issue) for issue in issues],
            "what_happens": _what_happens(action, suggestion),
        }

        can_apply = action == _DISMISS or fix_for(suggestion) is not None
        confirm: str | None = args.get("confirm")

        if confirm is None:
            data: JsonObjectType = {"action": "nothing_done", **described}
            if can_apply:
                data["confirm"] = token
                data["next"] = (
                    "Show the person what happens. Only when they agree, "
                    "call again with the same arguments and confirm set to "
                    "this confirm token."
                )
            return ToolResult(data=data)

        if not can_apply:
            return error(f"Nothing was done. {_UNKNOWN_FIX}")
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        return await _async_do(client, action, suggestion, described)
