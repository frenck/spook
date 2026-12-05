"""Tests for what Home Assistant refuses of a call before it acts.

Real fans and media players, with the actions Home Assistant registers for
them: what an entity supports, which fields hold entities, and the keys
an action takes are Home Assistant's own here, not a mock's. Where it
matters, the premise is pinned by a real call: Home Assistant refuses it.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    async_mock_service,
    setup_test_component_platform,
)

from homeassistant.components.fan import FanEntity, FanEntityFeature
from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.exceptions import ServiceNotSupported
from homeassistant.helpers import (
    area_registry as ar,
    config_validation as cv,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component
import probatio

from .conftest import automation, dry_run
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


class _Fan(FanEntity):
    """A fan that does what it supports."""

    _attr_should_poll = False

    def __init__(self, name: str, features: FanEntityFeature) -> None:
        """Set the fan up, off."""
        self._attr_name = name
        self._attr_unique_id = name
        self.entity_id = f"fan.{name}"
        self._attr_supported_features = features
        self._attr_is_on = False

    @property
    def is_on(self) -> bool:
        """Return whether it is on."""
        return bool(self._attr_is_on)

    async def async_turn_on(self, *_args: Any, **_kwargs: Any) -> None:
        """Turn on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class _Player(MediaPlayerEntity):
    """A media player that can join others."""

    _attr_should_poll = False
    _attr_state = MediaPlayerState.IDLE

    def __init__(
        self,
        name: str,
        features: MediaPlayerEntityFeature = MediaPlayerEntityFeature.GROUPING,
    ) -> None:
        """Set the player up, idle."""
        self._attr_name = name
        self._attr_unique_id = name
        self.entity_id = f"media_player.{name}"
        self._attr_supported_features = features


OFF_ONLY = FanEntityFeature.TURN_OFF
ON_ONLY = FanEntityFeature.TURN_ON


@pytest.fixture
async def fans(hass: HomeAssistant) -> None:
    """Set up fans and media players, a door, and Home Assistant's actions."""
    setup_test_component_platform(
        hass,
        "fan",
        [
            _Fan("attic", ON_ONLY),
            _Fan("loft", OFF_ONLY | ON_ONLY | FanEntityFeature.SET_SPEED),
            _Fan("shed", FanEntityFeature(0)),
        ],
    )
    setup_test_component_platform(
        hass,
        "media_player",
        [
            _Player("kitchen"),
            _Player("bedroom"),
            _Player("garage", MediaPlayerEntityFeature(0)),
            _Player("lounge", MediaPlayerEntityFeature.PLAY_MEDIA),
        ],
    )
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "fan", {"fan": {"platform": "test"}})
    assert await async_setup_component(
        hass, "media_player", {"media_player": {"platform": "test"}}
    )
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"guest": {"name": "Guest"}}}
    )
    hass.states.async_set("binary_sensor.door", "on")
    await hass.async_block_till_done()


pytestmark = pytest.mark.usefixtures("fans")


def _off(**target: Any) -> dict[str, Any]:
    """Return a fan.turn_off step."""
    return {"action": "fan.turn_off", "target": target}


def _is(entity_id: str, state: str) -> dict[str, Any]:
    """Return a state condition."""
    return {"condition": "state", "entity_id": entity_id, "state": state}


async def test_a_named_entity_without_the_feature_stops_the_run(
    hass: HomeAssistant,
) -> None:
    """Test a fan that cannot turn off refuses fan.turn_off, and the run stops."""
    answer = await dry_run(
        hass,
        automation(_off(entity_id="fan.attic"), _is("binary_sensor.door", "on")),
    )

    assert answer["ends"] == "error"
    assert answer["at"] == "action/0"
    assert answer["error"] == "fan.attic does not support fan.turn_off."
    assert answer["steps"][0]["refused_by"] == "fan.attic"

    # The premise: Home Assistant refuses it before it acts.
    with pytest.raises(ServiceNotSupported):
        await hass.services.async_call(
            "fan", "turn_off", {"entity_id": "fan.attic"}, blocking=True
        )


async def test_continue_on_error_passes_an_entity_without_the_feature(
    hass: HomeAssistant,
) -> None:
    """Test the refusal is an error continue_on_error lets pass."""
    answer = await dry_run(
        hass,
        automation(
            {**_off(entity_id="fan.attic"), "continue_on_error": True},
            _is("binary_sensor.door", "on"),
        ),
    )

    assert answer["ends"] == "finished"


async def test_one_refused_stops_the_call_for_all(hass: HomeAssistant) -> None:
    """Test Home Assistant refuses before any entity, the one that can too."""
    answer = await dry_run(hass, automation(_off(entity_id=["fan.loft", "fan.shed"])))

    assert answer["ends"] == "error"
    assert answer["steps"][0]["refused_by"] == "fan.shed"
    assert "entities" not in answer["steps"][0]


