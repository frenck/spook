"""Tests for the entity registry fields a repair says it reads.

A repair listening to the entity registry looks again on an update only
when it changes a field the repair declares. Every test checks the repair
also reads no other, see `registry_reads`. These check the declarations
themselves: that each names a field Home Assistant really writes, and that
the daily look is there for whatever slips through anyway.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import importlib
from pathlib import Path
from typing import TYPE_CHECKING

from pytest_homeassistant.common import (
    MockConfigEntry,
    async_capture_events,
    async_fire_time_changed,
)

from homeassistant.const import EntityCategory
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)

from custom_components.spook import repairs
from custom_components.spook.ectoplasms.homeassistant.repairs import (
    min_max_unknown_sources,
)
from custom_components.spook.ectoplasms.spook.triggers.state_changed import (
    WATCHED_ENTITY_REGISTRY_FIELDS,
    async_watched_entity_ids,
)
from custom_components.spook.repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair
import pytest

from . import registry_reads

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


def _repairs_listening_to_the_entity_registry() -> list[type[AbstractSpookRepair]]:
    """Return every repair Spook has that looks again on registry updates."""
    found = []
    for module_file in sorted(
        Path(repairs.__file__).parent.glob("ectoplasms/*/repairs/*.py")
    ):
        if module_file.name == "__init__.py":
            continue
        module = importlib.import_module(
            "custom_components.spook.ectoplasms."
            f"{module_file.parent.parent.name}.repairs.{module_file.stem}"
        )
        repair_class = getattr(module, "SpookRepair", None)
        if (
            isinstance(repair_class, type)
            and issubclass(repair_class, AbstractSpookRepair)
            and er.EVENT_ENTITY_REGISTRY_UPDATED in (repair_class.inspect_events or ())
        ):
            found.append(repair_class)
    return found


LISTENING = _repairs_listening_to_the_entity_registry()

# One real change of each field a repair can declare, the way Home Assistant
# makes it: some come in by a call of their own, and the name in `changes`
# is what Home Assistant puts there, not what the call is given.
_CHANGES: dict[str, Callable[[er.EntityRegistry, str, dict[str, str]], object]] = {
    "area_id": lambda registry, entity_id, ids: registry.async_update_entity(
        entity_id, area_id=ids["area"]
    ),
    "config_entry_id": lambda registry, entity_id, ids: registry.async_update_entity(
        entity_id, config_entry_id=ids["other_entry"]
    ),
    "device_class": lambda registry, entity_id, _: registry.async_update_entity(
        entity_id, device_class="window"
    ),
    "device_id": lambda registry, entity_id, ids: registry.async_update_entity(
        entity_id, device_id=ids["device"]
    ),
    "disabled_by": lambda registry, entity_id, _: registry.async_update_entity(
        entity_id, disabled_by=er.RegistryEntryDisabler.USER
    ),
    "entity_category": lambda registry, entity_id, _: registry.async_update_entity(
        entity_id, entity_category=EntityCategory.DIAGNOSTIC
    ),
    "hidden_by": lambda registry, entity_id, _: registry.async_update_entity(
        entity_id, hidden_by=er.RegistryEntryHider.USER
    ),
    "icon": lambda registry, entity_id, _: registry.async_update_entity(
        entity_id, icon="mdi:door"
    ),
    "labels": lambda registry, entity_id, ids: registry.async_update_entity(
        entity_id, labels={ids["label"]}
    ),
    "options": lambda registry, entity_id, _: registry.async_update_entity_options(
        entity_id, "vacuum", {"area_mapping": {"hall": ["front"]}}
    ),
    "original_device_class": lambda registry, entity_id, _: (
        registry.async_update_entity(entity_id, original_device_class="window")
    ),
    "platform": lambda registry, entity_id, ids: registry.async_update_entity_platform(
        entity_id, "other", new_config_entry_id=ids["other_entry"]
    ),
}

DECLARED = sorted(
    {
        (repair_class, field)
        for repair_class in LISTENING
        for field in repair_class.inspect_entity_registry_fields
    },
    key=lambda declared: (declared[0].repair, declared[1]),
)


async def _changed(
    hass: HomeAssistant,
    change: Callable[[er.EntityRegistry, str, dict[str, str]], object],
) -> er.EventEntityRegistryUpdatedData:
    """Return the update Home Assistant announces for one real change."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    other_entry = MockConfigEntry(domain="other")
    other_entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "door")}
    )
    area = ar.async_get(hass).async_create("Hall")
    label = lr.async_get(hass).async_create("Front")

    registry = er.async_get(hass)
    entity = registry.async_get_or_create(
        "binary_sensor",
        "test",
        "front_door",
        config_entry=entry,
        original_device_class="door",
        original_name="Front door",
    )
    await hass.async_block_till_done()

    events = async_capture_events(hass, er.EVENT_ENTITY_REGISTRY_UPDATED)
    change(
        registry,
        entity.entity_id,
        {
            "area": area.id,
            "device": device.id,
            "label": label.label_id,
            "other_entry": other_entry.entry_id,
        },
    )
    await hass.async_block_till_done()

    updates = [event.data for event in events if event.data["action"] == "update"]
    assert len(updates) == 1
    return updates[0]


