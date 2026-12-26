"""Who wrote a version, only when Spook knows it for certain."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from custom_components.spook.writing.last_writes import (
    LastWrite,
    Writer,
    last_write,
    note_write,
    writing_as,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_FAR_MORE_THAN_KEPT = 600


async def test_a_write_by_an_agent(hass: HomeAssistant) -> None:
    """Test it is known for exactly the version the agent made."""
    with writing_as(Writer.AGENT):
        note_write(hass, "one", "two")

    assert last_write(hass, "two") == LastWrite(Writer.AGENT, ("one",))
    assert last_write(hass, "three") is None


async def test_a_row_of_writes_by_the_same_writer(hass: HomeAssistant) -> None:
    """Test the last one knows the versions it all began with."""
    with writing_as(Writer.AGENT):
        note_write(hass, "one", "two")
        note_write(hass, "two", "three")

    assert last_write(hass, "three") == LastWrite(Writer.AGENT, ("two", "one"))


async def test_somebody_else_in_between(hass: HomeAssistant) -> None:
    """Test a change of the browser is never counted as one of the agent."""
    with writing_as(Writer.AGENT):
        note_write(hass, "one", "two")
        # The browser made three out of two. Spook never hears of that.
        note_write(hass, "three", "four")
    assert last_write(hass, "four") == LastWrite(Writer.AGENT, ("three",))

    with writing_as(Writer.VSCODE):
        note_write(hass, "four", "five")
    assert last_write(hass, "five") == LastWrite(Writer.VSCODE, ("four",))


async def test_a_write_nobody_signed(hass: HomeAssistant) -> None:
    """Test an action that writes takes away what was known of that version."""
    with writing_as(Writer.AGENT):
        note_write(hass, "one", "two")
    note_write(hass, "one", "two")
    assert last_write(hass, "two") is None


async def test_a_version_that_was_put_back(hass: HomeAssistant) -> None:
    """Test the write of an agent that was undone does not count again."""
    with writing_as(Writer.AGENT):
        note_write(hass, "one", "two")

    # VS Code reads the home, and it has version one again.
    assert last_write(hass, "one") is None
    assert last_write(hass, "two") is None


async def test_a_new_item_and_a_save_without_a_change(hass: HomeAssistant) -> None:
    """Test there is no version before either, so nothing to tell."""
    with writing_as(Writer.AGENT):
        note_write(hass, None, "one")
        note_write(hass, "same", "same")
    assert last_write(hass, "one") is None
    assert last_write(hass, "same") is None


async def test_what_a_write_sets_off_is_not_by_the_writer(
    hass: HomeAssistant,
) -> None:
    """Test a task started while an agent writes does not write as the agent."""

    async def later() -> None:
        note_write(hass, "one", "two")

    with writing_as(Writer.AGENT):
        started = asyncio.create_task(later())
        await started
    assert last_write(hass, "two") is None

    note_write(hass, "two", "three")
    assert last_write(hass, "three") is None


async def test_only_so_many_are_remembered(hass: HomeAssistant) -> None:
    """Test a busy agent does not fill the memory of the home."""
    with writing_as(Writer.AGENT):
        for number in range(_FAR_MORE_THAN_KEPT):
            note_write(hass, f"{number}", f"{number + 1}")

    assert last_write(hass, "1") is None
    newest = last_write(hass, f"{_FAR_MORE_THAN_KEPT}")
    assert newest is not None
    assert len(newest.since) < _FAR_MORE_THAN_KEPT
    assert newest.since[0] == f"{_FAR_MORE_THAN_KEPT - 1}"
