"""Tests for the spook__remove_reference tool.

`light.old_lamp` is a member of a light group and a min/max helper made in
the UI, and is set by a scene made in the UI. An automation turns it on.
Whether Spook takes it out depends on one thing only: whether Home
Assistant says it removed it. Not being there is no proof.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_mock_service

from homeassistant.config import async_hass_config_yaml
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

from custom_components.spook.usage import reference_fixing
from custom_components.spook.usage import reference_removing
from custom_components.spook.references.entity_renames import async_setup_entity_renames
import pytest
from tests.ectoplasms.homeassistant.tools.conftest import confirming
from tests.repair_helpers import async_delete_entity

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_NAME = "spook__remove_reference"
_GONE = "light.old_lamp"

_CONFIGURATION = """
automation: !include automations.yaml
scene: !include scenes.yaml
"""

_AUTOMATIONS = """
- id: "1700000000000"
  alias: Lamp on
  triggers:
    - trigger: state
      entity_id: light.hall
  actions:
    - action: light.turn_on
      target:
        entity_id: light.old_lamp
"""

_SCENES = """
- id: "1700000000001"
  name: Evening
  entities:
    light.old_lamp: "on"
    light.hall: "on"
- id: "1700000000002"
  name: Lamp only
  entities:
    light.old_lamp: "off"
"""


@pytest.fixture
def call(call: CallTool) -> CallTool:
    """Confirm the way a model does: with the token of the list it was shown."""
    return confirming(call)


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Give each test a configuration folder of its own, to write in."""
    for name, contents in {
        "configuration.yaml": _CONFIGURATION,
        "automations.yaml": _AUTOMATIONS,
        "scenes.yaml": _SCENES,
    }.items():
        (tmp_path / name).write_text(contents, encoding="utf-8")
    return str(tmp_path)


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Load the house, with the lamp in a group, a helper and two scenes."""
    for entity_id in ("light.hall", "light.desk", "sensor.one", "sensor.two"):
        hass.states.async_set(entity_id, "on" if entity_id.startswith("light") else "1")
    for action in ("turn_on", "turn_off"):
        async_mock_service(hass, "light", action)

    config = await async_hass_config_yaml(hass)
    for domain in ("automation", "scene", "group"):
        assert await async_setup_component(hass, domain, config)

    group = MockConfigEntry(
        domain="group",
        title="Living",
        options={
            "group_type": "light",
            "name": "Living",
            "entities": ["light.hall", _GONE, "light.desk"],
            "hide_members": False,
        },
    )
    group.add_to_hass(hass)
    assert await hass.config_entries.async_setup(group.entry_id)

    MockConfigEntry(
        domain="min_max",
        title="Brightest",
        options={
            "name": "Brightest",
            "entity_ids": ["sensor.one", "sensor.two", _GONE],
            "type": "max",
        },
    ).add_to_hass(hass)
    await hass.async_block_till_done()


def _text(hass: HomeAssistant, name: str) -> str:
    """Return one of the files in the configuration folder, as written."""
    return Path(hass.config.path(name)).read_text(encoding="utf-8")


def _group(hass: HomeAssistant) -> MockConfigEntry:
    """Return the light group."""
    return hass.config_entries.async_entries("group")[0]


def _min_max(hass: HomeAssistant) -> MockConfigEntry:
    """Return the min/max helper."""
    return hass.config_entries.async_entries("min_max")[0]


def _scenes(hass: HomeAssistant) -> Any:
    """Return what the editor's scene file holds now."""
    return load_yaml(hass.config.path("scenes.yaml"))


def _by_place(data: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    """Return the places, by kind and ID."""
    return {(place["kind"], place["id"]): place for place in data["places"]}


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User
) -> None:
    """Test a user who is not an administrator takes nothing out."""
    async_delete_entity(hass, _GONE)

    result = await call(_NAME, paulus, entity_id=_GONE, confirm=True)

    assert result.error
    assert "administrators" in result.data["error"]
    assert _GONE in _group(hass).options["entities"]


async def test_refused_without_a_user(hass: HomeAssistant, call: CallTool) -> None:
    """Test a request without a user takes nothing out."""
    async_delete_entity(hass, _GONE)

    result = await call(_NAME, None, entity_id=_GONE, confirm=True)

    assert result.error
    assert "no user" in result.data["error"]
    assert _GONE in _group(hass).options["entities"]


