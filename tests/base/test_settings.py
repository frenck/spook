"""Tests for remembering which rules somebody switched off."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.storage import Store

from custom_components.spook.base.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    DATA_SETTINGS,
    DEFAULT_LOW_BATTERY_LEVEL,
    DISCOVERY,
    HAPPINESS_CHECKS_OFF,
    IDEAS_NOT_WANTED,
    LOW_BATTERY_LEVEL,
    SIGNAL_EXCLUSIONS_CHANGED,
    SIGNAL_HAPPINESS_CHECKS_CHANGED,
    SIGNAL_RULES_CHANGED,
    SIGNAL_SETTINGS_CHANGED,
    STORAGE_KEY,
    VSCODE_ACCESS,
    XRAY_IN_SIDEBAR,
    async_get_settings,
    async_remove_settings,
    async_setup_settings,
)
from tests.dispatcher_helpers import listen

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

# An image uploaded as the icon, by the ID Home Assistant gave it.
_IMAGE_ID = "0123456789abcdef0123456789abcdef"

# A level somebody set, other than the default.
_SET_LEVEL = 30


async def _write_it_down(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let the save delay pass, and the save land."""
    freezer.tick(timedelta(minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


def _follow(hass: HomeAssistant) -> list[frozenset[str]]:
    """Return the list every change of rules is added to."""
    heard: list[frozenset[str]] = []

    @callback
    def _hear(rule_ids: frozenset[str]) -> None:
        heard.append(rule_ids)

    async_dispatcher_connect(hass, SIGNAL_RULES_CHANGED, _hear)
    return heard


def _follow_exclusions(hass: HomeAssistant) -> list[str]:
    """Return the list every change of the exclusion list is added to."""
    heard: list[str] = []

    @callback
    def _hear(kind: str) -> None:
        heard.append(kind)

    async_dispatcher_connect(hass, SIGNAL_EXCLUSIONS_CHANGED, _hear)
    return heard


async def test_every_rule_is_on_by_default(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a Spook that was never told anything has every rule on."""
    await async_setup_settings(hass)

    assert async_get_settings(hass).is_enabled("automation_unknown_entity_references")
    assert STORAGE_KEY not in hass_storage


async def test_switching_off_is_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test only the rules that are off go on disk, after the save delay."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_rules_enabled({"empty_areas": False, "unused_labels": True})

    assert not settings.is_enabled("empty_areas")
    assert settings.is_enabled("unused_labels")
    assert STORAGE_KEY not in hass_storage

    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {"empty_areas": {"enabled": False}}
    }


async def test_switching_back_on_takes_it_off_disk(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule switched back on leaves nothing about it on disk."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_set_rules_enabled({"empty_areas": False})
    await _write_it_down(hass, freezer)

    settings.async_set_rules_enabled({"empty_areas": True})
    await _write_it_down(hass, freezer)

    assert settings.is_enabled("empty_areas")
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


async def test_several_at_once_are_one_signal(hass: HomeAssistant) -> None:
    """Test switching several rules at once tells about all of them, once."""
    await async_setup_settings(hass)
    heard = _follow(hass)

    async_get_settings(hass).async_set_rules_enabled(
        {"empty_areas": False, "unused_labels": False}
    )

    assert heard == [frozenset({"empty_areas", "unused_labels"})]


async def test_only_what_changed_is_in_the_signal(hass: HomeAssistant) -> None:
    """Test a rule that already was what it was asked to be is left out."""
    await async_setup_settings(hass)
    heard = _follow(hass)

    async_get_settings(hass).async_set_rules_enabled(
        {"empty_areas": False, "unused_labels": True}
    )

    assert heard == [frozenset({"empty_areas"})]


async def test_no_change_is_no_save_and_no_signal(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test asking for what already is changes nothing, on disk or anywhere."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False}}},
    }
    await async_setup_settings(hass)
    hass_storage.pop(STORAGE_KEY)
    heard = _follow(hass)

    async_get_settings(hass).async_set_rules_enabled(
        {"empty_areas": False, "unused_labels": True}
    )
    await _write_it_down(hass, freezer)

    assert not heard
    assert STORAGE_KEY not in hass_storage


async def test_rules_spook_does_not_know_are_kept(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule that is not there this run keeps being off on disk.

    A repair that failed to load is not known for the run either, and
    forgetting it was off would switch it on with the next Spook that loads.
    """
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {
                "a_rule_from_some_other_spook": {"enabled": False, "later": 3},
            }
        },
    }
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_rules_enabled({"empty_areas": False})
    await _write_it_down(hass, freezer)

    assert not settings.is_enabled("a_rule_from_some_other_spook")
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {
            "a_rule_from_some_other_spook": {"enabled": False, "later": 3},
            "empty_areas": {"enabled": False},
        }
    }


