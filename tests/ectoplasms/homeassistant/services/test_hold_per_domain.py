"""Tests for the turn_on_for and turn_off_for actions a domain has for itself.

`light.turn_on_for`, `switch.turn_off_for` and the rest share everything
with `homeassistant.turn_on_for`, which is tested on its own. What is theirs
alone is that each holds its own domain and nothing else.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import importlib
from typing import TYPE_CHECKING

from homeassistant.components.fan import FanEntityFeature
from homeassistant.components.media_player import MediaPlayerEntityFeature
from homeassistant.components.siren import SirenEntityFeature
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import (
    area_registry as ar,
    config_validation as cv,
    entity_registry as er,
)
from homeassistant.setup import async_setup_component
import pytest

from .conftest import (
    BULB,
    HALLWAY,
    PORCH,
    async_pass,
    async_restart_the_register,
    async_set_up_lights,
    register,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceCall

FIFTEEN_MINUTES = {"minutes": 15}
A_BIT_LONGER = timedelta(minutes=16)

KITCHEN_SWITCH = "switch.kitchen"

# What each domain needs an entity to support before it may be switched both
# ways. The rest switch anything of theirs.
SWITCHING_BOTH_WAYS = {
    "fan": FanEntityFeature.TURN_ON | FanEntityFeature.TURN_OFF,
    "media_player": (
        MediaPlayerEntityFeature.TURN_ON | MediaPlayerEntityFeature.TURN_OFF
    ),
    "siren": SirenEntityFeature.TURN_ON | SirenEntityFeature.TURN_OFF,
}

# The domains Home Assistant has no cheap real entity for in a test. Their
# `turn_on` and `turn_off` are stood in for by ones that move the state, the
# way an entity reporting back would.
STOOD_IN_FOR = ("fan", "humidifier", "media_player", "remote", "siren", "switch")


def _async_stand_in(
    hass: HomeAssistant, entity_id: str, state: str
) -> list[ServiceCall]:
    """Set up an entity whose domain's actions move it, and count the calls."""
    domain = entity_id.split(".", maxsplit=1)[0]
    attributes = {"supported_features": SWITCHING_BOTH_WAYS.get(domain, 0)}
    calls: list[ServiceCall] = []

    async def _turn(call: ServiceCall) -> None:
        calls.append(call)
        for target in call.data["entity_id"]:
            hass.states.async_set(
                target, call.service.removeprefix("turn_"), attributes
            )

    for service in ("turn_on", "turn_off"):
        hass.services.async_register(
            domain, service, _turn, schema=cv.make_entity_service_schema({})
        )

    hass.config.components.add(domain)
    hass.states.async_set(entity_id, state, attributes)

    return calls


def _async_register_actions(hass: HomeAssistant, domain: str) -> None:
    """Register both actions of a domain, the way Spook does at setup."""
    for service in ("turn_on_for", "turn_off_for"):
        module = importlib.import_module(
            f"custom_components.spook.ectoplasms.{domain}.services.{service}"
        )
        assert module.SpookService(hass).async_register(), f"{domain} not loaded"


async def _async_set_up_light_holding(hass: HomeAssistant) -> list[ServiceCall]:
    """Set up the lights, a kitchen switch that is off, and the light actions.

    The switch is in the entity registry, so it can be put in an area.
    """
    assert await async_setup_component(hass, "homeassistant", {})
    await async_set_up_lights(hass)
    er.async_get(hass).async_get_or_create(
        "switch", "test", "kitchen", suggested_object_id="kitchen"
    )
    switch_calls = _async_stand_in(hass, KITCHEN_SWITCH, "off")

    await async_restart_the_register(hass)
    _async_register_actions(hass, "light")
    await hass.async_block_till_done()

    return switch_calls