async def test_an_entity_brought_along_without_the_feature_is_passed_by(
    hass: HomeAssistant,
) -> None:
    """Test a fan an area brings along that cannot turn off is left alone."""
    area = ar.async_get(hass).async_create("Attic")
    entities = er.async_get(hass)
    for entity_id in ("fan.attic", "fan.loft"):
        entities.async_update_entity(entity_id, area_id=area.id)
    await hass.services.async_call(
        "fan", "turn_on", {"entity_id": "fan.loft"}, blocking=True
    )

    answer = await dry_run(hass, automation(_off(area_id=area.id)))

    assert answer["ends"] == "finished"
    assert answer["steps"][0]["entities"]["fan.attic"] == "passed_by"
    assert "changes" in answer["steps"][0]["entities"]["fan.loft"]

    # The premise: Home Assistant passes it by without an error.
    await hass.services.async_call(
        "fan", "turn_off", {"area_id": area.id}, blocking=True
    )
    assert hass.states.get("fan.loft").state == "off"


async def test_an_entity_with_the_feature_is_called(hass: HomeAssistant) -> None:
    """Test a fan that supports the action is judged as before."""
    answer = await dry_run(hass, automation(_off(entity_id="fan.loft")))

    assert answer["ends"] == "finished"
    assert answer["steps"][0]["entities"] == {"fan.loft": "already"}


async def test_the_feature_after_a_change_cannot_be_told(
    hass: HomeAssistant,
) -> None:
    """Test what a fan supports after an earlier step changes it is not known."""
    answer = await dry_run(
        hass,
        automation(
            {"action": "fan.turn_on", "target": {"entity_id": "fan.attic"}},
            _off(entity_id="fan.attic"),
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert answer["why"].startswith("whether fan.attic supports fan.turn_off")


async def test_an_unknown_entity_field_by_its_selector_taints_the_house(
    hass: HomeAssistant,
) -> None:
    """Test players nobody knows, joined by media_player.join, can be any.

    The field is group_members, no name with entity in it: what the action
    says of it, an entity selector, is what tells.
    """
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "media_player.join",
                "target": {"entity_id": "media_player.kitchen"},
                "data": {"group_members": "{{ trigger.to_state.attributes.join }}"},
            },
            _is("media_player.bedroom", "idle"),
        ),
    )

    assert answer["steps"][0]["data"].startswith("unknown: ")
    assert answer["ends"] == "cannot_tell"
    assert (
        answer["why"] == "it reads the house, after action/0 hands over group_members"
    )


async def test_an_unknown_field_that_holds_no_entities_taints_nothing_more(
    hass: HomeAssistant,
) -> None:
    """Test a percentage nobody knows leaves the rest of the house known."""
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "fan.set_percentage",
                "target": {"entity_id": "fan.loft"},
                "data": {"percentage": "{{ trigger.to_state.attributes.level }}"},
            },
            _is("media_player.bedroom", "idle"),
        ),
    )

    # A placeholder the schema refuses says nothing of the real value.
    assert answer["ends"] == "finished"


async def test_a_key_not_taken_next_to_unknown_data_stops_the_run(
    hass: HomeAssistant,
) -> None:
    """Test a key the action does not take is refused, whatever the rest."""
    for data in (
        {"brightness": 100, "note": "{{ trigger.to_state.state }}"},
        {"brightness": "{{ trigger.to_state.state }}"},
    ):
        answer = await dry_run(
            hass,
            automation(
                {
                    "action": "input_boolean.turn_on",
                    "target": {"entity_id": "input_boolean.guest"},
                    "data": data,
                }
            ),
        )

        assert answer["ends"] == "error", data
        assert "brightness" in answer["steps"][0]["invalid"]