async def test_switching_on_keeps_other_settings_of_the_rule(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rule switched on keeps what else is set for it."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False, "later": 3}}},
    }
    await async_setup_settings(hass)

    async_get_settings(hass).async_set_rules_enabled({"empty_areas": True})
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {"empty_areas": {"later": 3}}}


@pytest.mark.parametrize(
    "stored",
    [
        None,
        "rules",
        ["empty_areas"],
        {},
        {"rules": None},
        {"rules": ["empty_areas"]},
        {"rules": {"empty_areas": False}},
        {"rules": {"empty_areas": None}},
        {"rules": {"empty_areas": {"enabled": "no"}}},
        {"rules": {"empty_areas": {"enabled": 0}}},
    ],
)
async def test_a_damaged_store_does_not_stop_setting_up(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test settings set up from a damaged file, and a rule unreadable is on.

    The file can be edited by hand or come back from an old backup. Whatever
    is in it, Spook has to set up.
    """
    hass_storage[STORAGE_KEY] = {"version": 1, "key": STORAGE_KEY, "data": stored}

    await async_setup_settings(hass)

    assert async_get_settings(hass).is_enabled("empty_areas")


async def test_what_is_sound_in_a_damaged_store_is_kept(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test one unreadable rule does not cost the others."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {
                "empty_areas": "off",
                "unused_labels": {"enabled": "off"},
                "empty_floors": {"enabled": False},
            }
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.is_enabled("empty_areas")
    assert settings.is_enabled("unused_labels")
    assert not settings.is_enabled("empty_floors")


async def test_a_file_from_before_the_label_loads(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a file written before Spook had a label loads, without one."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False}}},
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.exclusion_label_id is None
    assert not settings.is_enabled("empty_areas")


@pytest.mark.parametrize("label_id", [None, "", 42, ["spook"]])
async def test_a_label_id_that_makes_no_sense_is_none(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    label_id: Any,
) -> None:
    """Test anything but an ID there reads as no label, and costs no rule."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {"empty_areas": {"enabled": False}},
            "exclusion_label_id": label_id,
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.exclusion_label_id is None
    assert not settings.is_enabled("empty_areas")


async def test_the_label_is_written_down_next_to_the_rules(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the ID of the label goes on disk, and rules switched off stay."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_set_rules_enabled({"empty_areas": False})

    settings.async_set_exclusion_label_id("excluded_from_spook")
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {"empty_areas": {"enabled": False}},
        "exclusion_label_id": "excluded_from_spook",
    }


async def test_a_reload_before_it_is_written_loses_nothing(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test setting up again inside the save delay keeps the latest change.

    Reading the disk again on a reload would start from before the change,
    and the old copy writing late would race the new one.
    """
    await async_setup_settings(hass)
    async_get_settings(hass).async_set_rules_enabled({"empty_areas": False})

    await async_setup_settings(hass)

    assert not async_get_settings(hass).is_enabled("empty_areas")
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {"empty_areas": {"enabled": False}}
    }


async def test_without_spook_set_up_nothing_is_written(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the settings of a manager without Spook around it stay in memory."""
    settings = async_get_settings(hass)

    settings.async_set_rules_enabled({"empty_areas": False})
    await _write_it_down(hass, freezer)

    assert not settings.is_enabled("empty_areas")
    assert not settings.is_written_down
    assert STORAGE_KEY not in hass_storage


async def test_setting_up_replaces_the_copy_kept_in_memory(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a copy that is never written down does not stand in for the file."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False}}},
    }
    async_get_settings(hass)

    await async_setup_settings(hass)

    assert async_get_settings(hass).is_written_down
    assert not async_get_settings(hass).is_enabled("empty_areas")


async def test_removing_takes_the_file_and_a_save_waiting(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test removing Spook removes the file, and a save waiting does not return it."""
    await async_setup_settings(hass)
    async_get_settings(hass).async_set_rules_enabled({"empty_areas": False})

    await async_remove_settings(hass)
    await _write_it_down(hass, freezer)

    assert STORAGE_KEY not in hass_storage
    assert DATA_SETTINGS not in hass.data


async def test_removing_without_being_loaded_takes_the_file(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test removing a Spook that did not load this run still takes the file."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False}}},
    }

    await async_remove_settings(hass)

    assert STORAGE_KEY not in hass_storage


async def test_nothing_is_excluded_by_default(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a Spook that was never told anything excludes nothing."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.excluded("entity") == frozenset()
    assert settings.excluded("device") == frozenset()
    assert settings.excluded("area") == frozenset()
    assert STORAGE_KEY not in hass_storage


async def test_an_exclusion_is_written_down_next_to_the_rules(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the list goes on disk sorted, by kind, and only kinds with IDs."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_set_rules_enabled({"empty_areas": False})

    settings.async_add_exclusion("entity", "automation.zombie")
    settings.async_add_exclusion("entity", "alert.haunted")
    settings.async_add_exclusion("area", "attic")
    await _write_it_down(hass, freezer)

    assert settings.excluded("entity") == {"alert.haunted", "automation.zombie"}
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {"empty_areas": {"enabled": False}},
        "exclusions": {
            "entity": ["alert.haunted", "automation.zombie"],
            "area": ["attic"],
        },
    }


async def test_dashboards_and_config_entries_are_read_back(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a dashboard and a config entry on disk are on the list again."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            "exclusions": {
                "dashboard": ["lovelace", "ghost-house"],
                "config_entry": ["01JGHOSTENTRYXXXXXXXXXXXXX"],
            },
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.excluded("dashboard") == {"lovelace", "ghost-house"}
    assert settings.excluded("config_entry") == {"01JGHOSTENTRYXXXXXXXXXXXXX"}


async def test_floors_and_the_kinds_of_one_rule_are_read_back(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test a floor, and each thing one rule is about, on disk is on the list."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            "exclusions": {
                "floor": ["attic"],
                "blueprint": ["automation:spooky/motion_light.yaml"],
                "assist_pipeline": ["01JGHOSTPIPELINEXXXXXXXXXX"],
                "label": ["haunted"],
                "notify_service": ["everyone"],
                "dashboard_resource": ["module|/local/card.js"],
                "www_folder": ["."],
            },
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert (
        settings.excluded("floor"),
        settings.excluded("blueprint"),
        settings.excluded("assist_pipeline"),
        settings.excluded("label"),
        settings.excluded("notify_service"),
        settings.excluded("dashboard_resource"),
        settings.excluded("www_folder"),
    ) == (
        {"attic"},
        {"automation:spooky/motion_light.yaml"},
        {"01JGHOSTPIPELINEXXXXXXXXXX"},
        {"haunted"},
        {"everyone"},
        {"module|/local/card.js"},
        {"."},
    )


async def test_removing_the_last_exclusion_takes_it_off_disk(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test an empty list leaves nothing about it on disk."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_add_exclusion("device", "a_device")
    await _write_it_down(hass, freezer)

    settings.async_remove_exclusion("device", "a_device")
    await _write_it_down(hass, freezer)

    assert settings.excluded("device") == frozenset()
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


async def test_an_exclusion_is_one_signal_with_its_kind(hass: HomeAssistant) -> None:
    """Test putting one on and taking it off again tells about each, by kind."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    heard = _follow_exclusions(hass)

    settings.async_add_exclusion("area", "attic")
    settings.async_remove_exclusion("area", "attic")

    assert heard == ["area", "area"]


async def test_adding_twice_is_one_save_and_one_signal(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test putting on what is on already changes nothing, on disk or anywhere."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    heard = _follow_exclusions(hass)
    settings.async_add_exclusion("entity", "alert.haunted")
    await _write_it_down(hass, freezer)
    # The premise: the first one was written down, and told.
    assert hass_storage.pop(STORAGE_KEY)["data"]["exclusions"] == {
        "entity": ["alert.haunted"]
    }
    assert heard == ["entity"]

    settings.async_add_exclusion("entity", "alert.haunted")
    await _write_it_down(hass, freezer)

    assert heard == ["entity"]
    assert STORAGE_KEY not in hass_storage


async def test_removing_what_is_not_there_is_no_signal(hass: HomeAssistant) -> None:
    """Test taking off what is not on the list tells nobody."""
    await async_setup_settings(hass)
    heard = _follow_exclusions(hass)

    async_get_settings(hass).async_remove_exclusion("entity", "alert.haunted")

    assert not heard


async def test_a_renamed_entity_moves_along_once(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test a rename moves the exclusion to the new ID, in one write and signal."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_add_exclusion("entity", "automation.zombie")
    heard = _follow_exclusions(hass)

    settings.async_rename_excluded_entity("automation.zombie", "automation.ghoul")
    await _write_it_down(hass, freezer)

    assert heard == ["entity"]
    assert settings.excluded("entity") == {"automation.ghoul"}
    assert hass_storage[STORAGE_KEY]["data"]["exclusions"] == {
        "entity": ["automation.ghoul"]
    }


async def test_a_rename_of_what_is_not_excluded_is_no_change(
    hass: HomeAssistant,
) -> None:
    """Test a rename of an entity that is not on the list tells nobody."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    settings.async_add_exclusion("entity", "automation.zombie")
    heard = _follow_exclusions(hass)

    settings.async_rename_excluded_entity("light.ghost", "light.phantom")

    assert not heard
    assert settings.excluded("entity") == {"automation.zombie"}


@pytest.mark.parametrize(
    "exclusions",
    [
        None,
        "entity",
        ["automation.zombie"],
        {"entity": "automation.zombie"},
        {"entity": None, "device": {"a_device": True}},
        {"entity": [42, None, "", ["automation.zombie"]]},
    ],
)
async def test_a_damaged_exclusion_list_excludes_nothing(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    exclusions: Any,
) -> None:
    """Test a list that makes no sense excludes nothing, and costs no rule."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {"empty_areas": {"enabled": False}},
            "exclusions": exclusions,
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.excluded("entity") == frozenset()
    assert settings.excluded("device") == frozenset()
    assert not settings.is_enabled("empty_areas")


async def test_what_is_sound_in_a_damaged_exclusion_list_is_kept(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test an ID that is no ID does not cost the IDs next to it."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            "exclusions": {
                "entity": ["alert.haunted", 42, None, ""],
                "device": "a_device",
                "area": ["attic"],
            },
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.excluded("entity") == {"alert.haunted"}
    assert settings.excluded("device") == frozenset()
    assert settings.excluded("area") == {"attic"}


async def test_kinds_spook_does_not_know_are_kept(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test kinds from a later Spook go back on disk exactly as they were.

    Going back to this Spook for a while should not forget what the later
    one excluded.
    """
    later = {"seance": ["lovelace", 3], "haunting": {"upstairs": True}}
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, "exclusions": {**later, "area": ["attic"]}},
    }
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_add_exclusion("device", "a_device")
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"]["exclusions"] == {
        "device": ["a_device"],
        "area": ["attic"],
        **later,
    }


async def test_a_battery_is_low_at_the_default(hass: HomeAssistant) -> None:
    """Test the low battery level is the default until somebody sets another.

    That it is Home Assistant's own 20 is pinned by the happiness tests.
    """
    await async_setup_settings(hass)

    assert async_get_settings(hass).low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


async def test_the_low_battery_level_is_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test another level goes on disk, is read back, and the default leaves."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    level = DEFAULT_LOW_BATTERY_LEVEL + 10
    settings.async_set_numbers({LOW_BATTERY_LEVEL: level})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {},
        "low_battery_level": level,
    }

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    assert async_get_settings(hass).low_battery_level == level

    # Back at the default, nothing is written down: a later Spook that moves
    # the default moves it for this home too.
    async_get_settings(hass).async_set_numbers(
        {LOW_BATTERY_LEVEL: DEFAULT_LOW_BATTERY_LEVEL}
    )
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


async def test_the_low_battery_level_is_one_signal_per_change(
    hass: HomeAssistant,
) -> None:
    """Test a new level tells who follows, and the same level again does not."""
    heard: list[None] = []

    @callback
    def _hear() -> None:
        heard.append(None)

    async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _hear)
    settings = async_get_settings(hass)

    settings.async_set_numbers({LOW_BATTERY_LEVEL: 25})
    settings.async_set_numbers({LOW_BATTERY_LEVEL: 25})

    assert heard == [None]


async def test_discovery_switched_off_is_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test off goes on disk, is read back, and on again leaves the disk.

    On is the default, and a default is never written down: a home that
    never touched the switch has nothing on disk that says so.
    """
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert settings.switch(DISCOVERY)

    settings.async_set_switches({DISCOVERY: False})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}, "discovery": False}

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    assert not async_get_settings(hass).switch(DISCOVERY)

    async_get_settings(hass).async_set_switches({DISCOVERY: True})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


async def test_xray_is_out_of_the_sidebar_unless_switched_on(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test X-ray's item is off by default, and on goes on disk and is read back.

    Off is the default, so a home that never touched the switch has nothing
    on disk, and follows the default. Switched on, it says so on disk, and
    stays on after a restart.
    """
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert not settings.switch(XRAY_IN_SIDEBAR)

    settings.async_set_switches({XRAY_IN_SIDEBAR: True})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}, "xray_in_sidebar": True}

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    assert async_get_settings(hass).switch(XRAY_IN_SIDEBAR)

    async_get_settings(hass).async_set_switches({XRAY_IN_SIDEBAR: False})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


@pytest.mark.parametrize("stored", [True, False])
async def test_xray_in_the_sidebar_on_disk_is_kept(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: bool,  # noqa: FBT001
) -> None:
    """Test what an earlier run wrote down for X-ray's item is what it is now."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, "xray_in_sidebar": stored},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).switch(XRAY_IN_SIDEBAR) is stored


async def test_a_switch_is_one_signal_per_flip(hass: HomeAssistant) -> None:
    """Test a flip tells who follows, and the same again does not."""
    heard: list[None] = []

    @callback
    def _hear() -> None:
        heard.append(None)

    async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _hear)
    settings = async_get_settings(hass)

    settings.async_set_switches({DISCOVERY: False})
    settings.async_set_switches({DISCOVERY: False})

    assert heard == [None]


@pytest.mark.parametrize("stored", [0, 1, "off", "no", [False], {}])
async def test_a_stored_switch_that_makes_no_sense_is_the_default(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test anything but a yes or a no on disk reads as on, and costs no rule."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {"empty_areas": {"enabled": False}},
            "discovery": stored,
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.switch(DISCOVERY)
    assert not settings.is_enabled("empty_areas")


@pytest.mark.parametrize("flip", [0, 1, "off", None])
async def test_a_flip_that_is_no_yes_or_no_changes_nothing(
    hass: HomeAssistant, flip: Any
) -> None:
    """Test a switch only takes a yes or a no, and a number set with it stays."""
    settings = async_get_settings(hass)

    with pytest.raises(TypeError, match="on or off"):
        settings.async_set(numbers={LOW_BATTERY_LEVEL: 30}, switches={DISCOVERY: flip})

    assert settings.switch(DISCOVERY)
    assert settings.low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


async def test_where_vscode_connects_from_is_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test the home network is the default and never on disk, another pick is read back."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert settings.choice(VSCODE_ACCESS) == "home_network"

    heard: list[None] = []
    listen(hass, SIGNAL_SETTINGS_CHANGED, lambda: heard.append(None))
    settings.async_set(choices={VSCODE_ACCESS: "anywhere"})
    settings.async_set(choices={VSCODE_ACCESS: "anywhere"})
    assert len(heard) == 1

    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {},
        "vscode_access": "anywhere",
    }

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    assert async_get_settings(hass).choice(VSCODE_ACCESS) == "anywhere"

    async_get_settings(hass).async_set(choices={VSCODE_ACCESS: "home_network"})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


@pytest.mark.parametrize("stored", ["", "home", "Nowhere", None, True, ["nowhere"]])
async def test_where_vscode_connects_from_on_disk_that_makes_no_sense(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: Any,
) -> None:
    """Test what is no choice on disk reads as the home network, the default."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, "vscode_access": stored},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).choice(VSCODE_ACCESS) == "home_network"


@pytest.mark.parametrize("access", ["home", "", None, True])
async def test_where_vscode_connects_from_that_is_no_choice_changes_nothing(
    hass: HomeAssistant, access: Any
) -> None:
    """Test only a choice is taken, and a number set with it stays."""
    settings = async_get_settings(hass)

    with pytest.raises(ValueError, match="vscode_access is one of"):
        settings.async_set(
            numbers={LOW_BATTERY_LEVEL: 30}, choices={VSCODE_ACCESS: access}
        )

    assert settings.choice(VSCODE_ACCESS) == "home_network"
    assert settings.low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


@pytest.mark.parametrize("level", [0, 100, -5, 20.5, "30", True, None, [30]])
async def test_a_low_battery_level_that_makes_no_sense_is_the_default(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    level: Any,
) -> None:
    """Test a level Spook cannot use reads as the default, and costs no rule."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {"empty_areas": {"enabled": False}},
            "low_battery_level": level,
        },
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.low_battery_level == DEFAULT_LOW_BATTERY_LEVEL
    assert not settings.is_enabled("empty_areas")


@pytest.mark.parametrize(
    "values",
    [
        {"haunting_level": 3},
        {LOW_BATTERY_LEVEL: 0},
        {LOW_BATTERY_LEVEL: 100},
        {LOW_BATTERY_LEVEL: True},
        {LOW_BATTERY_LEVEL: 30, "haunting_level": 3},
    ],
)
async def test_a_number_that_makes_no_sense_changes_nothing(
    hass: HomeAssistant, values: dict[str, Any]
) -> None:
    """Test an unknown setting or a value out of range is refused, all of it."""
    settings = async_get_settings(hass)

    with pytest.raises(ValueError, match=r"no setting|whole number"):
        settings.async_set_numbers(values)

    assert settings.low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


async def test_nothing_sets_a_browser_tab_title_or_icon(hass: HomeAssistant) -> None:
    """Test a Spook that was never told one has neither: Home Assistant's own."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.text(BROWSER_TAB_TITLE) is None
    assert settings.text(BROWSER_TAB_ICON) is None


async def test_a_browser_tab_title_and_icon_are_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test they go on disk tidied up, are read back, and leave once cleared."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_texts(
        {BROWSER_TAB_TITLE: "  Beach house ", BROWSER_TAB_ICON: _IMAGE_ID}
    )
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {
        "rules": {},
        "browser_tab_title": "Beach house",
        "browser_tab_icon": _IMAGE_ID,
    }

    hass.data.pop(DATA_SETTINGS)
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert settings.text(BROWSER_TAB_TITLE) == "Beach house"
    assert settings.text(BROWSER_TAB_ICON) == _IMAGE_ID

    # Nothing but spaces is no title, same as none at all.
    settings.async_set_texts({BROWSER_TAB_TITLE: "   ", BROWSER_TAB_ICON: None})
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"] == {"rules": {}}


async def test_a_browser_tab_title_is_one_signal_per_change(
    hass: HomeAssistant,
) -> None:
    """Test a new title tells who follows, and the same title again does not."""
    heard: list[None] = []

    @callback
    def _hear() -> None:
        heard.append(None)

    async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _hear)
    settings = async_get_settings(hass)

    settings.async_set_texts({BROWSER_TAB_TITLE: "Beach house"})
    settings.async_set_texts({BROWSER_TAB_TITLE: " Beach house"})
    settings.async_set_texts({BROWSER_TAB_ICON: None})

    assert heard == [None]


async def test_numbers_and_texts_together_are_one_change(
    hass: HomeAssistant,
) -> None:
    """Test a number and a text set together are one save, and one signal."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    heard: list[None] = []

    @callback
    def _hear() -> None:
        heard.append(None)

    async_dispatcher_connect(hass, SIGNAL_SETTINGS_CHANGED, _hear)

    with patch.object(Store, "async_delay_save") as delay_save:
        settings.async_set(
            numbers={LOW_BATTERY_LEVEL: _SET_LEVEL},
            texts={BROWSER_TAB_TITLE: "Beach house"},
        )

    assert delay_save.call_count == 1
    assert heard == [None]
    assert settings.low_battery_level == _SET_LEVEL
    assert settings.text(BROWSER_TAB_TITLE) == "Beach house"


async def test_a_text_that_makes_no_sense_leaves_the_numbers_alone(
    hass: HomeAssistant,
) -> None:
    """Test one refused value refuses the lot, numbers asked along with it too."""
    settings = async_get_settings(hass)

    with pytest.raises(ValueError, match="title"):
        settings.async_set(
            numbers={LOW_BATTERY_LEVEL: _SET_LEVEL},
            texts={BROWSER_TAB_TITLE: "x" * 65},
        )

    assert settings.low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


@pytest.mark.parametrize(
    "values",
    [
        {"haunting_title": "Boo"},
        {BROWSER_TAB_TITLE: 42},
        {BROWSER_TAB_ICON: [_IMAGE_ID]},
        {BROWSER_TAB_TITLE: "x" * 65},
        {BROWSER_TAB_TITLE: "Beach\nhouse"},
        {BROWSER_TAB_ICON: "/local/tab.png"},
        {BROWSER_TAB_ICON: "https://example.com/tab.png"},
        {BROWSER_TAB_ICON: _IMAGE_ID.upper()},
        {BROWSER_TAB_ICON: _IMAGE_ID[:-1]},
        {BROWSER_TAB_ICON: f"{_IMAGE_ID}/../secrets.yaml"},
        {BROWSER_TAB_TITLE: "Beach house", BROWSER_TAB_ICON: "/local/tab.png"},
    ],
)
async def test_a_text_that_makes_no_sense_changes_nothing(
    hass: HomeAssistant, values: dict[str, Any]
) -> None:
    """Test an unknown setting or a value Spook cannot use is refused, all of it.

    An icon is the ID of an uploaded image, and nothing that could be another
    site or a path. Not text at all is the same error as any other value
    Spook cannot use, not a crash on the way to checking it.
    """
    settings = async_get_settings(hass)

    with pytest.raises(ValueError, match=r"no setting|title|icon"):
        settings.async_set_texts(values)

    assert settings.text(BROWSER_TAB_TITLE) is None
    assert settings.text(BROWSER_TAB_ICON) is None


@pytest.mark.parametrize(
    ("key", "value"),
    [
        (BROWSER_TAB_TITLE, 42),
        (BROWSER_TAB_TITLE, "x" * 65),
        (BROWSER_TAB_ICON, "/local/tab.png"),
        (BROWSER_TAB_ICON, [_IMAGE_ID]),
    ],
)
async def test_a_text_on_disk_that_makes_no_sense_is_unset(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    key: str,
    value: Any,
) -> None:
    """Test a value Spook would not take from a frontend is not read from disk.

    The file can be edited by hand. A path in there is no icon either: that
    is what an icon was, before it was an upload.
    """
    caplog.set_level(logging.DEBUG)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {"empty_areas": {"enabled": False}}, key: value},
    }

    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.text(key) is None
    assert not settings.is_enabled("empty_areas")
    assert f"Spook could not read its {key}, leaving it unset" in caplog.text


@pytest.mark.parametrize("value", ["", "   "])
async def test_a_title_on_disk_of_nothing_but_spaces_is_unset_quietly(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
    value: str,
) -> None:
    """Test a title of nothing but spaces is unset, and not a title gone wrong.

    That is how a frontend unsets one too, so there is nothing to tell.
    """
    caplog.set_level(logging.DEBUG)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, BROWSER_TAB_TITLE: value},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).text(BROWSER_TAB_TITLE) is None
    assert "could not read" not in caplog.text