@pytest.mark.parametrize("service", ["turn_on_for", "turn_off_for"])
async def test_something_of_another_domain_named_outright_is_refused(
    hass: HomeAssistant, service: str
) -> None:
    """A switch named to `light.turn_on_for` is a mistake, and the call says so.

    Nothing moves: not the switch, and not the light named next to it.
    """
    switch_calls = await _async_set_up_light_holding(hass)

    with pytest.raises(ServiceValidationError) as refused:
        await hass.services.async_call(
            "light",
            service,
            {
                "entity_id": [PORCH, HALLWAY, KITCHEN_SWITCH],
                "duration": FIFTEEN_MINUTES,
            },
            blocking=True,
        )

    assert refused.value.translation_key == "hold_other_domain"
    assert refused.value.translation_placeholders == {
        "entity_id": KITCHEN_SWITCH,
        "domain": "light",
    }
    assert not switch_calls
    assert hass.states.get(PORCH).state == "off"
    assert hass.states.get(HALLWAY).state == "on"
    assert not register(hass).async_held()

    register(hass).async_stop()


async def test_a_group_helper_of_another_domain_named_outright_is_refused(
    hass: HomeAssistant,
) -> None:
    """A light group named to `switch.turn_on_for` is the same mistake.

    Opened up, its lamps would be passed over as picked up, and the switch
    named next to it held, so the domain is read before that.
    """
    assert await async_setup_component(
        hass,
        "light",
        {"light": [{"platform": "group", "name": "lamps", "entities": [PORCH]}]},
    )
    switch_calls = await _async_set_up_light_holding(hass)
    _async_register_actions(hass, "switch")
    await hass.async_block_till_done()

    with pytest.raises(ServiceValidationError) as refused:
        await hass.services.async_call(
            "switch",
            "turn_on_for",
            {
                "entity_id": ["light.lamps", KITCHEN_SWITCH],
                "duration": FIFTEEN_MINUTES,
            },
            blocking=True,
        )

    assert refused.value.translation_key == "hold_other_domain"
    assert refused.value.translation_placeholders["entity_id"] == "light.lamps"
    assert not switch_calls
    assert not register(hass).async_held()

    register(hass).async_stop()


async def test_another_domain_left_out_through_its_group_is_not_refused(
    hass: HomeAssistant,
) -> None:
    """A switch excluded through a switch group is not named, so no mistake."""
    assert await async_setup_component(
        hass,
        "switch",
        {
            "switch": [
                {"platform": "group", "name": "excluded", "entities": [KITCHEN_SWITCH]}
            ]
        },
    )
    switch_calls = await _async_set_up_light_holding(hass)
    await hass.async_block_till_done()
    assert hass.states.get("switch.excluded") is not None

    await hass.services.async_call(
        "light",
        "turn_on_for",
        {
            "entity_id": [PORCH, KITCHEN_SWITCH],
            "exclude": {"entity_id": "switch.excluded"},
            "duration": FIFTEEN_MINUTES,
        },
        blocking=True,
    )
    await hass.async_block_till_done()

    assert set(register(hass).async_held()) == {PORCH}
    assert not switch_calls

    register(hass).async_stop()