def test_every_declared_field_is_one_home_assistant_has() -> None:
    """A field that is spelled wrong never wakes anything, without a word."""
    # Found none, and every test of them below would quietly go with them.
    assert len(LISTENING) >= 29  # noqa: PLR2004

    fields = {attribute.name for attribute in er.RegistryEntry.__attrs_attrs__}

    for repair_class, field in DECLARED:
        assert field in fields, f"{repair_class.repair} declares {field}"
        assert field in _CHANGES, f"No real change of {field} to check it with"


@pytest.mark.parametrize("repair_class", LISTENING, ids=lambda cls: cls.repair)
def test_every_narrowed_repair_looks_at_least_daily(
    repair_class: type[AbstractSpookRepair],
) -> None:
    """What a repair reads without saying so is stale for a day, at worst."""
    assert repair_class.inspect_interval is not None
    assert repair_class.inspect_interval <= LOOK_AT_LEAST_DAILY


@pytest.mark.parametrize(
    ("repair_class", "field"),
    DECLARED,
    ids=lambda declared: getattr(declared, "repair", declared),
)
async def test_a_declared_field_changing_is_looked_at(
    hass: HomeAssistant,
    repair_class: type[AbstractSpookRepair],
    field: str,
) -> None:
    """Changed for real, a field a repair declares brings it another look."""
    update = await _changed(hass, _CHANGES[field])

    assert field in update["changes"]
    assert repair_class(hass)._entity_registry_event_worth_a_look(update)  # noqa: SLF001 # pylint: disable=protected-access


@pytest.mark.parametrize("repair_class", LISTENING, ids=lambda cls: cls.repair)
async def test_a_name_picked_in_the_ui_is_let_go(
    hass: HomeAssistant,
    repair_class: type[AbstractSpookRepair],
) -> None:
    """No repair reads what an entity is called, so that brings no look."""
    update = await _changed(
        hass,
        lambda registry, entity_id, _: registry.async_update_entity(
            entity_id, name="Front"
        ),
    )

    assert update["changes"].keys() == {"name"}
    assert not repair_class(hass)._entity_registry_event_worth_a_look(update)  # noqa: SLF001 # pylint: disable=protected-access


@pytest.mark.parametrize("repair_class", LISTENING, ids=lambda cls: cls.repair)
async def test_another_entity_id_is_always_looked_at(
    hass: HomeAssistant,
    repair_class: type[AbstractSpookRepair],
) -> None:
    """Every repair names entities by their entity ID, declared or not."""
    update = await _changed(
        hass,
        lambda registry, entity_id, _: registry.async_update_entity(
            entity_id, new_entity_id="binary_sensor.hall_door"
        ),
    )

    assert repair_class(hass)._entity_registry_event_worth_a_look(update)  # noqa: SLF001 # pylint: disable=protected-access


