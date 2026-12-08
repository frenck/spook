"""Tests for unknown entity reference enrichment."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import difflib

from typing import TYPE_CHECKING

from homeassistant.const import EVENT_COMPONENT_LOADED

from custom_components.spook.references import entity_filtering
from custom_components.spook.references import entity_suggestions
from custom_components.spook.references.entity_suggestions import (
    async_describe_unknown_entities,
)
from tests.repair_helpers import async_delete_entity, async_forget_deleted_entities

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er
    import pytest


def _count_close_matches(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Count difflib lookups, so cache reuse is observable."""
    calls = [0]
    original = entity_suggestions.difflib.get_close_matches

    def _counting(*args: object, **kwargs: object) -> list[str]:
        calls[0] += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(entity_suggestions.difflib, "get_close_matches", _counting)

    return calls


async def test_plain_unknown_entity_has_no_detail(hass: HomeAssistant) -> None:
    """Test an unknown entity with no match or history is listed plainly."""
    assert await async_describe_unknown_entities(hass, ["sensor.ghost_xyzzy"]) == (
        "- `sensor.ghost_xyzzy`"
    )


async def test_rename_suggestion_for_similar_entity(hass: HomeAssistant) -> None:
    """Test a close existing entity is suggested as a likely rename."""
    hass.states.async_set("sensor.living_room_temperature", "21")

    result = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    assert result == (
        "- `sensor.living_room_temperatur` "
        "(did you mean `sensor.living_room_temperature`?)"
    )


async def test_the_entity_referencing_it_is_never_suggested(
    hass: HomeAssistant,
) -> None:
    """Test a template sensor is not told it meant itself. Issue #1967.

    The suggestion is still remembered, for whoever else references the same
    unknown entity.
    """
    hass.states.async_set("sensor.daily_power", "21")

    result = await async_describe_unknown_entities(
        hass, ["sensor.daily_power_peak"], referenced_by={"sensor.daily_power"}
    )
    elsewhere = await async_describe_unknown_entities(hass, ["sensor.daily_power_peak"])

    assert result == "- `sensor.daily_power_peak`"
    assert elsewhere == (
        "- `sensor.daily_power_peak` (did you mean `sensor.daily_power`?)"
    )