async def test_absence_is_not_proof(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity that is only not there is refused, and stays everywhere.

    It may just not be there yet, like one of an integration still setting up.
    """
    result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    assert result.error
    assert "no record of removing" in result.data["error"]
    assert _GONE in _group(hass).options["entities"]
    assert _GONE in _min_max(hass).options["entity_ids"]
    assert _GONE in _scenes(hass)[0]["entities"]


async def test_one_that_is_there_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity that is there is not taken out of anything."""
    hass.states.async_set(_GONE, "on")

    result = await call(_NAME, hass_admin_user, entity_id=_GONE)

    assert result.error
    assert "is there" in result.data["error"]


async def test_the_dry_run_changes_nothing(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test without confirm every place is listed, and none is changed."""
    async_delete_entity(hass, _GONE)
    scenes = _text(hass, "scenes.yaml")

    result = await call(_NAME, hass_admin_user, entity_id=_GONE)

    assert not result.error
    assert result.data["action"] == "nothing_changed"
    places = _by_place(result.data)
    assert places["group", "light.living"]["status"] == "would_change"
    assert places["helper", _min_max(hass).entry_id]["status"] == "would_change"
    assert places["scene", "scene.evening"]["status"] == "would_change"
    assert _GONE in _group(hass).options["entities"]
    assert _text(hass, "scenes.yaml") == scenes


async def test_confirm_takes_it_out_of_each_place(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test confirming takes the member out of a group, a helper and a scene.

    And leaves alone what only a person can rewrite, or what would not
    work without it, saying why.
    """
    async_delete_entity(hass, _GONE)

    result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)
    await hass.async_block_till_done()

    assert not result.error
    assert result.data["action"] == "removed"
    places = _by_place(result.data)

    assert places["group", "light.living"]["status"] == "changed"
    assert _group(hass).options["entities"] == ["light.hall", "light.desk"]
    assert hass.states.get("light.living").attributes["entity_id"] == [
        "light.hall",
        "light.desk",
    ]

    assert places["helper", _min_max(hass).entry_id]["status"] == "changed"
    assert _min_max(hass).options["entity_ids"] == ["sensor.one", "sensor.two"]

    assert places["scene", "scene.evening"]["status"] == "changed"
    assert _scenes(hass)[0]["entities"] == {"light.hall": "on"}

    # The only entity of a scene: the scene goes, or stays, not the lamp.
    lamp_only = places["scene", "scene.lamp_only"]
    assert lamp_only["status"] == "left_alone"
    assert "only entity" in lamp_only["why"]
    assert _scenes(hass)[1]["entities"] == {_GONE: "off"}

    automation = places["automation", "automation.lamp_on"]
    assert automation["status"] == "left_alone"
    assert "spook__save_config" in automation["why"]


async def test_a_renamed_entity_is_replaced_not_removed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a member that was renamed points at replacing it instead."""
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "light", "test", "lamp", suggested_object_id="old_lamp"
    )
    await hass.async_block_till_done()
    await async_setup_entity_renames(hass)
    registry.async_update_entity(_GONE, new_entity_id="light.new_lamp")
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user, entity_id=_GONE)

    assert result.error
    assert "spook__replace_reference" in result.data["error"]


async def test_the_limit_cuts_the_list_but_not_the_totals(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test limit caps the places listed, while the totals count them all."""
    async_delete_entity(hass, _GONE)

    result = await call(_NAME, hass_admin_user, entity_id=_GONE, limit=1)

    assert len(result.data["places"]) == 1
    assert sum(result.data["totals"].values()) > 1
    assert "list again with a limit" in result.data["next"]


async def test_a_cut_list_cannot_be_confirmed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a list cut at the limit gets no token, so a confirm is refused."""
    async_delete_entity(hass, _GONE)

    result = await call(_NAME, hass_admin_user, entity_id=_GONE, limit=1, confirm=True)

    assert result.error
    assert "List again without confirm" in result.data["error"]
    assert _GONE in _group(hass).options["entities"]
    assert _GONE in _min_max(hass).options["entity_ids"]
    assert _GONE in _scenes(hass)[0]["entities"]


async def test_a_place_added_after_the_list_refuses_the_confirm(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a confirm changes nothing when the places are not the ones shown."""
    async_delete_entity(hass, _GONE)
    listed = await call(_NAME, hass_admin_user, entity_id=_GONE)
    later = MockConfigEntry(
        domain="min_max",
        title="Later",
        options={
            "name": "Later",
            "entity_ids": ["sensor.one", "sensor.two", _GONE],
            "type": "min",
        },
    )
    later.add_to_hass(hass)

    result = await call(
        _NAME, hass_admin_user, entity_id=_GONE, confirm=listed.data["confirm"]
    )

    assert result.error
    assert "Nothing was changed" in result.data["error"]
    assert _GONE in _group(hass).options["entities"]
    assert _GONE in _min_max(hass).options["entity_ids"]
    assert _GONE in later.options["entity_ids"]


async def test_the_token_changes_exactly_the_places_shown(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a confirm changes the places the list said would change, no more."""
    async_delete_entity(hass, _GONE)
    listed = await call(_NAME, hass_admin_user, entity_id=_GONE)
    shown = {
        (place["kind"], place["id"])
        for place in listed.data["places"]
        if place["status"] == "would_change"
    }

    result = await call(
        _NAME, hass_admin_user, entity_id=_GONE, confirm=listed.data["confirm"]
    )

    changed = {
        (place["kind"], place["id"])
        for place in result.data["places"]
        if place["status"] == "changed"
    }
    assert shown
    assert changed == shown


async def test_the_proof_is_asked_again_before_each_place(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entity that came back meanwhile is taken out of nothing.

    The tool checks the proof once when it is called. The list can sit in
    front of somebody for a while, so each place asks again before it is
    changed, and the answer then is the one that counts.
    """
    async_delete_entity(hass, _GONE)
    came_back = reference_removing.NoProofError(f"{_GONE} is there.")

    with patch.object(reference_removing, "async_check_removed", side_effect=came_back):
        result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    places = _by_place(result.data)
    for place in (
        ("group", "light.living"),
        ("helper", _min_max(hass).entry_id),
        ("scene", "scene.evening"),
    ):
        assert places[place]["status"] == "left_alone", place
        assert "is there" in places[place]["why"], place
    assert _GONE in _group(hass).options["entities"]
    assert _GONE in _min_max(hass).options["entity_ids"]
    assert _GONE in _scenes(hass)[0]["entities"]


async def test_one_that_comes_back_while_a_place_is_checked_stays(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the proof is asked last, after the scene is read under the lock.

    The lamp comes back while Home Assistant validates the scene without it,
    after every earlier check passed. It stays in the scene.
    """
    async_delete_entity(hass, _GONE)
    validate = reference_fixing.async_validate

    async def _comes_back(*args: Any, **kwargs: Any) -> Any:
        er.async_get(hass).async_get_or_create(
            "light", "spook_test", "old_lamp", suggested_object_id="old_lamp"
        )
        hass.states.async_set(_GONE, "on")
        return await validate(*args, **kwargs)

    with patch.object(reference_fixing, "async_validate", _comes_back):
        result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    # Back, it is no longer removed: which check says so first is beside
    # the point, only that it is asked after the scene was read.
    place = _by_place(result.data)["scene", "scene.evening"]
    assert place["status"] == "left_alone"
    assert "Nothing was changed" in place["why"]
    assert "count" not in place
    assert _GONE in _scenes(hass)[0]["entities"]


async def test_a_helper_keeping_only_the_registry_id_is_found(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a helper keeping the deleted lamp by its registry ID only.

    A min/max helper keeps a member by its entity registry ID as well. Once
    the entity is deleted that ID resolves to nothing, and is kept as written.
    """
    gone = async_delete_entity(hass, _GONE)
    by_id = MockConfigEntry(
        domain="min_max",
        title="Darkest",
        options={
            "name": "Darkest",
            "entity_ids": [gone.id, "sensor.one", "sensor.two"],
            "type": "min",
        },
    )
    by_id.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    assert _by_place(result.data)["helper", by_id.entry_id]["status"] == "changed"
    assert by_id.options["entity_ids"] == ["sensor.one", "sensor.two"]


async def test_members_are_counted_by_the_entity_they_are(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test one entity written two ways is one member, for the minimum.

    An entity ID and its entity registry ID are the same sensor. Without the
    lamp, the helper would work over that one only.
    """
    async_delete_entity(hass, _GONE)
    one = er.async_get(hass).async_get_or_create(
        "sensor", "spook_test", "one", suggested_object_id="one"
    )
    twice = MockConfigEntry(
        domain="min_max",
        title="Twice",
        options={
            "name": "Twice",
            "entity_ids": [one.entity_id, one.id, _GONE],
            "type": "max",
        },
    )
    twice.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    place = _by_place(result.data)["helper", twice.entry_id]
    assert place["status"] == "left_alone"
    assert "1 distinct members" in place["why"]
    assert twice.options["entity_ids"] == [one.entity_id, one.id, _GONE]


async def test_a_registry_id_that_is_back_is_never_taken_out(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the registry ID the lamp had is not taken out once it is in use again.

    The lamp comes back under another entity ID while Spook works, with the
    entity registry ID it had. The helper keeping that ID keeps it.
    """
    gone = async_delete_entity(hass, _GONE)
    by_id = MockConfigEntry(
        domain="min_max",
        title="Darkest",
        options={
            "name": "Darkest",
            "entity_ids": [gone.id, "sensor.one", "sensor.two"],
            "type": "min",
        },
    )
    by_id.add_to_hass(hass)

    proven = reference_removing.async_check_removed(hass, _GONE)
    registry = er.async_get(hass)

    def _back_under_another_name(*_args: Any) -> reference_removing.Removed:
        if (
            registry.async_get(_GONE) is None
            and registry.async_get("light.lamp_back") is None
        ):
            back = registry.async_get_or_create(
                "light", "spook_test", "old_lamp", suggested_object_id="old_lamp"
            )
            assert back.id == gone.id
            registry.async_update_entity(_GONE, new_entity_id="light.lamp_back")
        # The entity ID it had is proven gone still: only the registry ID is back.
        return proven

    with patch.object(
        reference_removing, "async_check_removed", side_effect=_back_under_another_name
    ):
        result = await call(_NAME, hass_admin_user, entity_id=_GONE, confirm=True)

    place = _by_place(result.data)["helper", by_id.entry_id]
    assert place["status"] == "left_alone"
    assert "there again" in place["why"]
    assert by_id.options["entity_ids"] == [gone.id, "sensor.one", "sensor.two"]