async def test_an_old_style_group_named_outright_is_not_refused(
    hass: HomeAssistant,
) -> None:
    """It belongs to no domain of its own, so only its members are judged."""
    switch_calls = await _async_set_up_light_holding(hass)
    _async_register_actions(hass, "switch")
    assert await async_setup_component(
        hass, "group", {"group": {"outside": {"entities": [PORCH, KITCHEN_SWITCH]}}}
    )
    await hass.async_block_till_done()

    await hass.services.async_call(
        "switch",
        "turn_on_for",
        {"entity_id": "group.outside", "duration": FIFTEEN_MINUTES},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert set(register(hass).async_held()) == {KITCHEN_SWITCH}
    assert len(switch_calls) == 1
    assert hass.states.get(PORCH).state == "off"

    register(hass).async_stop()


async def test_an_area_holds_only_the_domains_own(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """The kitchen switch in the same room is passed over, not refused."""
    switch_calls = await _async_set_up_light_holding(hass)

    entities = er.async_get(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")
    for entity_id in (PORCH, BULB, KITCHEN_SWITCH):
        entities.async_update_entity(entity_id, area_id=kitchen.id)

    await hass.services.async_call(
        "light",
        "turn_on_for",
        {"area_id": kitchen.id, "duration": FIFTEEN_MINUTES},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert hass.states.get(PORCH).state == "on"
    assert hass.states.get(BULB).state == "on"
    assert set(register(hass).async_held()) == {PORCH, BULB}
    assert not switch_calls, "it held the switch in the room as well"

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(PORCH).state == "off"
    assert not switch_calls

    register(hass).async_stop()


async def test_a_mixed_group_gives_only_the_domains_own(
    hass: HomeAssistant,
) -> None:
    """An old-style group with a light and a switch in it holds the light."""
    switch_calls = await _async_set_up_light_holding(hass)
    assert await async_setup_component(
        hass, "group", {"group": {"outside": {"entities": [PORCH, KITCHEN_SWITCH]}}}
    )
    await hass.async_block_till_done()

    await hass.services.async_call(
        "light",
        "turn_on_for",
        {"entity_id": "group.outside", "duration": FIFTEEN_MINUTES},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert hass.states.get(PORCH).state == "on"
    assert set(register(hass).async_held()) == {PORCH}
    assert not switch_calls

    register(hass).async_stop()


async def test_rights_are_only_asked_for_what_is_held(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Allowed the lights and not the switch, the room's lights are held.

    The switch is passed over before anybody's rights come into it, so it
    cannot refuse a call that was never going to touch it.
    """
    switch_calls = await _async_set_up_light_holding(hass)
    hass_read_only_user.mock_policy({"entities": {"domains": {"light": True}}})

    entities = er.async_get(hass)
    kitchen = ar.async_get(hass).async_create("Kitchen")
    for entity_id in (PORCH, KITCHEN_SWITCH):
        entities.async_update_entity(entity_id, area_id=kitchen.id)

    await hass.services.async_call(
        "light",
        "turn_on_for",
        {"area_id": kitchen.id, "duration": FIFTEEN_MINUTES},
        blocking=True,
        context=Context(user_id=hass_read_only_user.id),
    )
    await hass.async_block_till_done()

    assert hass.states.get(PORCH).state == "on"
    assert not switch_calls

    register(hass).async_stop()


async def _async_one_to_hold(hass: HomeAssistant, domain: str, state: str) -> str:
    """Set up one entity of a domain in a state, and return its entity ID."""
    if domain == "light":
        await async_set_up_lights(hass)
        return PORCH if state == "off" else HALLWAY

    if domain == "input_boolean":
        assert await async_setup_component(
            hass,
            "input_boolean",
            {"input_boolean": {"guests": {"initial": state == "on"}}},
        )
        return "input_boolean.guests"

    entity_id = f"{domain}.bedroom"
    _async_stand_in(hass, entity_id, state)
    return entity_id


@pytest.mark.parametrize("domain", ["input_boolean", "light", *STOOD_IN_FOR], ids=str)
@pytest.mark.parametrize("held", ["on", "off"])
async def test_a_held_entity_goes_and_comes_back(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    domain: str,
    held: str,
) -> None:
    """Each domain's own action holds one of its own, and puts it back."""
    before = "off" if held == "on" else "on"

    assert await async_setup_component(hass, "homeassistant", {})
    entity_id = await _async_one_to_hold(hass, domain, before)
    await hass.async_block_till_done()

    await async_restart_the_register(hass)
    _async_register_actions(hass, domain)

    await hass.services.async_call(
        domain,
        f"turn_{held}_for",
        {"entity_id": entity_id, "duration": FIFTEEN_MINUTES},
        blocking=True,
    )
    await hass.async_block_till_done()

    assert hass.states.get(entity_id).state == held
    assert register(hass).async_until(entity_id) is not None

    await async_pass(hass, freezer, A_BIT_LONGER)

    assert hass.states.get(entity_id).state == before, "it was never put back"
    assert register(hass).async_until(entity_id) is None

    register(hass).async_stop()