async def test_what_the_schema_says_of_the_whole_cannot_be_told(
    hass: HomeAssistant,
) -> None:
    """Test a refusal of the data as a whole, next to unknown data, is not told.

    The placeholder for the value nobody knows may be what it refuses.
    """

    def _a_number(value: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(value.get("level"), int):
            message = "level is no number"
            raise probatio.Invalid(message)
        return value

    async_mock_service(
        hass,
        "spooky",
        "haunt",
        schema=probatio.All(
            cv.make_entity_service_schema({probatio.Optional("level"): object}),
            _a_number,
        ),
    )

    answer = await dry_run(
        hass,
        automation(
            {
                "action": "spooky.haunt",
                "target": {"entity_id": "fan.loft"},
                "data": {"level": "{{ trigger.to_state.state }}"},
            }
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["why"].startswith("whether the action takes its data is not known")


async def test_home_assistants_own_turn_off_hands_on_the_refusal(
    hass: HomeAssistant,
) -> None:
    """Test homeassistant.turn_off refuses a fan that cannot turn off.

    It hands the call on to fan.turn_off, naming every fan outright, also
    the ones an area brings along.
    """
    area = ar.async_get(hass).async_create("Attic")
    er.async_get(hass).async_update_entity("fan.attic", area_id=area.id)

    for target in ({"entity_id": "fan.attic"}, {"area_id": area.id}):
        answer = await dry_run(
            hass, automation({"action": "homeassistant.turn_off", "target": target})
        )

        assert answer["ends"] == "error", target
        assert answer["error"] == "fan.attic does not support fan.turn_off."

        # The premise: Home Assistant refuses it.
        with pytest.raises(ServiceNotSupported):
            await hass.services.async_call(
                "homeassistant", "turn_off", target, blocking=True
            )


async def test_the_other_domains_act_when_one_refuses(hass: HomeAssistant) -> None:
    """Test a refused domain leaves the others of homeassistant.turn_on acting."""
    step = {
        "action": "homeassistant.turn_on",
        "target": {"entity_id": ["fan.shed", "input_boolean.guest"]},
    }
    answer = await dry_run(
        hass,
        automation(
            {**step, "continue_on_error": True}, _is("input_boolean.guest", "on")
        ),
    )

    assert answer["steps"][0]["entities"]["fan.shed"] == "refuses"
    assert "changes" in answer["steps"][0]["entities"]["input_boolean.guest"]
    # The guest mode turns on all the same, so the condition is not known.
    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"

    # The premise: the refusal and the guest mode turned on, both.
    with pytest.raises(ServiceNotSupported):
        await hass.services.async_call(
            "homeassistant", "turn_on", step["target"], blocking=True
        )
    assert hass.states.get("input_boolean.guest").state == "on"


async def test_a_refusal_comes_before_unknown_entities_handed_over(
    hass: HomeAssistant,
) -> None:
    """Test a player that cannot join refuses, whoever it is asked to join.

    The players nobody knows would taint the house, but only once the call
    goes through: Home Assistant refuses it first.
    """
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "media_player.join",
                "target": {"entity_id": "media_player.garage"},
                "data": {"group_members": "{{ trigger.to_state.attributes.join }}"},
            }
        ),
    )

    assert answer["ends"] == "error"
    assert answer["error"] == "media_player.garage does not support media_player.join."


async def test_data_template_wins_over_data(hass: HomeAssistant) -> None:
    """Test a known value in data_template replaces an unknown one in data."""

    def _percentage(data: Any, data_template: Any) -> dict[str, Any]:
        return {
            "action": "fan.set_percentage",
            "target": {"entity_id": "fan.loft"},
            "data": {"percentage": data},
            "data_template": {"percentage": data_template},
        }

    known_last = await dry_run(
        hass, automation(_percentage("{{ trigger.to_state.state }}", 150))
    )
    unknown_last = await dry_run(
        hass, automation(_percentage(150, "{{ trigger.to_state.state }}"))
    )

    assert known_last["ends"] == "error"
    assert "percentage" in known_last["steps"][0]["invalid"]
    # The 150 is replaced by what nobody knows.
    assert unknown_last["ends"] == "finished"
    assert unknown_last["steps"][0]["data"].startswith("unknown: ")


async def test_the_feature_of_a_changed_entity_cannot_be_told(
    hass: HomeAssistant,
) -> None:
    """Test a changed entity named outright cannot be held to its features now.

    Features can come and go with the state, like a media player that can
    pause only while it plays. So even a fan that can turn off now, after a
    step turned it on, is not known to: cannot_tell is the honest answer,
    also where a cover opens and then is set to a position.
    """
    answer = await dry_run(
        hass,
        automation(
            {"action": "fan.turn_on", "target": {"entity_id": "fan.loft"}},
            _off(entity_id="fan.loft"),
        ),
    )

    assert answer["ends"] == "cannot_tell"
    assert answer["at"] == "action/1"
    assert answer["why"].startswith("whether fan.loft supports fan.turn_off")


async def test_unknown_media_keeps_its_mapping(hass: HomeAssistant) -> None:
    """Test media nobody fully knows is still a mapping for play_media.

    Home Assistant lifts the fields out of `media` only when it is a
    mapping: a placeholder for all of it would leave `media` as a key the
    action does not take.
    """
    answer = await dry_run(
        hass,
        automation(
            {
                "action": "media_player.play_media",
                "target": {"entity_id": "media_player.lounge"},
                "data": {
                    "media": {
                        "media_content_type": "music",
                        "media_content_id": "{{ trigger.to_state.state }}",
                    }
                },
            }
        ),
    )

    assert answer["ends"] == "finished"
    assert answer["steps"][0]["data"].startswith("unknown: ")
