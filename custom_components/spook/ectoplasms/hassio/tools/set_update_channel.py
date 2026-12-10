"""Spook - Your homie.

Switching the update channel the way Settings > System > Updates does,
with its "Join beta" and "Leave beta": the Supervisor takes the channel as
an option, and is reloaded after, so it fetches the versions of the new
channel and the updates show.

Beta and dev are not one app's beta: Home Assistant, the Supervisor, the
operating system and its plugins all follow the channel. So those two take
a second step with a confirm token. Back to stable does not: that is
where every system is meant to be, and it installs nothing by itself.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import SupervisorOptions, UpdateChannel
import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....dashboards.tools import fingerprint
from ....llm_tools.base import ToolGroup, error
from ....system.apps import AbstractSpookAppTool, supervisor_message

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_CHANNELS: Final = tuple(str(channel) for channel in UpdateChannel)

#: What each channel brings, in plain words, for the person to agree to.
_WHAT_IT_MEANS: Final = {
    str(UpdateChannel.STABLE): (
        "Stable: the releases everybody gets. Updates offered from now on are "
        "stable ones. A beta that is installed stays until the next stable "
        "release is installed over it."
    ),
    str(UpdateChannel.BETA): (
        "Beta: the release candidates, about a week before each release. "
        "Home Assistant, the Supervisor, the operating system and its "
        "plugins all offer their beta. They can have bugs, and a beta "
        "Supervisor installs itself. Make a backup first: spook__create_backup."
    ),
    str(UpdateChannel.DEV): (
        "Dev: the development builds, every night. Meant for people who work "
        "on Home Assistant itself: things break, and the Supervisor and its "
        "plugins install new builds by themselves. Make a backup first: "
        "spook__create_backup."
    ),
}

_NOT_WHAT_WAS_SHOWN: Final = (
    "The update channel is not what the answer with this confirm token "
    "showed: it changed since, or the token is of another channel. Nothing "
    "was changed. Ask again without confirm, show the person that answer, "
    "and confirm with its token."
)


def _token(current: str, wanted: str) -> str:
    """Return the confirm token of switching from one channel to another."""
    return fingerprint({"from": current, "to": wanted})


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Switch the update channel of the whole system."""

    name = "spook__set_update_channel"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:beta"
    title = "Set the update channel"
    description = (
        "Switch the update channel of the system: stable, beta or dev, like "
        "Join beta and Leave beta under Settings > System > Updates. Use it "
        "when someone wants to join or leave the beta, try a release early, "
        "test a release candidate, or go back to stable releases. The "
        "channel is for the whole system: Home Assistant, the Supervisor, "
        "the operating system and its plugins. spook__host_info shows the "
        "channel it is on now. Back to stable switches right away. Beta and "
        "dev take two steps: without confirm it changes nothing, and returns "
        "the channel now, the one asked for and what it means, with a "
        "confirm token. Show that to the person. Only after they agree, call "
        "again with the same channel and confirm set to that token. It "
        "refuses when the channel changed since. Switching installs nothing "
        "itself: the updates of the new channel show up, and "
        "spook__list_updates lists them. A channel it is on already changes "
        "nothing, and says so. Only with the Supervisor."
    )
    prompt_hint = (
        "Before switching to the beta or dev channel, call "
        "spook__set_update_channel without confirm and show the person what "
        "it means."
    )
    # The channel is one switch, and switching back undoes it. What the
    # channel then offers is only installed when somebody installs it.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    doing = "switch the update channel"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "channel",
                description="The update channel: stable, beta or dev.",
            ): probatio.In(_CHANNELS),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the answer the person saw and "
                    "agreed to, to switch to beta or dev. Left out, it only "
                    "tells what switching means."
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
        """Say what the channel means, or switch to it."""
        wanted: str = args["channel"]

        # Read again on the confirming call: somebody may have switched it
        # in between, on the Updates page.
        current = str((await client.supervisor.info()).channel)

        described = {
            "channel_before": current,
            "channel": wanted,
            "what_it_means": _WHAT_IT_MEANS[wanted],
        }

        if current == wanted:
            return ToolResult(
                data={
                    "action": "nothing_to_change",
                    **described,
                    "note": (
                        f"The system is on the {wanted} channel already. "
                        "Nothing was changed."
                    ),
                }
            )

        token = _token(current, wanted)
        confirm: str | None = args.get("confirm")
        if wanted != str(UpdateChannel.STABLE):
            if confirm is None:
                return ToolResult(
                    data={
                        "action": "nothing_changed",
                        **described,
                        "confirm": token,
                        "next": (
                            "Show the person what this channel means. Only "
                            "when they agree, call again with the same "
                            "channel and confirm set to this confirm token."
                        ),
                    }
                )
            if confirm != token:
                return error(_NOT_WHAT_WAS_SHOWN)

        await client.supervisor.set_options(
            SupervisorOptions(channel=UpdateChannel(wanted))
        )

        # The reload fetches the versions of the new channel. The switch is
        # done either way; without it, they show at the Supervisor's next
        # own check.
        try:
            await client.supervisor.reload()
        except SupervisorError as err:
            reason = supervisor_message(str(err)) or type(err).__name__
            note = (
                f"Switched. The Supervisor did not fetch the new versions "
                f"yet ({reason}); they show at its next check."
            )
        else:
            note = (
                "Switched. The updates of this channel show up in a moment: "
                "spook__list_updates lists them. Nothing is installed by this."
            )

        return ToolResult(data={"action": "switched", **described, "note": note})
