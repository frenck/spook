"""Tests for the notes: spook__notes, spook__add_note and spook__delete_note."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

from custom_components.spook.notes import (
    DATA_NOTES,
    MAX_NOTE_LENGTH,
    STORAGE_KEY,
    async_get_notes,
)
import pytest

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

# More notes than the limit in the test of it shows.
_LIMIT = 2
_MORE = 3

_WHY = "Not in the living room on purpose: it is the reading lamp of the study."


@pytest.fixture
async def house(hass: HomeAssistant) -> er.RegistryEntry:
    """Return a lamp on a device, an area and a dashboard for the study."""
    ar.async_get(hass).async_create("Study")

    entry = MockConfigEntry(domain="hue", title="Hue bridge")
    entry.add_to_hass(hass)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("hue", "lamp")},
        name="Reading lamp",
    )
    light = er.async_get(hass).async_get_or_create(
        "light",
        "hue",
        "lamp",
        suggested_object_id="reading",
        config_entry=entry,
        device_id=lamp.id,
    )
    hass.states.async_set("light.reading", "on", {"friendly_name": "Reading lamp"})

    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "dashboard-study": SimpleNamespace(
                url_path="dashboard-study", config={"title": "Study"}
            )
        }
    )
    await hass.async_block_till_done()
    return light


async def _written_down(hass: HomeAssistant, hass_storage: dict[str, Any]) -> Any:
    """Have the pending save go out, and return what landed on disk."""
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    return hass_storage[STORAGE_KEY]["data"]


async def _add(
    call: CallTool, user: MockUser, reference: str, text: str = _WHY
) -> dict[str, Any]:
    """Add a note, and return it as the tool shows it."""
    result = await call("spook__add_note", user, reference=reference, text=text)
    assert not result.error, result.data
    return result.data["note"]


@pytest.mark.usefixtures("house")
async def test_a_note_is_written_down_and_read(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note goes on an entity, and comes back with who wrote it."""
    result = await call(
        "spook__add_note", hass_admin_user, reference="light.reading", text=_WHY
    )

    assert not result.error
    assert result.data["action"] == "added"
    note = result.data["note"]
    assert note["kind"] == "entity"
    assert note["on"] == "light.reading"
    assert note["name"] == "Reading lamp"
    assert note["orphaned"] is False
    assert note["text"] == _WHY
    assert note["written_by"] == hass_admin_user.name
    assert "changed_at" not in note

    result = await call("spook__notes", hass_admin_user, reference="light.reading")
    assert not result.error
    assert result.data["total"] == 1
    assert result.data["notes"] == [note]
    assert "spook__add_note" in result.data["next"]


