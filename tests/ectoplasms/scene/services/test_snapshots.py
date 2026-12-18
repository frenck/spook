"""Tests for the scene.snapshot, scene.restore and scene.forget actions."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components.light import (
    ColorMode,
    LightEntityFeature,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import (
    area_registry as ar,
    entity_registry as er,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.scene.services import (
    forget,
    restore,
    snapshot,
)
from custom_components.spook.ectoplasms.scene.snapshots import (
    STORAGE_KEY,
    async_setup_scene_snapshots,
)
from tests.ectoplasms.homeassistant.services.conftest import (
    BULB,
    HALLWAY,
    PORCH,
    SwitchedLight,
    async_set_up_lights,
)

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from collections.abc import Callable

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

LAMP = "light.lamp"
HEATER = "input_boolean.heater"
VOLUME = "input_number.volume"

# How the lamp and the volume are when the round trip test takes its snapshot.
DIMMED = 128
QUIET = 30


class DimmedLight(SwitchedLight):
    """A light with a dimmer, that keeps what it was asked for."""

    _attr_supported_color_modes = {ColorMode.BRIGHTNESS}
    _attr_color_mode = ColorMode.BRIGHTNESS
    _attr_supported_features = LightEntityFeature.TRANSITION

    def __init__(self, name: str, *, brightness: int) -> None:
        """Initialize the light, on at a brightness."""
        super().__init__(name, on=True)
        self._attr_brightness = brightness
        self.asked: list[dict[str, Any]] = []

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the light on, at the brightness asked for."""
        self.asked.append(kwargs)
        self._attr_brightness = kwargs.get(
            LightServiceArgument.BRIGHTNESS, self._attr_brightness
        )
        await super().async_turn_on()


class ColoredLight(SwitchedLight):
    """A light in a color, that counts every time it is asked to turn on."""

    _attr_supported_color_modes = {ColorMode.RGB}
    _attr_color_mode = ColorMode.RGB

    def __init__(self, name: str) -> None:
        """Initialize the light, on and red."""
        super().__init__(name, on=True)
        self._attr_brightness = 255
        self._attr_rgb_color = (255, 0, 0)

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the light on, in the color asked for."""
        self._attr_rgb_color = kwargs.get(
            LightServiceArgument.RGB_COLOR, self._attr_rgb_color
        )
        await super().async_turn_on()


class _Spook:
    """The snapshots, set up the way Spook does, and how to stop following."""

    def __init__(self) -> None:
        """Nothing set up yet."""
        self.stop: Callable[[], None] | None = None

    async def async_start(self, hass: HomeAssistant) -> None:
        """Read the snapshots from disk, the way Spook starting up does."""
        self.stop = await async_setup_scene_snapshots(hass)

    async def async_restart(self, hass: HomeAssistant) -> None:
        """Start over from what is on disk, the way a restart does."""
        if self.stop is not None:
            self.stop()

        hass.data.pop("spook_scene_snapshots", None)
        await self.async_start(hass)


async def _async_set_up(
    hass: HomeAssistant,
    more: dict[str, SwitchedLight] | None = None,
) -> tuple[dict[str, SwitchedLight], DimmedLight, _Spook]:
    """Set up the lights, two helpers, the snapshots and the three actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "scene", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"heater": {"initial": True}}}
    )
    assert await async_setup_component(
        hass,
        "input_number",
        {"input_number": {"volume": {"min": 0, "max": 100, "initial": QUIET}}},
    )

    lamp = DimmedLight("lamp", brightness=DIMMED)
    lights = await async_set_up_lights(hass, {LAMP: lamp, **(more or {})})

    spook = _Spook()
    await spook.async_start(hass)
    for module in (snapshot, restore, forget):
        assert module.SpookService(hass).async_register()
    await hass.async_block_till_done()

    return lights, lamp, spook