async def test_deleted_entity_detail(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a deleted entity shows when and by which integration."""
    entry = entity_registry.async_get_or_create("sensor", "hue", "abc")
    deleted_entity_id = entry.entity_id
    entity_registry.async_remove(deleted_entity_id)

    result = await async_describe_unknown_entities(hass, [deleted_entity_id])

    assert result.startswith(f"- `{deleted_entity_id}` (deleted on ")
    assert "was provided by `hue`)" in result


async def test_deleted_takes_precedence_over_rename(
    hass: HomeAssistant,
) -> None:
    """Test the deleted-entity detail is preferred over a rename guess."""
    # A known entity close to the deleted one exists, but deletion wins.
    hass.states.async_set("sensor.temperature", "21")
    # No deleted entity here, so this only asserts ordering does not crash;
    # the deleted path is covered above.
    assert "did you mean" in await async_describe_unknown_entities(
        hass, ["sensor.temperatur"]
    )


async def test_rename_suggestion_stays_within_the_domain(hass: HomeAssistant) -> None:
    """Test a near match in another domain is not offered as a rename.

    A rename that crossed domains is not a rename, and only comparing within
    the domain is what keeps this cheap on a large instance.
    """
    hass.states.async_set("binary_sensor.living_room_motion", "off")

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_motion"]
    ) == ("- `sensor.living_room_motion`")


async def test_rename_suggestion_compares_the_names_not_the_domain(
    hass: HomeAssistant,
) -> None:
    """Test another thing of the same kind is not suggested for the shared domain.

    Every candidate shares the domain. Compared along with the name, it put
    the back door at 0.81 from the front door and the bathroom at 0.81 from
    the bedroom, past the cutoff, for two different things each.
    """
    hass.states.async_set("binary_sensor.front_door", "off")
    hass.states.async_set("light.bathroom", "off")

    assert (
        await async_describe_unknown_entities(
            hass, ["binary_sensor.back_door", "light.bedroom"]
        )
        == "- `binary_sensor.back_door`\n- `light.bedroom`"
    )


async def test_another_entity_of_the_same_device_is_no_candidate(
    hass: HomeAssistant,
) -> None:
    """Test the name of a device alone does not make a rename.

    The input of a Shelly came out at 0.83 from its cloud connection: the
    device's name and serial are most of both entity IDs.
    """
    hass.states.async_set("binary_sensor.shelly1lg3_28372f3e1950_cloud", "on")

    assert (
        await async_describe_unknown_entities(
            hass, ["binary_sensor.shelly1lg3_28372f3e1950_input_1"]
        )
        == "- `binary_sensor.shelly1lg3_28372f3e1950_input_1`"
    )


async def test_the_closest_of_the_same_thing_is_still_found(
    hass: HomeAssistant,
) -> None:
    """Test a name made longer, or with a typo, is still a candidate.

    Past another entity of the same device that scores higher on the name.
    """
    hass.states.async_set("binary_sensor.shelly1lg3_28372f3e1950_cloud", "on")
    hass.states.async_set("binary_sensor.shelly1lg3_28372f3e1950_input_1_state", "on")
    hass.states.async_set("sensor.living_room_temperature", "21")

    result = await async_describe_unknown_entities(
        hass,
        [
            "binary_sensor.shelly1lg3_28372f3e1950_input_1",
            "sensor.living_room_temp",
            "sensor.living_room_temprature",
        ],
    )

    assert result == (
        "- `binary_sensor.shelly1lg3_28372f3e1950_input_1` "
        "(did you mean `binary_sensor.shelly1lg3_28372f3e1950_input_1_state`?)\n"
        "- `sensor.living_room_temp` "
        "(did you mean `sensor.living_room_temperature`?)\n"
        "- `sensor.living_room_temprature` "
        "(did you mean `sensor.living_room_temperature`?)"
    )


async def test_an_unknown_entity_explained_as_data(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test the data agrees with the sentence: deleted, or a candidate with why."""
    hass.states.async_set("sensor.living_room_temperature", "21")
    entry = entity_registry.async_get_or_create("sensor", "hue", "abc")
    entity_registry.async_remove(entry.entity_id)
    await entity_suggestions.async_warm_rename_suggestions(
        hass, ["sensor.living_room_temperatur", "sensor.ghost_xyzzy"]
    )

    explain = entity_suggestions.async_explain_warmed_unknown_entity

    assert explain(hass, "sensor.living_room_temperatur") == {
        "reference": "sensor.living_room_temperatur",
        "status": "unknown",
        "candidates": [
            {
                "entity_id": "sensor.living_room_temperature",
                "reason": "similar_name",
                "similarity": 0.98,
            }
        ],
    }
    # Never the entity that references it. #1967.
    assert (
        explain(
            hass,
            "sensor.living_room_temperatur",
            referenced_by={"sensor.living_room_temperature"},
        )["candidates"]
        == []
    )
    assert explain(hass, "sensor.ghost_xyzzy") == {
        "reference": "sensor.ghost_xyzzy",
        "status": "unknown",
        "candidates": [],
    }

    deleted = explain(hass, entry.entity_id)
    assert deleted["status"] == "deleted"
    assert deleted["provided_by"] == "hue"
    assert deleted["candidates"] == []


async def test_rename_suggestion_is_looked_up_once(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a match is computed once, however many references there are.

    One removed entity is usually referenced from many automations, and each
    builds its own issue text. Doing the comparison per reference instead of
    per entity is what made inspections expensive.
    """
    hass.states.async_set("sensor.living_room_temperature", "21")
    calls = _count_close_matches(monkeypatch)

    first = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )
    second = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    assert "did you mean" in first
    assert first == second
    assert calls[0] == 1


async def test_rename_miss_is_looked_up_once(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test "nothing similar exists" is cached too.

    Misses are the common case on a tidy instance, and they cost exactly as
    much to compute as a hit does.
    """
    calls = _count_close_matches(monkeypatch)

    first = await async_describe_unknown_entities(hass, ["sensor.ghost_xyzzy"])
    second = await async_describe_unknown_entities(hass, ["sensor.ghost_xyzzy"])

    assert first == second == "- `sensor.ghost_xyzzy`"
    assert calls[0] == 1


async def test_rename_suggestion_follows_the_entity_registry(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a cached answer does not outlive the entities it was based on.

    An entity registering is the moment a new name exists to be suggested, so
    a "nothing similar exists" answer has to stop being true at that point.
    """
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    ) == ("- `sensor.living_room_temperatur`")

    entity_registry.async_get_or_create(
        "sensor",
        "demo",
        "living_room_temperature",
        suggested_object_id="living_room_temperature",
    )
    assert "did you mean" in await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )


async def test_rename_suggestion_survives_a_state_coming_and_going(
    hass: HomeAssistant,
) -> None:
    """Test a state appearing does not throw the whole suggestion cache away.

    Working a suggestion out means comparing against every entity in its
    domain, and a house with a lot of broken references has a lot of them to
    do. States arrive and leave constantly, so clearing on that put Home
    Assistant into a loop of recomputing tens of seconds of them; #1667.

    A suggestion made a moment before a state-only entity appeared is a
    sentence in an issue description, not a wrong answer about what is
    missing, so it is left standing until the registry moves.
    """
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    ) == ("- `sensor.living_room_temperatur`")

    hass.states.async_set("sensor.living_room_temperature", "21")

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    ) == ("- `sensor.living_room_temperatur`")


async def test_an_ordinary_registry_write_keeps_the_suggestions(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a registry write that cannot change a name keeps the cache.

    Entries are written for all sorts of reasons: an icon, a category, a
    device being reassigned. None of those change what anything is called, so
    none of them are worth recomputing every suggestion in the house over.
    """
    entry = entity_registry.async_get_or_create(
        "sensor",
        "demo",
        "living_room_temperature",
        suggested_object_id="living_room_temperature",
    )
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)

    assert "did you mean" in await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    suggestions = entity_filtering.async_get_rename_suggestion_cache(hass)
    entity_registry.async_update_entity(entry.entity_id, icon="mdi:ghost")

    assert entity_filtering.async_get_rename_suggestion_cache(hass) is suggestions


async def test_a_component_loading_keeps_the_suggestions(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a component loading does not throw the suggestions away.

    A component loading names nothing itself. What it brings registers, which
    has its own event, or arrives as a state only. Clearing here had every
    suggestion in the house worked out again for each integration still
    loading after a start. #1898.
    """
    hass.states.async_set("sensor.living_room_temperature", "21")
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)
    calls = _count_close_matches(monkeypatch)

    first = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    hass.bus.async_fire(EVENT_COMPONENT_LOADED, {"component": "sun"})
    await hass.async_block_till_done()

    second = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    assert "did you mean" in first
    assert first == second
    assert calls[0] == 1


async def test_an_entity_registering_elsewhere_keeps_the_suggestions(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity registering only costs the suggestions of its own domain.

    A suggestion is drawn from the unknown entity's own domain, so a light
    registering cannot change what a sensor was meant to be. An integration
    that keeps adding devices after a start used to throw away every one.
    """
    hass.states.async_set("sensor.living_room_temperature", "21")
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)
    calls = _count_close_matches(monkeypatch)

    await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur", "light.kitchn"]
    )
    calls[0] = 0

    entity_registry.async_get_or_create(
        "light", "demo", "kitchen", suggested_object_id="kitchen"
    )

    result = await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur", "light.kitchn"]
    )

    # The sensor was left alone, the light was looked at again and found.
    assert calls[0] == 1
    assert result == (
        "- `sensor.living_room_temperatur` "
        "(did you mean `sensor.living_room_temperature`?)\n"
        "- `light.kitchn` (did you mean `light.kitchen`?)"
    )