async def test_a_field_read_without_saying_so_is_caught(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The check every test makes, seen doing it.

    A min/max helper missing a member is described without its own entities,
    which takes its config entry. Not declared, that read fails the test.
    """
    helper = MockConfigEntry(
        domain="min_max", options={"entity_ids": ["sensor.gone"]}, title="Lowest"
    )
    helper.add_to_hass(hass)
    repair = min_max_unknown_sources.SpookRepair(hass)

    monkeypatch.setattr(
        min_max_unknown_sources.SpookRepair,
        "inspect_entity_registry_fields",
        frozenset(),
    )
    await repair.async_inspect()

    assert {(rule, field) for rule, field, _where in registry_reads.undeclared} == {
        ("min_max_unknown_sources", "config_entry_id")
    }
    # Seen, and let go: the check after this test would fail it otherwise.
    registry_reads.undeclared.clear()

    monkeypatch.undo()
    await repair.async_inspect()

    assert not registry_reads.undeclared


async def test_what_spooks_trigger_reads_is_what_it_declares(
    hass: HomeAssistant,
) -> None:
    """The fields the repairs following Spook's trigger declare, no more.

    Those repairs ask the trigger what it would watch, and declare what it
    reads to know. Every way a target picks an entity is asked here, so a
    filter added to the trigger without its field fails, and so does a field
    left declared that nothing reads any more.
    """
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "door")}
    )
    area = ar.async_get(hass).async_create("Hall")
    er.async_get(hass).async_get_or_create(
        "binary_sensor",
        "test",
        "front_door",
        config_entry=entry,
        device_id=device.id,
        original_device_class="door",
    )
    target = {"area_id": area.id, "device_id": device.id, "label_id": "front"}

    with registry_reads.reading() as fields:
        for config in (
            {"target": target},
            {
                "target": target,
                "options": {
                    "integration": ["test"],
                    "config_entry": [entry.entry_id],
                    "device_class": ["door"],
                },
            },
            # Without a target, everything the lists can pick from.
            {"options": {"domain": ["binary_sensor"]}},
            {"target": target, "options": {"exclude_target": {"area_id": area.id}}},
        ):
            async_watched_entity_ids(hass, config)

    assert fields == WATCHED_ENTITY_REGISTRY_FIELDS


class _DailyRepair(AbstractSpookRepair):
    """Repair that looks once a day."""

    domain = "mock"
    repair = "mock_daily"
    inspect_interval = timedelta(days=1)

    inspections = 0

    async def async_inspect(self) -> None:
        """Count the inspection."""
        self.inspections += 1


async def _settle(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the inspection debouncer run whatever it has waiting."""
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=5))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def _wait(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, delta: timedelta
) -> None:
    """Let time pass, and whatever came due with it run."""
    freezer.tick(delta)
    async_fire_time_changed(hass)
    await _settle(hass, freezer)


async def test_a_daily_look_is_counted_from_the_first_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """The daily looks come due spread out, the way the first looks are.

    Every repair is activated at the same moment. Counted from then, every
    daily look of the house came due at once.
    """
    repair = _DailyRepair(hass)
    repair.first_inspection_delay = timedelta(hours=1)
    await repair.async_activate()

    await _wait(hass, freezer, timedelta(hours=1))
    assert repair.inspections == 1

    # A day after activating is not a day after the first look yet.
    await _wait(hass, freezer, timedelta(hours=23, minutes=30))
    assert repair.inspections == 1

    await _wait(hass, freezer, timedelta(hours=1))
    assert repair.inspections == 2  # noqa: PLR2004

    await repair.async_deactivate()