async def _snapshot(
    hass: HomeAssistant,
    snapshot_id: str,
    target: dict[str, Any],
    context: Context | None = None,
) -> dict[str, Any]:
    """Take a snapshot, the way an automation would, and return the response."""
    response = await hass.services.async_call(
        "scene",
        "snapshot",
        {"snapshot_id": snapshot_id, **target},
        blocking=True,
        context=context,
        return_response=True,
    )
    await hass.async_block_till_done()
    assert response is not None
    return dict(response)


async def _restore(
    hass: HomeAssistant,
    snapshot_id: str,
    context: Context | None = None,
    **data: Any,
) -> dict[str, Any]:
    """Put a snapshot back, and return the response."""
    response = await hass.services.async_call(
        "scene",
        "restore",
        {"snapshot_id": snapshot_id, **data},
        blocking=True,
        context=context,
        return_response=True,
    )
    await hass.async_block_till_done()
    assert response is not None
    return dict(response)


async def _change_everything(hass: HomeAssistant) -> None:
    """Move everything away from how the round trip test recorded it."""
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": [PORCH, LAMP]}, blocking=True
    )
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": LAMP, "brightness": 255}, blocking=True
    )
    await hass.services.async_call(
        "light", "turn_off", {"entity_id": HALLWAY}, blocking=True
    )
    await hass.services.async_call(
        "input_boolean", "turn_off", {"entity_id": HEATER}, blocking=True
    )
    await hass.services.async_call(
        "input_number", "set_value", {"entity_id": VOLUME, "value": 80}, blocking=True
    )
    await hass.async_block_till_done()


def _assert_as_recorded(hass: HomeAssistant) -> None:
    """Everything is back the way the round trip test recorded it."""
    assert hass.states.get(PORCH).state == "off"
    assert hass.states.get(HALLWAY).state == "on"
    assert hass.states.get(LAMP).state == "on"
    assert (
        hass.states.get(LAMP).attributes[LightEntityStateAttribute.BRIGHTNESS] == DIMMED
    )
    assert hass.states.get(HEATER).state == "on"
    assert float(hass.states.get(VOLUME).state) == QUIET


ROUND_TRIP = [PORCH, HALLWAY, LAMP, HEATER, VOLUME]


async def test_a_snapshot_puts_everything_back(hass: HomeAssistant) -> None:
    """The whole point: record now, change everything, and put it back."""
    await _async_set_up(hass)

    taken = await _snapshot(hass, "evening", {"entity_id": ROUND_TRIP})

    assert taken == {"recorded": sorted(ROUND_TRIP), "left_out": {}}

    await _change_everything(hass)
    restored = await _restore(hass, "evening")

    _assert_as_recorded(hass)
    assert restored == {"restored": sorted(ROUND_TRIP), "skipped": {}}

    # It stays, to be put back again.
    await _change_everything(hass)
    await _restore(hass, "evening")

    _assert_as_recorded(hass)


