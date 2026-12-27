"""The page for a dashboard draft of Spook for VS Code."""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.components.frontend import DATA_PANELS
from homeassistant.setup import async_setup_component

from custom_components.spook.frontend.draft_panel import async_show_draft_panel

from .draft_commands import registered_commands

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

FIRST = "a" * 32
SECOND = "b" * 32
GATE = Path(__file__).parents[2] / "frontend/dashboard/src/draft-preview/commands.json"
READS = Path(__file__).parent / "draft_preview_reads.txt"


async def test_every_draft_has_a_page_of_its_own(hass: HomeAssistant) -> None:
    """Taking one page away leaves the other, and a page can come back."""
    remove_first = async_show_draft_panel(hass, FIRST)
    remove_second = async_show_draft_panel(hass, SECOND)
    first, second = f"spook-draft-{FIRST}", f"spook-draft-{SECOND}"

    panel = hass.data[DATA_PANELS][first]
    assert panel.component_name == "lovelace"
    assert panel.config == {"mode": "storage"}
    assert panel.require_admin
    assert not panel.show_in_sidebar

    remove_first()
    assert first not in hass.data[DATA_PANELS]
    assert second in hass.data[DATA_PANELS]

    async_show_draft_panel(hass, FIRST)()
    remove_second()
    assert not {first, second} & set(hass.data[DATA_PANELS])


async def test_home_assistant_has_no_dashboard_there(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Nothing can be read from the address of a draft, or saved to it."""
    assert await async_setup_component(hass, "lovelace", {})
    remove = async_show_draft_panel(hass, FIRST)
    client = await hass_ws_client(hass)
    address = {"url_path": f"spook-draft-{FIRST}"}

    for command in (
        {"type": "lovelace/config", **address},
        {"type": "lovelace/config/save", **address, "config": {"views": []}},
        {"type": "lovelace/config/delete", **address},
    ):
        await client.send_json_auto_id(command)
        answer = await client.receive_json()
        assert not answer["success"]
        assert answer["error"]["code"] == "config_not_found"

    remove()


def test_every_command_only_reads_or_stays_on_the_page() -> None:
    """The page of a draft changes nothing, also not with a command that is new.

    A new command in Home Assistant or Spook fails here. One that changes
    something goes under `blocked` in the file of the gate, unless its last
    word is under `verbs` already. One that only reads goes in the list of
    reads, next to this test.
    """
    gate = json.loads(GATE.read_text(encoding="utf-8"))
    reads = set(READS.read_text(encoding="utf-8").split())

    def is_blocked(command: str) -> bool:
        """Do what the gate does, in `gate.ts` next to that file."""
        first, *others = command.rsplit("/", 1)[-1].split("_")
        return command in gate["blocked"] or (
            first not in gate["asking"] and bool({first, *others} & {*gate["verbs"]})
        )

    found = dict(registered_commands())
    assert not [where for where, command in found.items() if command is None]
    new = {
        command: where
        for where, command in found.items()
        if command and not is_blocked(command) and command not in reads
    }
    assert new == {}
    assert not {command for command in reads if is_blocked(command)}