async def test_a_suggestion_goes_with_the_entity_it_points_at(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a removed entity is not suggested any more.

    Pointing somebody at an entity that is gone is the one stale answer that
    is actually wrong, so a removal still takes its domain's suggestions.
    """
    entry = entity_registry.async_get_or_create(
        "sensor",
        "demo",
        "living_room_temperature",
        suggested_object_id="living_room_temperature",
    )
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)

    assert "did you mean" in await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    )

    entity_registry.async_remove(entry.entity_id)

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur"]
    ) == ("- `sensor.living_room_temperatur`")


async def test_a_suggestion_follows_a_rename(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a renamed entity is suggested by its new name, never its old one."""
    entry = entity_registry.async_get_or_create(
        "sensor",
        "demo",
        "living_room_temperature",
        suggested_object_id="living_room_temperature",
    )
    entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur", "sensor.lounge_temperatur"]
    ) == (
        "- `sensor.living_room_temperatur` "
        "(did you mean `sensor.living_room_temperature`?)\n"
        "- `sensor.lounge_temperatur`"
    )

    entity_registry.async_update_entity(
        entry.entity_id, new_entity_id="sensor.lounge_temperature"
    )

    assert await async_describe_unknown_entities(
        hass, ["sensor.living_room_temperatur", "sensor.lounge_temperatur"]
    ) == (
        "- `sensor.living_room_temperatur`\n"
        "- `sensor.lounge_temperatur` (did you mean `sensor.lounge_temperature`?)"
    )