async def test_a_snapshot_survives_a_restart(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """What `scene.create` loses on a restart, this keeps."""
    _, _, spook = await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": ROUND_TRIP})

    stored = hass_storage[STORAGE_KEY]["data"]["evening"]["entities"]
    assert stored[PORCH] == {"state": "off", "attributes": stored[PORCH]["attributes"]}
    assert stored[LAMP]["attributes"][LightEntityStateAttribute.BRIGHTNESS] == DIMMED

    await spook.async_restart(hass)
    await _change_everything(hass)
    await _restore(hass, "evening")

    _assert_as_recorded(hass)


async def test_restoring_passes_the_transition_and_the_caller_along(
    hass: HomeAssistant,
) -> None:
    """The way `scene.turn_on` hands its transition to the lights."""
    _, lamp, _ = await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": [LAMP, PORCH]})
    await _change_everything(hass)

    lamp.asked.clear()
    context = Context()
    await _restore(hass, "evening", context=context, transition=2)

    assert lamp.asked == [{LightServiceArgument.BRIGHTNESS: DIMMED, "transition": 2.0}]
    assert hass.states.get(LAMP).context.id == context.id
    assert hass.states.get(PORCH).context.id == context.id

    await _change_everything(hass)
    lamp.asked.clear()
    await _restore(hass, "evening")

    assert lamp.asked == [{LightServiceArgument.BRIGHTNESS: DIMMED}]


async def test_an_area_and_a_label_are_recorded_entity_by_entity(
    hass: HomeAssistant,
) -> None:
    """A room, or everything with a label, like any action target."""
    await _async_set_up(hass)
    entities = er.async_get(hass)
    bedroom = ar.async_get(hass).async_create("Bedroom")
    entities.async_update_entity(PORCH, area_id=bedroom.id)
    entities.async_update_entity(HALLWAY, area_id=bedroom.id)
    evening = lr.async_get(hass).async_create("Evening")
    entities.async_update_entity(LAMP, labels={evening.label_id})

    by_area = await _snapshot(hass, "bedroom", {"area_id": bedroom.id})
    by_label = await _snapshot(hass, "evening", {"label_id": evening.label_id})

    assert by_area["recorded"] == [HALLWAY, PORCH]
    assert by_label["recorded"] == [LAMP]


@pytest.mark.parametrize(
    "groups",
    [
        pytest.param(
            {
                "light": [
                    {"platform": "group", "name": "outside", "entities": [PORCH, BULB]}
                ]
            },
            id="a-light-group",
        ),
        pytest.param(
            {"group": {"outside": {"entities": [PORCH, BULB]}}},
            id="an-old-style-group",
        ),
    ],
)
async def test_a_group_is_recorded_member_by_member(
    hass: HomeAssistant,
    groups: dict[str, Any],
) -> None:
    """Put back as one, the lamp that was off would come on with the group."""
    domain = next(iter(groups))
    assert await async_setup_component(hass, domain, groups)
    await _async_set_up(hass)
    group = f"{domain if domain == 'group' else 'light'}.outside"

    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )
    taken = await _snapshot(hass, "outside", {"entity_id": group})

    assert taken["recorded"] == [BULB, PORCH]

    await hass.services.async_call(
        "light", "turn_on", {"entity_id": BULB}, blocking=True
    )
    await _restore(hass, "outside")

    assert hass.states.get(PORCH).state == "on"
    assert hass.states.get(BULB).state == "off"


async def test_what_the_target_leaves_out_is_not_recorded(
    hass: HomeAssistant,
) -> None:
    """An exclusion holds through a group, and through an area."""
    assert await async_setup_component(
        hass, "group", {"group": {"outside": {"entities": [PORCH, BULB]}}}
    )
    await _async_set_up(hass)
    bedroom = ar.async_get(hass).async_create("Bedroom")
    er.async_get(hass).async_update_entity(HALLWAY, area_id=bedroom.id)
    er.async_get(hass).async_update_entity(LAMP, area_id=bedroom.id)

    through_a_group = await _snapshot(
        hass,
        "outside",
        {"entity_id": "group.outside", "exclude": {"entity_id": BULB}},
    )
    through_an_area = await _snapshot(
        hass,
        "bedroom",
        {"area_id": bedroom.id, "exclude": {"entity_id": LAMP}},
    )

    assert through_a_group["recorded"] == [PORCH]
    assert through_an_area["recorded"] == [HALLWAY]


async def test_a_snapshot_under_the_same_id_replaces_the_one_before(
    hass: HomeAssistant,
) -> None:
    """Same ID again is the newer snapshot, not the two together."""
    await _async_set_up(hass)

    await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )
    await _snapshot(hass, "evening", {"entity_id": PORCH})
    await hass.services.async_call(
        "light", "turn_off", {"entity_id": [PORCH, HALLWAY]}, blocking=True
    )

    restored = await _restore(hass, "evening")

    assert restored["restored"] == [PORCH]
    assert hass.states.get(PORCH).state == "on"
    assert hass.states.get(HALLWAY).state == "off"