@pytest.mark.usefixtures("house")
async def test_writing_needs_a_signed_in_user(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test nothing is written without a user, and nothing read about people."""
    result = await call("spook__add_note", None, reference="light.reading", text=_WHY)
    assert result.error
    assert "no user" in result.data["error"]

    note = await _add(call, hass_admin_user, "light.reading")
    result = await call("spook__delete_note", None, note_id=note["note_id"])
    assert result.error

    # Each note says who wrote it.
    result = await call("spook__notes", None)
    assert result.error

    result = await call("spook__notes", hass_admin_user)
    assert result.data["total"] == 1


@pytest.mark.usefixtures("house")
async def test_writing_needs_an_administrator(
    hass_admin_user: MockUser, paulus: User, call: CallTool
) -> None:
    """Test somebody who is no administrator writes, changes and removes nothing."""
    result = await call("spook__add_note", paulus, reference="light.reading", text=_WHY)
    assert result.error
    assert "administrators only" in result.data["error"]

    note = await _add(call, hass_admin_user, "light.reading")
    result = await call(
        "spook__add_note", paulus, note_id=note["note_id"], text="Mine now."
    )
    assert result.error
    result = await call("spook__delete_note", paulus, note_id=note["note_id"])
    assert result.error

    result = await call("spook__notes", hass_admin_user)
    assert [each["text"] for each in result.data["notes"]] == [_WHY]


async def test_a_note_survives_a_rename(
    hass: HomeAssistant,
    house: er.RegistryEntry,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test a note follows the entity, not the entity ID it had."""
    await _add(call, hass_admin_user, "light.reading")

    er.async_get(hass).async_update_entity(
        house.entity_id, new_entity_id="light.study_reading"
    )
    await hass.async_block_till_done()

    result = await call(
        "spook__notes", hass_admin_user, reference="light.study_reading"
    )
    assert result.data["total"] == 1
    note = result.data["notes"][0]
    assert note["on"] == "light.study_reading"
    assert note["orphaned"] is False


async def test_a_note_on_an_automation_survives_a_rename(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note on an automation is kept by the ID it was made with.

    Its registry entry can go and come back with another registry ID, the
    automation is still the same one.
    """
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "evening",
                "alias": "Evening",
                "triggers": [{"trigger": "event", "event_type": "go"}],
                "actions": [],
            }
        },
    )
    await hass.async_block_till_done()

    note = await _add(call, hass_admin_user, "automation.evening")
    assert note["kind"] == "automation"
    assert (await async_get_notes(hass)).async_get(note["note_id"]).target == (
        "evening"
    )

    er.async_get(hass).async_update_entity(
        "automation.evening", new_entity_id="automation.dusk"
    )
    await hass.async_block_till_done()

    result = await call("spook__notes", hass_admin_user, reference="automation.dusk")
    assert [each["on"] for each in result.data["notes"]] == ["automation.dusk"]


async def test_a_note_on_something_gone_is_kept_and_orphaned(
    hass: HomeAssistant,
    house: er.RegistryEntry,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test removing the thing keeps the note, marked, with what it was."""
    await _add(call, hass_admin_user, "light.reading")
    study = await _add(call, hass_admin_user, "study", "The radiator is broken.")

    er.async_get(hass).async_remove(house.entity_id)
    hass.states.async_remove("light.reading")
    ar.async_get(hass).async_delete(study["on"])
    await hass.async_block_till_done()

    result = await call("spook__notes", hass_admin_user)
    assert len(result.data["notes"]) == result.data["total"]
    for note in result.data["notes"]:
        assert note["orphaned"] is True
        assert note["on"] is None
    assert {note["was"] for note in result.data["notes"]} == {
        "light.reading",
        "Study",
    }
    assert "spook__delete_note" in result.data["next"]

    # Found by what it was known as, now that it is not there to find.
    result = await call("spook__notes", hass_admin_user, reference="light.reading")
    assert not result.error
    assert [note["text"] for note in result.data["notes"]] == [_WHY]


@pytest.mark.usefixtures("house")
async def test_notes_survive_a_reload_of_the_store(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    call: CallTool,
) -> None:
    """Test the notes are on disk, not only in memory."""
    note = await _add(call, hass_admin_user, "light.reading")

    stored = await _written_down(hass, hass_storage)
    assert [each["text"] for each in stored["notes"]] == [_WHY]
    assert stored["notes"][0]["written_by"] == hass_admin_user.id

    # Read from disk again, the way a restart of Home Assistant does.
    hass.data.pop(DATA_NOTES)
    result = await call("spook__notes", hass_admin_user)
    assert result.data["notes"] == [note]


@pytest.mark.parametrize(
    "stored",
    [
        None,
        ["not", "a", "mapping"],
        {"notes": "not a list"},
        {"notes": [{"note_id": "broken"}, 42]},
    ],
)
async def test_a_damaged_store_starts_empty(
    hass: HomeAssistant, hass_storage: dict[str, Any], stored: Any
) -> None:
    """Test a file that was edited by hand or damaged does not stop Spook."""
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": stored}

    assert (await async_get_notes(hass)).async_all() == []


@pytest.mark.usefixtures("house")
async def test_limit_is_honoured(
    hass_admin_user: MockUser, call: CallTool, freezer: FrozenDateTimeFactory
) -> None:
    """Test the limit cuts the list, newest first, and the total and next say so."""
    for number in range(_MORE):
        await _add(call, hass_admin_user, "light.reading", f"Reason {number}.")
        freezer.tick(1)

    result = await call("spook__notes", hass_admin_user, limit=_LIMIT)

    assert result.data["total"] == _MORE
    assert [note["text"] for note in result.data["notes"]] == [
        f"Reason {_MORE - 1}.",
        f"Reason {_MORE - 2}.",
    ]
    assert f"limit of {_MORE}" in result.data["next"]


async def test_a_yaml_entity_given_a_unique_id_keeps_its_notes(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note kept by entity ID moves to the registry ID once there is one.

    From then on, a rename keeps it.
    """
    hass.states.async_set("light.yaml", "on")
    note = await _add(call, hass_admin_user, "light.yaml")
    assert (await async_get_notes(hass)).async_get(note["note_id"]).kind == "entity_id"

    # Given a unique ID, the entity is registered under the same entity ID.
    hass.states.async_remove("light.yaml")
    entity_registry = er.async_get(hass)
    entry = entity_registry.async_get_or_create(
        "light", "template", "yaml", suggested_object_id="yaml"
    )
    assert entry.entity_id == "light.yaml"

    result = await call("spook__notes", hass_admin_user, reference="light.yaml")
    assert [each["note_id"] for each in result.data["notes"]] == [note["note_id"]]
    moved = (await async_get_notes(hass)).async_get(note["note_id"])
    assert (moved.kind, moved.target) == ("entity", entry.id)

    entity_registry.async_update_entity("light.yaml", new_entity_id="light.renamed")
    result = await call("spook__notes", hass_admin_user, reference="light.renamed")
    assert [each["on"] for each in result.data["notes"]] == ["light.renamed"]


async def test_a_note_on_a_scene_survives_a_rename(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a scene is kept by the ID it was made with.

    A scene from the editor is registered under Home Assistant's own
    platform, not under `scene`.
    """
    assert await async_setup_component(
        hass, "scene", {"scene": {"id": "movie", "name": "Movie", "entities": {}}}
    )
    await hass.async_block_till_done()

    note = await _add(call, hass_admin_user, "scene.movie")
    assert note["kind"] == "scene"
    stored = (await async_get_notes(hass)).async_get(note["note_id"])
    assert (stored.kind, stored.target) == ("scene", "movie")

    er.async_get(hass).async_update_entity("scene.movie", new_entity_id="scene.film")
    await hass.async_block_till_done()

    result = await call("spook__notes", hass_admin_user, reference="scene.film")
    assert [each["on"] for each in result.data["notes"]] == ["scene.film"]
    assert result.data["notes"][0]["orphaned"] is False


async def test_no_state_is_no_answer_until_its_integration_is_loaded(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an entity without a registry entry is not orphaned while unseen.

    Before its integration is loaded, a missing state says nothing.
    """
    hass.states.async_set("light.yaml", "on")
    await _add(call, hass_admin_user, "light.yaml")
    hass.states.async_remove("light.yaml")

    result = await call("spook__notes", hass_admin_user)
    assert result.data["notes"][0]["orphaned"] is None
    assert "spook__delete_note" not in result.data["next"]

    hass.config.components.add("light")
    result = await call("spook__notes", hass_admin_user)
    assert result.data["notes"][0]["orphaned"] is True


async def test_a_damaged_note_survives_a_later_write(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_storage: dict[str, Any],
    call: CallTool,
) -> None:
    """Test what cannot be read is written back as it was, never dropped."""
    damaged = {"note_id": "from-a-newer-spook", "kind": "garden"}
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "minor_version": 1,
        "key": STORAGE_KEY,
        "data": {"notes": [damaged]},
    }
    hass.states.async_set("light.yaml", "on")

    await _add(call, hass_admin_user, "light.yaml")

    stored = await _written_down(hass, hass_storage)
    assert damaged in stored["notes"]
    assert len([each for each in stored["notes"] if each != damaged]) == 1


async def test_an_orphaned_dashboard_note_is_found_by_its_url_path(
    hass: HomeAssistant,
    house: er.RegistryEntry,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test a note on a removed dashboard is found by the URL path it had."""
    await _add(call, hass_admin_user, "dashboard-study", "For the tablet.")
    hass.data["lovelace"].dashboards.clear()

    result = await call("spook__notes", hass_admin_user, reference="dashboard-study")

    assert not result.error
    assert [note["orphaned"] for note in result.data["notes"]] == [True]


@pytest.mark.usefixtures("house")
async def test_the_old_name_is_only_looked_up_for_its_kind(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note found by its old name is one of the kind asked for."""
    await _add(call, hass_admin_user, "light.reading")
    er.async_get(hass).async_remove("light.reading")
    hass.states.async_remove("light.reading")

    result = await call(
        "spook__notes", hass_admin_user, reference="light.reading", kind="area"
    )
    assert result.error

    result = await call(
        "spook__notes", hass_admin_user, reference="light.reading", kind="entity"
    )
    assert len(result.data["notes"]) == 1


@pytest.mark.usefixtures("house")
async def test_the_old_name_is_not_looked_up_when_more_than_one_goes_by_it(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a name two things share is for the model to settle, notes or not."""
    await _add(call, hass_admin_user, "study", "Cold.")
    lr.async_get(hass).async_create("Study")

    result = await call("spook__notes", hass_admin_user, reference="Study")

    assert result.error
    assert "More than one" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_an_area_made_again_with_the_same_id_has_the_notes(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test an area made again under the same ID gets the notes of the old one.

    On purpose: for everything that points at it, it is the same area again.
    """
    await _add(call, hass_admin_user, "study", "Cold.")
    area_registry = ar.async_get(hass)
    area_registry.async_delete("study")
    assert area_registry.async_create("Study").id == "study"

    result = await call("spook__notes", hass_admin_user, reference="study")

    assert [note["orphaned"] for note in result.data["notes"]] == [False]


@pytest.mark.usefixtures("house")
async def test_a_note_is_written_over(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    hass_owner_user: MockUser,
    call: CallTool,
) -> None:
    """Test a note is written over in place, saying who changed it."""
    note = await _add(call, hass_admin_user, "light.reading")

    result = await call(
        "spook__add_note",
        hass_owner_user,
        note_id=note["note_id"],
        text="The study needs light to read by.",
    )

    assert not result.error
    assert result.data["action"] == "changed"
    changed = result.data["note"]
    assert changed["note_id"] == note["note_id"]
    assert changed["text"] == "The study needs light to read by."
    assert changed["written_by"] == hass_admin_user.name
    assert changed["changed_by"] == hass_owner_user.name
    assert len((await async_get_notes(hass)).async_all()) == 1


@pytest.mark.usefixtures("house")
async def test_a_note_stays_on_its_thing(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test writing a note over on another thing is refused."""
    note = await _add(call, hass_admin_user, "light.reading")

    result = await call(
        "spook__add_note",
        hass_admin_user,
        note_id=note["note_id"],
        reference="study",
        text="Moved.",
    )

    assert result.error
    assert "spook__delete_note" in result.data["error"]


@pytest.mark.usefixtures("house")
async def test_the_same_note_twice_is_one(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a call made twice does not write the note down twice."""
    await _add(call, hass_admin_user, "light.reading")

    result = await call(
        "spook__add_note", hass_admin_user, reference="light.reading", text=_WHY
    )

    assert result.data["action"] == "already_there"
    assert len((await async_get_notes(hass)).async_all()) == 1


@pytest.mark.usefixtures("house")
async def test_unknown_things_and_notes_are_refused(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note on nothing, or a note that is not there, is an error."""
    result = await call(
        "spook__add_note", hass_admin_user, reference="light.nope", text=_WHY
    )
    assert result.error

    result = await call("spook__add_note", hass_admin_user, text=_WHY)
    assert result.error

    result = await call(
        "spook__add_note", hass_admin_user, note_id="nope", text="Changed."
    )
    assert result.error

    result = await call("spook__delete_note", hass_admin_user, note_id="nope")
    assert result.error

    result = await call("spook__notes", hass_admin_user, reference="light.nope")
    assert result.error


@pytest.mark.usefixtures("house")
async def test_too_long_a_note_is_refused(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note stays a note."""
    with pytest.raises(Exception, match="length"):
        await call(
            "spook__add_note",
            hass_admin_user,
            reference="light.reading",
            text="x" * (MAX_NOTE_LENGTH + 1),
        )


@pytest.mark.usefixtures("house")
async def test_a_note_is_deleted(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a note goes, and the answer says what it said."""
    note = await _add(call, hass_admin_user, "light.reading")

    result = await call("spook__delete_note", hass_admin_user, note_id=note["note_id"])

    assert not result.error
    assert result.data == {"action": "deleted", "note": note}
    assert (await async_get_notes(hass)).async_all() == []


async def test_notes_on_a_device_and_a_dashboard(
    hass: HomeAssistant,
    house: er.RegistryEntry,
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test a note goes on a device by its name, and on a dashboard."""
    device = await _add(call, hass_admin_user, "Reading lamp", "A gift.")
    assert device["kind"] == "device"
    assert device["on"] == house.device_id

    dashboard = await _add(call, hass_admin_user, "dashboard-study", "For the tablet.")
    assert dashboard["kind"] == "dashboard"
    assert dashboard["name"] == "Study"

    # The kind settles a name two kinds of thing share.
    lr.async_get(hass).async_create("Study")
    result = await call(
        "spook__add_note", hass_admin_user, reference="Study", text="Cold."
    )
    assert result.error
    result = await call(
        "spook__add_note", hass_admin_user, reference="Study", text="Cold.", kind="area"
    )
    assert result.data["note"]["kind"] == "area"


async def test_a_dashboard_that_cannot_be_looked_at_is_not_orphaned(
    hass: HomeAssistant,
    house: er.RegistryEntry,  # noqa: ARG001 # pylint: disable=unused-argument
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test a note on a dashboard is not called orphaned when nobody can look."""
    await _add(call, hass_admin_user, "dashboard-study", "For the tablet.")
    del hass.data["lovelace"]

    result = await call("spook__notes", hass_admin_user)

    assert result.data["notes"][0]["orphaned"] is None


@pytest.mark.usefixtures("house")
async def test_describe_shows_the_notes(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test spook__describe shows the notes on a thing, and none when none."""
    # The stand-in for the dashboard holds nothing for describe to read.
    hass.data["lovelace"] = SimpleNamespace(dashboards={})

    result = await call("spook__describe", hass_admin_user, reference="light.reading")
    assert "notes" not in result.data

    note = await _add(call, hass_admin_user, "light.reading")
    result = await call("spook__describe", hass_admin_user, reference="light.reading")
    assert result.data["notes"] == [note]