async def test_uploaded_icons_on_disk_count_only_what_was_dropped(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the same ID twice is no icon Spook could not read.

    Only the IDs that are not the shape of one are dropped, and counted.
    """
    caplog.set_level(logging.DEBUG)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, "browser_tab_icon_uploads": [_IMAGE_ID, _IMAGE_ID]},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).icon_uploads == {_IMAGE_ID}
    assert "uploaded icons it could not read" not in caplog.text


async def test_uploaded_icons_on_disk_that_make_no_sense_are_counted(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test the IDs Spook drops are counted, next to a duplicate it keeps."""
    caplog.set_level(logging.DEBUG)
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            "browser_tab_icon_uploads": [_IMAGE_ID, _IMAGE_ID, "../x.yaml", 42],
        },
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).icon_uploads == {_IMAGE_ID}
    assert "Spook dropped 2 uploaded icons it could not read" in caplog.text


async def test_uploaded_icons_are_written_down_and_read_back(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the images Spook uploaded survive a restart, and only real IDs.

    They are what makes an image Spook's to delete. An ID in the file that
    is not the shape of one is no image Spook ever uploaded.
    """
    other = "fedcba9876543210fedcba9876543210"
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {
            "rules": {},
            "browser_tab_icon_uploads": [_IMAGE_ID, "../../secrets.yaml", 42],
        },
    }
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    assert settings.icon_uploads == {_IMAGE_ID}

    settings.async_add_icon_upload(other)
    settings.async_forget_icon_upload(_IMAGE_ID)
    await _write_it_down(hass, freezer)

    assert hass_storage[STORAGE_KEY]["data"]["browser_tab_icon_uploads"] == [other]

    settings.async_forget_icon_upload(other)
    await _write_it_down(hass, freezer)

    assert "browser_tab_icon_uploads" not in hass_storage[STORAGE_KEY]["data"]


async def test_every_idea_is_wanted_by_default(hass: HomeAssistant) -> None:
    """Test a Spook that was never told anything leaves no idea out."""
    await async_setup_settings(hass)

    assert async_get_settings(hass).ideas_not_wanted == frozenset()


async def test_ideas_not_wanted_are_one_signal_per_change(hass: HomeAssistant) -> None:
    """Test saying it twice is no change, and taking it back is one."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    assert settings.async_set_ideas_wanted(["leak_alert"], wanted=False)
    assert not settings.async_set_ideas_wanted(["leak_alert"], wanted=False)
    assert settings.async_set_ideas_wanted(["leak_alert", "other"], wanted=True)
    assert not settings.async_set_ideas_wanted(["leak_alert"], wanted=True)


@pytest.mark.parametrize(
    ("stored", "read"),
    [
        (["leak_alert", "", 7, None], {"leak_alert"}),
        ("leak_alert", set()),
        ({"leak_alert": True}, set()),
        # An idea the catalogue no longer knows is kept: a later Spook may.
        (["an_idea_of_tomorrow"], {"an_idea_of_tomorrow"}),
    ],
)
async def test_ideas_not_wanted_that_make_no_sense_are_dropped(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: object,
    read: set[str],
) -> None:
    """Test a damaged list keeps what it can read, and sets up anyway."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, IDEAS_NOT_WANTED: stored},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).ideas_not_wanted == read


async def test_every_check_of_the_happiness_is_on_by_default(
    hass: HomeAssistant,
) -> None:
    """Test a Spook that was never told anything leaves no check out."""
    await async_setup_settings(hass)

    assert async_get_settings(hass).happiness_checks_off == frozenset()


async def test_checks_of_the_happiness_are_one_signal_per_change(
    hass: HomeAssistant,
) -> None:
    """Test switching several is one signal, and switching twice is none."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)
    told: list[frozenset[str]] = []
    listen(
        hass,
        SIGNAL_HAPPINESS_CHECKS_CHANGED,
        lambda: told.append(settings.happiness_checks_off),
    )

    both = {"low_batteries": False, "automatic_backup_on": False}
    settings.async_set_happiness_checks_enabled(both)
    settings.async_set_happiness_checks_enabled(both)
    assert told == [set(both)]

    # The other one stays off.
    settings.async_set_happiness_checks_enabled({"low_batteries": True})
    assert told == [set(both), {"automatic_backup_on"}]


async def test_checks_of_the_happiness_that_are_off_are_written_down(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test they go on disk, and leave nothing behind once on again."""
    await async_setup_settings(hass)
    settings = async_get_settings(hass)

    settings.async_set_happiness_checks_enabled(
        {"low_batteries": False, "automatic_backup_on": False}
    )
    await _write_it_down(hass, freezer)
    assert hass_storage[STORAGE_KEY]["data"][HAPPINESS_CHECKS_OFF] == [
        "automatic_backup_on",
        "low_batteries",
    ]

    settings.async_set_happiness_checks_enabled(
        {"low_batteries": True, "automatic_backup_on": True}
    )
    await _write_it_down(hass, freezer)
    assert HAPPINESS_CHECKS_OFF not in hass_storage[STORAGE_KEY]["data"]


@pytest.mark.parametrize(
    ("stored", "read"),
    [
        (["low_batteries", "", 7, None], {"low_batteries"}),
        ("low_batteries", set()),
        ({"low_batteries": True}, set()),
        # A check the catalogue no longer knows is kept: a later Spook may.
        (["a_check_of_tomorrow"], {"a_check_of_tomorrow"}),
    ],
)
async def test_checks_that_are_off_and_make_no_sense_are_dropped(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    stored: object,
    read: set[str],
) -> None:
    """Test a damaged list keeps what it can read, and sets up anyway."""
    hass_storage[STORAGE_KEY] = {
        "version": 1,
        "key": STORAGE_KEY,
        "data": {"rules": {}, HAPPINESS_CHECKS_OFF: stored},
    }

    await async_setup_settings(hass)

    assert async_get_settings(hass).happiness_checks_off == read