async def test_a_forgotten_snapshot_is_gone(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Forgotten, from disk too, and the entities stay where they are."""
    await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": PORCH})
    await _snapshot(hass, "morning", {"entity_id": HALLWAY})
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )

    await hass.services.async_call(
        "scene", "forget", {"snapshot_id": "evening"}, blocking=True
    )

    assert hass.states.get(PORCH).state == "on"
    assert set(hass_storage[STORAGE_KEY]["data"]) == {"morning"}
    with pytest.raises(ServiceValidationError) as refused:
        await _restore(hass, "evening")
    assert refused.value.translation_key == "scene_snapshot_unknown"


@pytest.mark.parametrize("action", ["restore", "forget"])
async def test_an_unknown_snapshot_is_refused(
    hass: HomeAssistant,
    action: str,
) -> None:
    """A typo in the ID says so, rather than doing nothing."""
    await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as refused:
        await hass.services.async_call(
            "scene", action, {"snapshot_id": "evening"}, blocking=True
        )

    assert refused.value.translation_key == "scene_snapshot_unknown"
    assert refused.value.translation_placeholders == {"snapshot_id": "evening"}


async def test_a_light_already_as_recorded_is_left_alone(
    hass: HomeAssistant,
) -> None:
    """Its color read back from disk is a list, and still equal to what it is.

    A tuple written down comes back as a list, and Home Assistant compares a
    light's color as it is: unshaped, the red light would be told to be red.
    """
    colored = ColoredLight("tv")
    await _async_set_up(hass, {"light.tv": colored})
    assert hass.states.get("light.tv").attributes["rgb_color"] == (255, 0, 0)
    await _snapshot(hass, "evening", {"entity_id": "light.tv"})
    colored.calls.clear()

    await _restore(hass, "evening")

    assert not colored.calls, "the light was switched for nothing"


@pytest.mark.parametrize(
    "snapshot_id",
    [pytest.param("Living room", id="no-slug"), pytest.param("", id="empty")],
)
async def test_a_snapshot_id_is_a_slug(hass: HomeAssistant, snapshot_id: str) -> None:
    """The same as the scene ID `scene.create` takes, and not an empty one.

    `cv.slug` lets an empty one through, and a snapshot under no name at all
    is one nobody can tell from a typo.
    """
    await _async_set_up(hass)

    with pytest.raises(vol.Invalid):
        await _snapshot(hass, snapshot_id, {"entity_id": PORCH})

    for service in ("restore", "forget"):
        with pytest.raises(vol.Invalid):
            await hass.services.async_call(
                "scene", service, {"snapshot_id": snapshot_id}, blocking=True
            )


async def test_everything_is_refused(hass: HomeAssistant) -> None:
    """`all` from a selector is no snapshot to put the house back to."""
    await _async_set_up(hass)

    with pytest.raises(ServiceValidationError) as refused:
        await _snapshot(hass, "evening", {"entity_id": "all"})

    assert refused.value.translation_key == "scene_snapshot_everything"


async def test_what_cannot_be_put_back_is_left_out_and_said_why(
    hass: HomeAssistant,
) -> None:
    """Named outright or not, a room should not fail on one sensor."""
    lights, _, _ = await _async_set_up(hass)
    lights[BULB].reach(available=False)
    hass.states.async_set("switch.kettle", "unknown")
    hass.states.async_set("sensor.temperature", "21")
    hass.states.async_set("valve.garden", "open")
    hass.states.async_set("made_up.thing", "on")
    hass.states.async_set("switch.odd", "on", {"thing": object()})

    taken = await _snapshot(
        hass,
        "evening",
        {
            "entity_id": [
                PORCH,
                BULB,
                "light.nowhere",
                "switch.kettle",
                "sensor.temperature",
                "valve.garden",
                "made_up.thing",
                "switch.odd",
            ]
        },
    )

    assert taken == {
        "recorded": [PORCH],
        "left_out": {
            BULB: "unavailable",
            "light.nowhere": "missing",
            "switch.kettle": "unknown",
            "sensor.temperature": "cannot_be_reproduced",
            "valve.garden": "cannot_be_reproduced",
            "made_up.thing": "cannot_be_reproduced",
            "switch.odd": "cannot_be_stored",
        },
    }


async def test_nothing_to_record_is_refused_and_keeps_the_one_before(
    hass: HomeAssistant,
) -> None:
    """An empty snapshot would put back nothing, and say nothing about it."""
    await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": PORCH})
    hass.states.async_set("sensor.temperature", "21")
    empty = ar.async_get(hass).async_create("Empty")

    for target in ({"entity_id": "sensor.temperature"}, {"area_id": empty.id}):
        with pytest.raises(ServiceValidationError) as refused:
            await _snapshot(hass, "evening", target)

        assert refused.value.translation_key == "scene_snapshot_nothing"

    assert (await _restore(hass, "evening"))["restored"] == [PORCH]


async def test_restoring_skips_what_is_gone_or_out_of_reach(
    hass: HomeAssistant,
) -> None:
    """The lamp that was unplugged is no reason to leave the rest alone."""
    lights, _, _ = await _async_set_up(hass)
    hass.states.async_set("switch.kettle", "on")
    await _snapshot(hass, "evening", {"entity_id": [PORCH, BULB, "switch.kettle"]})

    hass.states.async_remove("switch.kettle")
    lights[BULB].reach(available=False)
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )

    restored = await _restore(hass, "evening")

    assert restored == {
        "restored": [PORCH],
        "skipped": {BULB: "unavailable", "switch.kettle": "missing"},
    }
    assert hass.states.get(PORCH).state == "off"
    assert not lights[BULB].calls


async def test_a_renamed_entity_is_followed(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """The snapshot follows the light, not the name it happened to have."""
    _, _, spook = await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})

    er.async_get(hass).async_update_entity(PORCH, new_entity_id="light.front_door")
    await hass.async_block_till_done()

    assert set(hass_storage[STORAGE_KEY]["data"]["evening"]["entities"]) == {
        "light.front_door",
        HALLWAY,
    }

    await spook.async_restart(hass)
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": "light.front_door"}, blocking=True
    )
    restored = await _restore(hass, "evening")

    assert restored["restored"] == ["light.front_door", HALLWAY]
    assert hass.states.get("light.front_door").state == "off"


async def test_a_removed_entity_leaves_every_snapshot(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Nothing left to put back, so nothing left to keep."""
    await _async_set_up(hass)
    await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})
    await _snapshot(hass, "porch", {"entity_id": PORCH})

    er.async_get(hass).async_remove(PORCH)
    await hass.async_block_till_done()

    stored = hass_storage[STORAGE_KEY]["data"]
    assert set(stored["evening"]["entities"]) == {HALLWAY}
    assert stored["porch"]["entities"] == {}
    assert (await _restore(hass, "evening"))["restored"] == [HALLWAY]


