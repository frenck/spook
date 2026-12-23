"""The notes on things in the house, for the hovers of the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import area_registry as ar, entity_registry as er

from custom_components.spook.house.notes import Note, NoteKind, async_get_notes
from tests.ectoplasms.spook.websocket.editor.requests import CHECK, NOTES, ask

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_TOO_LONG = 1500
_CUT_AT = 600


async def _write(
    hass: HomeAssistant,
    on: tuple[NoteKind, str],
    text: str,
    user_id: str = "gone",
) -> Note:
    """Write a note down, the way the tool does."""
    kind, target = on
    notes = await async_get_notes(hass)
    return notes.async_add(kind, target, text, was=target, user_id=user_id)


async def _notes(client: Any, kind: str, thing_id: str) -> dict[str, Any]:
    """Ask for the notes on one thing."""
    response = await ask(client, {**NOTES, "things": [{"kind": kind, "id": thing_id}]})
    assert response["success"], response
    (thing,) = response["result"]["things"]
    return thing


async def test_notes_on_things(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_admin_user: MockUser,
    editor_home: ConfigEntry,
) -> None:
    """Each thing gets its own notes, with who wrote them and when."""
    _ = editor_home
    lamp = er.async_get(hass).async_get_or_create("light", "test", "lamp")
    study = ar.async_get(hass).async_create("Study")
    on_lamp = await _write(
        hass, ("entity", lamp.id), "The reading lamp.", hass_admin_user.id
    )
    on_study = await _write(hass, ("area", study.id), "Quiet after ten.")

    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    response = await ask(
        client,
        {
            **NOTES,
            "things": [
                {"kind": "entity", "id": lamp.entity_id},
                {"kind": "area", "id": study.id},
                {"kind": "label", "id": "nothing"},
            ],
        },
    )

    assert response["result"]["things"] == [
        {
            "kind": "entity",
            "id": lamp.entity_id,
            "total": 1,
            "notes": [
                {
                    "text": "The reading lamp.",
                    "written_by": hass_admin_user.name,
                    "written_at": on_lamp.written_at,
                    "changed_by": None,
                    "changed_at": None,
                    "possible": False,
                }
            ],
        },
        {
            "kind": "area",
            "id": study.id,
            "total": 1,
            "notes": [
                {
                    "text": "Quiet after ten.",
                    # By a user that is gone, so it names nobody.
                    "written_by": None,
                    "written_at": on_study.written_at,
                    "changed_by": None,
                    "changed_at": None,
                    "possible": False,
                }
            ],
        },
        {"kind": "label", "id": "nothing", "total": 0, "notes": []},
    ]


async def test_notes_on_an_automation(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """An automation keeps its notes under the ID it was made with."""
    _ = editor_home
    entry = er.async_get(hass).async_get_or_create("automation", "automation", "made")
    await _write(hass, ("automation", "made"), "Asked for by Anna.")

    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    found = await _notes(client, "entity", entry.entity_id)
    assert [note["text"] for note in found["notes"]] == ["Asked for by Anna."]


async def test_a_note_that_may_be_about_another_entity(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """A note kept by the entity ID of before is told apart."""
    _ = editor_home
    lamp = er.async_get(hass).async_get_or_create("light", "test", "lamp")
    await _write(hass, ("entity_id", lamp.entity_id), "The old lamp.")

    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    (note,) = (await _notes(client, "entity", lamp.entity_id))["notes"]
    assert note["possible"]


async def test_the_answer_stays_small(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """The newest two notes come along, cut to size, and the count of all."""
    _ = editor_home
    for number in range(5):
        await _write(hass, ("area", "study"), f"{number} " + "x" * _TOO_LONG)

    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    found = await _notes(client, "area", "study")
    assert (found["total"], len(found["notes"])) == (5, 2)
    assert all(
        note["text"].endswith("x…") and len(note["text"]) == _CUT_AT + 1
        for note in found["notes"]
    )


@pytest.mark.parametrize(
    "things",
    [
        [],
        [{"kind": "area", "id": "study"}] * 21,
        [{"kind": "automation", "id": "made"}],
        [{"kind": "area", "id": ""}],
        [{"kind": "area"}],
    ],
)
async def test_a_question_out_of_bounds(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
    things: list[dict[str, str]],
) -> None:
    """Refuse nothing at all, too much at once, and what is no thing."""
    _ = editor_home
    client = await hass_ws_client(hass)
    await ask(client, CHECK)

    response = await ask(client, {**NOTES, "things": things})
    assert response["error"]["code"] == "invalid_format"