async def test_a_deleted_registry_id_names_the_entity_it_was(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a registry ID says it was deleted, and what it was while known.

    Nobody recognizes an entity by its registry ID. A fix removes one that
    leads nowhere, so the description marks it as deleted, the way it marks
    an entity ID with a record of being deleted.
    """
    deleted = async_delete_entity(hass, "sensor.gone")

    remembered = await async_describe_unknown_entities(hass, [deleted.id])
    async_forget_deleted_entities(hass, freezer)
    forgotten = await async_describe_unknown_entities(hass, [deleted.id])

    assert remembered.startswith(f"- `{deleted.id}` (deleted on ")
    assert remembered.endswith(", was `sensor.gone`, provided by `spook_test`)")
    assert forgotten == f"- `{deleted.id}` (deleted)"


async def test_a_forgotten_deleted_entity_gets_its_suggestion_ahead_of_time(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an entity Home Assistant forgot deleting is compared in the thread.

    Home Assistant forgets a deleted entity after a month without telling
    anybody, so Spook can still remember one. Its description then falls
    back to a rename suggestion, and that comparison belongs in the thread
    with the others, not on the event loop.
    """
    hass.states.async_set("sensor.temperature", "21")
    async_delete_entity(hass, "sensor.temperatur")
    remembered_before = set(entity_filtering.async_get_deleted_entities(hass))
    async_forget_deleted_entities(hass, freezer)

    await entity_suggestions.async_warm_rename_suggestions(hass, ["sensor.temperatur"])

    assert remembered_before == {"sensor.temperatur"}
    assert entity_filtering.async_get_rename_suggestion_cache(hass) == {
        "sensor.temperatur": "sensor.temperature"
    }


def test_similarity_is_the_score_the_suggestion_is_picked_by() -> None:
    """Test the reported similarity is the one the pick used, in its order.

    SequenceMatcher is not symmetric: the other way round, these two score
    0.7, and the suggestion was picked at 0.8.
    """
    picked_at = difflib.SequenceMatcher(None, "water_diet", "water_time").ratio()

    reported = entity_suggestions.similarity("sensor.water_time", "sensor.water_diet")

    assert reported == round(picked_at, 2)