@pytest.mark.parametrize(
    ("stored", "kept"),
    [
        pytest.param({"version": 1, "data": ["nonsense"]}, {}, id="no-mapping"),
        pytest.param({"version": "one", "data": {}}, {}, id="no-version"),
        pytest.param({"version": 1}, {}, id="no-data"),
        pytest.param({"version": 0, "data": {}}, {}, id="version-zero"),
        pytest.param(
            {
                "version": 1,
                "data": {
                    "evening": {
                        "entities": {
                            PORCH: {"state": "on", "attributes": {}},
                            HALLWAY: {"state": 1, "attributes": {}},
                            "not an entity": {"state": "on", "attributes": {}},
                            BULB: {"state": "on"},
                        }
                    },
                    "morning": "nonsense",
                    "night": {"entities": "nonsense"},
                    "Not A Slug": {"entities": {}},
                },
            },
            {"evening": [PORCH]},
            id="parts-of-it",
        ),
    ],
)
async def test_a_damaged_file_does_not_stop_spook(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    stored: dict[str, Any],
    kept: dict[str, list[str]],
) -> None:
    """Whatever is in the file, Spook sets up, and keeps what still reads."""
    hass_storage[STORAGE_KEY] = {"key": STORAGE_KEY, **stored}

    with caplog.at_level(logging.WARNING):
        await _async_set_up(hass)

    assert "scene snapshots" in caplog.text

    for snapshot_id, entity_ids in kept.items():
        await hass.services.async_call(
            "light", "turn_off", {"entity_id": entity_ids}, blocking=True
        )
        assert (await _restore(hass, snapshot_id))["restored"] == entity_ids
        assert all(hass.states.get(entity_id).state == "on" for entity_id in entity_ids)

    with pytest.raises(ServiceValidationError):
        await _restore(hass, "morning")

    # And what could not be read is not written back with the next save.
    await _snapshot(hass, "fresh", {"entity_id": PORCH})

    assert set(hass_storage[STORAGE_KEY]["data"]) == {*kept, "fresh"}


