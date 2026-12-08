"""The rules every next and previous action keeps, for any kind of entity.

A test module of a domain describes its setting as a `Kind`, makes an entity
that remembers what it was told with `Remembering`, and subclasses
`CycleContract`. Pytest then runs every rule below for that domain, and the
module adds what only that domain has.

The thermostat's own tests in `tests/ectoplasms/climate/services/` came
first and pin the same rules, for five settings at once.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import importlib
from typing import TYPE_CHECKING, Any, ClassVar
from unittest.mock import patch

from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.core import ServiceCall
from homeassistant.exceptions import ServiceNotSupported, ServiceValidationError
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest
import voluptuous as vol

if TYPE_CHECKING:
    from collections.abc import Callable
    from enum import IntFlag

    from homeassistant.const import Platform
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )

# What a value is called that no entity lists.
UNLISTED = "something else"


@dataclass(frozen=True, kw_only=True, slots=True)
class Kind:
    """One setting of one domain, and three values an entity has for it."""

    platform: Platform
    #: The part of the action after `next_` and `previous_`.
    action: str
    #: The property with the value it has now, and the one with its list.
    current: str
    values: str
    #: The method the value goes to, the one Home Assistant's action calls.
    method: str
    #: The feature that brings the setting.
    feature: IntFlag
    own: tuple[str, str, str]

    @property
    def domain(self) -> str:
        """Return the domain, which is the platform."""
        return str(self.platform)

    @property
    def living_room(self) -> str:
        """Return the entity ID of the one named living room."""
        return f"{self.domain}.living_room"

    @property
    def bedroom(self) -> str:
        """Return the entity ID of the one named bedroom."""
        return f"{self.domain}.bedroom"


class Remembering:
    """An entity that remembers every value it was told.

    Mixed in before the domain's own entity class, with a setter that calls
    `take`.
    """

    kind: ClassVar[Kind]
    # The entity class it is mixed into brings this one along.
    async_write_ha_state: Callable[[], None]

    def __init__(
        self,
        name: str,
        current: str | None,
        values: list[str] | None = None,
        *,
        features: IntFlag | None = None,
    ) -> None:
        """Initialize the entity, at a value, with its own list or this one."""
        self._attr_should_poll = False
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = (
            self.kind.feature if features is None else features
        )
        setattr(self, f"_attr_{self.kind.current}", current)
        setattr(
            self,
            f"_attr_{self.kind.values}",
            list(self.kind.own if values is None else values),
        )
        self.told: list[str] = []

    def unlist(self) -> None:
        """Have no list at all, rather than an empty one."""
        setattr(self, f"_attr_{self.kind.values}", None)

    def take(self, value: str) -> None:
        """Take a new value, and say so."""
        self.told.append(value)
        setattr(self, f"_attr_{self.kind.current}", value)
        self.async_write_ha_state()


async def async_set_up(
    hass: HomeAssistant, kind: Kind, *entities: Entity, parallel_updates: int = 0
) -> None:
    """Set these entities up the way an integration does, and both actions.

    With `parallel_updates`, the platform lets that many of them be updated
    at once, the way an integration that talks to one device at a time does.
    """
    assert await async_setup_component(hass, "homeassistant", {})

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [kind.platform])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(entities))

    mock_integration(hass, MockModule("fake_things", async_setup_entry=_setup_entry))
    mock_platform(hass, "fake_things.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, f"fake_things.{kind.domain}", platform)

    class _Flow(ConfigFlow, domain="fake_things"):
        """A config flow that does nothing."""

    with mock_config_flow("fake_things", _Flow):
        entry = MockConfigEntry(domain="fake_things")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()

    for direction in ("next", "previous"):
        assert _service(hass, kind, direction).async_register()
    await hass.async_block_till_done()


def _service(hass: HomeAssistant, kind: Kind, direction: str) -> Any:
    """Return the Spook service that steps this kind in this direction."""
    module = importlib.import_module(
        f"custom_components.spook.ectoplasms.{kind.domain}.services."
        f"{direction}_{kind.action}"
    )
    return module.SpookService(hass)


async def async_step(
    hass: HomeAssistant, kind: Kind, direction: str, target: Any, **data: Any
) -> None:
    """Step one entity, or several, to the next or previous value."""
    if isinstance(target, str):
        target = {"entity_id": target}
    await hass.services.async_call(
        kind.domain, f"{direction}_{kind.action}", {**target, **data}, blocking=True
    )


async def async_refuse_in_either_order(
    hass: HomeAssistant, kind: Kind, entities: list[Any], options: list[str]
) -> None:
    """Hand the entities to the action in both orders, and see it refuse both.

    Home Assistant hands them over in the order of a set, which changes from
    one run to the next. Called through Home Assistant, the one that refuses
    may come first, and there is nothing it could have sent before. Here,
    in both orders, one that passes comes first at least once.
    """
    service = _service(hass, kind, "next")
    call = ServiceCall(
        hass, kind.domain, f"next_{kind.action}", {"cycle": True, "options": options}
    )
    for order in (entities, entities[::-1]):
        with pytest.raises(ServiceValidationError):
            await service.async_handle_service(order, call)


class CycleContract:
    """The rules, run for the kind and the entity a subclass names."""

    kind: ClassVar[Kind]
    entity: ClassVar[type[Remembering]]

    def make(
        self,
        name: str,
        current: str | None,
        values: list[str] | None = None,
        *,
        features: IntFlag | None = None,
    ) -> Any:
        """Make one of this kind's entities."""
        return self.entity(name, current, values, features=features)

    async def step(
        self, hass: HomeAssistant, direction: str, target: Any, **data: Any
    ) -> None:
        """Step one of this kind's entities, or several."""
        await async_step(hass, self.kind, direction, target, **data)

    @pytest.mark.parametrize(
        ("direction", "position", "expected"),
        [("next", 1, 2), ("previous", 1, 0)],
    )
    async def test_a_step_along_its_own_list(
        self, hass: HomeAssistant, direction: str, position: int, expected: int
    ) -> None:
        """Test a step goes to the neighbour in the entity's own order."""
        own = self.kind.own
        living = self.make("living room", own[position])
        await async_set_up(hass, self.kind, living)

        await self.step(hass, direction, self.kind.living_room)

        assert living.told == [own[expected]]

    @pytest.mark.parametrize(
        ("direction", "position", "expected"),
        [("next", -1, 0), ("previous", 0, -1)],
    )
    async def test_past_the_end_it_goes_round(
        self, hass: HomeAssistant, direction: str, position: int, expected: int
    ) -> None:
        """Test the last steps on to the first, and the first back to the last."""
        own = self.kind.own
        living = self.make("living room", own[position])
        await async_set_up(hass, self.kind, living)

        await self.step(hass, direction, self.kind.living_room)

        assert living.told == [own[expected]]

    @pytest.mark.parametrize(("direction", "position"), [("next", -1), ("previous", 0)])
    async def test_without_cycle_the_end_is_the_end(
        self, hass: HomeAssistant, direction: str, position: int
    ) -> None:
        """Test an entity at the end stays there, and is sent nothing."""
        living = self.make("living room", self.kind.own[position])
        await async_set_up(hass, self.kind, living)

        await self.step(hass, direction, self.kind.living_room, cycle=False)

        assert not living.told

    async def test_without_cycle_the_middle_still_moves(
        self, hass: HomeAssistant
    ) -> None:
        """Test turning cycle off only matters at the end."""
        own = self.kind.own
        living = self.make("living room", own[0])
        await async_set_up(hass, self.kind, living)

        await self.step(hass, "next", self.kind.living_room, cycle=False)

        assert living.told == [own[1]]

    @pytest.mark.parametrize("current", [None, UNLISTED])
    @pytest.mark.parametrize(("direction", "expected"), [("next", 0), ("previous", -1)])
    async def test_from_outside_the_list_to_one_end(
        self, hass: HomeAssistant, current: str | None, direction: str, expected: int
    ) -> None:
        """Test a value not in the list, or none, goes to the first or the last."""
        living = self.make("living room", current)
        await async_set_up(hass, self.kind, living)

        await self.step(hass, direction, self.kind.living_room)

        assert living.told == [self.kind.own[expected]]

    async def test_options_go_in_the_order_given(self, hass: HomeAssistant) -> None:
        """Test the options are stepped through in their order, not the entity's.

        The entity's own order would go from the first to the second.
        """
        own = self.kind.own
        living = self.make("living room", own[0])
        await async_set_up(hass, self.kind, living)

        await self.step(
            hass, "next", self.kind.living_room, options=[own[0], own[2], own[1]]
        )

        assert living.told == [own[2]]

    @pytest.mark.parametrize(("direction", "expected"), [("next", 0), ("previous", 2)])
    async def test_a_value_outside_the_options_goes_to_one_end_of_them(
        self, hass: HomeAssistant, direction: str, expected: int
    ) -> None:
        """Test a value the entity has, but the options leave out.

        Its own neighbour is not where it goes: the options say where to go.
        """
        own = self.kind.own
        living = self.make("living room", own[1])
        await async_set_up(hass, self.kind, living)

        await self.step(
            hass, direction, self.kind.living_room, options=[own[0], own[2]]
        )

        assert living.told == [own[expected]]

    async def test_options_it_does_not_have_send_nothing_to_anyone(
        self, hass: HomeAssistant
    ) -> None:
        """Test one entity without an option refuses the call for all of them.

        The living room has every option and comes first. It is still not
        stepped: nothing is sent until every entity has passed.
        """
        own = self.kind.own
        living = self.make("living room", own[0])
        bedroom = self.make("bedroom", own[0], list(own[:2]))
        await async_set_up(hass, self.kind, living, bedroom)

        with pytest.raises(ServiceValidationError) as refused:
            await self.step(
                hass,
                "next",
                {"entity_id": [self.kind.living_room, self.kind.bedroom]},
                options=[own[0], own[2]],
            )

        assert refused.value.translation_key == "cycle_options_unsupported"
        assert refused.value.translation_placeholders == {
            "entity_id": self.kind.bedroom,
            "options": own[2],
            "values": ", ".join(own[:2]),
        }

        await async_refuse_in_either_order(
            hass, self.kind, [living, bedroom], [own[0], own[2]]
        )
        assert not living.told
        assert not bedroom.told

    @pytest.mark.parametrize("direction", ["next", "previous"])
    async def test_a_list_of_one_it_is_on_sends_nothing(
        self, hass: HomeAssistant, direction: str
    ) -> None:
        """Test there is nowhere to go when the only value is the current one."""
        own = self.kind.own
        living = self.make("living room", own[0], [own[0]])
        bedroom = self.make("bedroom", own[1])
        await async_set_up(hass, self.kind, living, bedroom)

        await self.step(hass, direction, self.kind.living_room)
        await self.step(hass, direction, self.kind.bedroom, options=[own[1]])

        assert not living.told
        assert not bedroom.told

    async def test_duplicate_options_are_refused(self, hass: HomeAssistant) -> None:
        """Test an option given twice is refused, rather than skipping the rest."""
        own = self.kind.own
        living = self.make("living room", own[0])
        await async_set_up(hass, self.kind, living)

        with pytest.raises(vol.Invalid):
            await self.step(
                hass,
                "next",
                self.kind.living_room,
                options=[own[0], own[1], own[0], own[2]],
            )

        assert not living.told

    async def test_named_without_the_feature_is_refused(
        self, hass: HomeAssistant
    ) -> None:
        """Test an entity named outright, without the setting, says so."""
        living = self.make(
            "living room", self.kind.own[0], features=type(self.kind.feature)(0)
        )
        await async_set_up(hass, self.kind, living)

        with pytest.raises(ServiceNotSupported):
            await self.step(hass, "next", self.kind.living_room)

        assert not living.told

    async def test_an_area_passes_over_one_without_the_feature(
        self, hass: HomeAssistant
    ) -> None:
        """Test an entity picked up through an area, without the setting.

        It is passed over, and the one that has it is stepped, the way Home
        Assistant's own actions do. Even with options the other one lacks:
        it is not part of the call at all.
        """
        own = self.kind.own
        living = self.make("living room", own[0])
        bedroom = self.make("bedroom", own[0], [], features=type(self.kind.feature)(0))
        await async_set_up(hass, self.kind, living, bedroom)

        entities = er.async_get(hass)
        home = ar.async_get(hass).async_create("Home")
        for entity_id in (self.kind.living_room, self.kind.bedroom):
            entities.async_update_entity(entity_id, area_id=home.id)

        await self.step(hass, "next", {"area_id": home.id}, options=list(own[:2]))

        assert living.told == [own[1]]
        assert not bedroom.told

    @pytest.mark.parametrize("options", [None, ["one", "two"]])
    async def test_an_empty_list_sends_nothing(
        self, hass: HomeAssistant, options: list[str] | None
    ) -> None:
        """Test an entity with the feature and nothing in its list.

        It is sent nothing, also with options and also named outright: there
        is nowhere to step, and no list to hold a typo against.
        """
        living = self.make("living room", None, [])
        await async_set_up(hass, self.kind, living)

        data = {} if options is None else {"options": options}
        await self.step(hass, "next", self.kind.living_room, **data)

        assert not living.told

    async def test_an_empty_list_holds_up_no_one_else(
        self, hass: HomeAssistant
    ) -> None:
        """Test the one with values is stepped, next to one with an empty list."""
        own = self.kind.own
        living = self.make("living room", None, [])
        bedroom = self.make("bedroom", own[0])
        await async_set_up(hass, self.kind, living, bedroom)

        await self.step(
            hass,
            "next",
            {"entity_id": [self.kind.living_room, self.kind.bedroom]},
            options=[own[0], own[2]],
        )

        assert not living.told
        assert bedroom.told == [own[2]]

    async def test_the_value_goes_to_the_method_home_assistant_calls(
        self, hass: HomeAssistant
    ) -> None:
        """Test the value is set the way Home Assistant's own action sets it.

        Through the method its own set action calls, with whatever checks
        that one has, rather than anything of Spook's.
        """
        own = self.kind.own
        living = self.make("living room", own[0])
        await async_set_up(hass, self.kind, living)

        method = getattr(type(living), self.kind.method)
        handled: list[Any] = []

        async def _handle(entity: Any, *args: Any, **kwargs: Any) -> None:
            handled.append((args, kwargs))
            await method(entity, *args, **kwargs)

        with patch.object(type(living), self.kind.method, _handle):
            await self.step(hass, "next", self.kind.living_room)

        assert len(handled) == 1
        assert living.told == [own[1]]

    async def test_each_steps_from_where_it_is(self, hass: HomeAssistant) -> None:
        """Test two entities in one call each take their own next step."""
        own = self.kind.own
        living = self.make("living room", own[0])
        bedroom = self.make("bedroom", own[2])
        await async_set_up(hass, self.kind, living, bedroom)

        await self.step(
            hass, "next", {"entity_id": [self.kind.living_room, self.kind.bedroom]}
        )

        assert living.told == [own[1]]
        assert bedroom.told == [own[0]]

    async def test_one_at_a_time_platforms_are_not_held_up(
        self, hass: HomeAssistant
    ) -> None:
        """Test a platform that updates one entity at a time gets every step.

        The action holds no platform lock of its own while it sends the
        value, so there is nothing for the entity's own method to wait on.
        """
        own = self.kind.own
        living = self.make("living room", own[0])
        bedroom = self.make("bedroom", own[1])
        await async_set_up(hass, self.kind, living, bedroom, parallel_updates=1)

        async with asyncio.timeout(5):
            await self.step(
                hass, "next", {"entity_id": [self.kind.living_room, self.kind.bedroom]}
            )

        assert living.told == [own[1]]
        assert bedroom.told == [own[2]]