async def test_somebody_without_control_is_refused(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """Neither taking a snapshot nor putting one back gets anybody further.

    All of it is checked before anything is touched: the porch light, which
    this person may switch, is not put back either while the hallway, which
    they may not, is in the snapshot.
    """
    lights, _, _ = await _async_set_up(hass)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {PORCH: True}}})
    context = Context(user_id=hass_read_only_user.id)

    with pytest.raises(Unauthorized):
        await _snapshot(
            hass, "evening", {"entity_id": [PORCH, HALLWAY]}, context=context
        )

    await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )
    await hass.services.async_call(
        "light", "turn_off", {"entity_id": HALLWAY}, blocking=True
    )
    lights[PORCH].calls.clear()

    with pytest.raises(Unauthorized):
        await _restore(hass, "evening", context=context)

    assert not lights[PORCH].calls
    assert hass.states.get(PORCH).state == "on"

    # What they may control on its own, they may.
    await _snapshot(hass, "porch", {"entity_id": PORCH}, context=context)
    await _restore(hass, "porch", context=context)


async def test_one_gone_while_its_rights_are_looked_up_is_left_out(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Read again after the last wait, so nothing gone is stored as recorded.

    Renamed or removed while Spook was waiting on something, the old name is
    one nothing answers to, and put back it would be skipped.
    """
    await _async_set_up(hass)
    ensure = snapshot.async_ensure_may_control

    async def _porch_goes_meanwhile(*args: Any, **kwargs: Any) -> None:
        hass.states.async_remove(PORCH)
        await ensure(*args, **kwargs)

    monkeypatch.setattr(snapshot, "async_ensure_may_control", _porch_goes_meanwhile)

    response = await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})

    assert response["recorded"] == [HALLWAY]
    assert response["left_out"] == {PORCH: "missing"}


async def test_throwing_away_takes_control_of_what_it_throws_away(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
) -> None:
    """Forgetting, or replacing, a snapshot of the hallway needs the hallway.

    Allowed the porch light only, somebody cannot drop a snapshot that has
    the hallway in it: not by forgetting it, and not by taking a porch-only
    snapshot under the same ID.
    """
    await _async_set_up(hass)
    hass_read_only_user.mock_policy({"entities": {"entity_ids": {PORCH: True}}})
    context = Context(user_id=hass_read_only_user.id)
    await _snapshot(hass, "evening", {"entity_id": [PORCH, HALLWAY]})

    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "scene",
            "forget",
            {"snapshot_id": "evening"},
            blocking=True,
            context=context,
        )

    with pytest.raises(Unauthorized):
        await _snapshot(hass, "evening", {"entity_id": PORCH}, context=context)

    assert (await _restore(hass, "evening"))["restored"] == sorted([PORCH, HALLWAY])

    # Their own, they may replace and forget.
    await _snapshot(hass, "porch", {"entity_id": PORCH}, context=context)
    await _snapshot(hass, "porch", {"entity_id": PORCH}, context=context)
    await hass.services.async_call(
        "scene", "forget", {"snapshot_id": "porch"}, blocking=True, context=context
    )


async def test_an_administrator_may(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
) -> None:
    """The check lets through who Home Assistant lets through."""
    await _async_set_up(hass)
    context = Context(user_id=hass_admin_user.id)

    await _snapshot(hass, "evening", {"entity_id": PORCH}, context=context)
    await hass.services.async_call(
        "light", "turn_on", {"entity_id": PORCH}, blocking=True
    )
    await _restore(hass, "evening", context=context)

    assert hass.states.get(PORCH).state == "off"
