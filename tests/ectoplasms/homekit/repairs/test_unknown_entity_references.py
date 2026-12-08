"""Tests for the HomeKit unknown entity references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er
from homeassistant.config_entries import (
    SOURCE_IMPORT,
    SOURCE_USER,
    ConfigEntryDisabler,
)
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.references.entity_filtering import (
    async_setup_all_entity_ids_cache_invalidation,
)
from custom_components.spook.ectoplasms.homekit.repairs.unknown_entity_references import (
    SpookRepair,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir


def _bridge(
    hass: HomeAssistant,
    *,
    include: list[str] | None = None,
    exclude: list[str] | None = None,
    entity_config: dict[str, Any] | None = None,
    source: str = SOURCE_USER,
    **kwargs: Any,
) -> MockConfigEntry:
    """Add a HomeKit bridge with an entity filter, the way HomeKit stores one.

    Only added, not set up: the repair reads the options, and setting HomeKit
    up for real would start a HomeKit server.
    """
    entry = MockConfigEntry(
        domain="homekit",
        title="HASS Bridge",
        source=source,
        options={
            "filter": {
                "include_domains": [],
                "include_entities": include or [],
                "exclude_domains": [],
                "exclude_entities": exclude or [],
            },
            "entity_config": entity_config or {},
        },
        **kwargs,
    )
    entry.add_to_hass(hass)
    return entry


async def test_an_included_entity_that_is_gone_is_reported(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge including an entity that does not exist is reported."""
    hass.states.async_set("light.kitchen", "on")
    entry = _bridge(hass, include=["light.kitchen", "light.renamed_away"])

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_key == "homekit_unknown_entity_references"
    assert issue.translation_placeholders["bridge"] == "HASS Bridge"
    assert "light.renamed_away" in issue.translation_placeholders["entities"]
    assert "light.kitchen" not in issue.translation_placeholders["entities"]


async def test_an_excluded_entity_that_is_gone_is_reported_as_excluded(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an exclude that no longer matches anything is reported, marked.

    Renamed, the entity is not excluded any more and shows up in the Home
    app, which is the opposite of what the list asked for.
    """
    entry = _bridge(hass, exclude=["switch.renamed_away"])

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert (
        "`switch.renamed_away` (excluded)" in issue.translation_placeholders["entities"]
    )


async def test_a_bridge_naming_only_existing_entities_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test known entities, also those only in the registry, are not reported."""
    hass.states.async_set("light.kitchen", "on")
    entry = _bridge(hass, include=["light.kitchen"])

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_a_bridge_from_yaml_says_to_edit_the_yaml(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge set up in YAML gets the text that sends you there.

    HomeKit's own options flow turns an imported bridge away, so a link to
    Configure would lead nowhere.
    """
    entry = _bridge(hass, include=["light.renamed_away"], source=SOURCE_IMPORT)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_key == "homekit_unknown_entity_references_yaml"


async def test_a_disabled_bridge_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge that is turned off is not reported on."""
    entry = _bridge(
        hass, include=["light.renamed_away"], disabled_by=ConfigEntryDisabler.USER
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_an_entity_that_shows_up_late_clears_the_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an entity arriving after the first look takes the issue away.

    Plenty of entities never touch the registry, and arrive as a state well
    after Home Assistant started.
    """
    # Spook keeps the known entity IDs cached, and forgets them when one
    # comes or goes. Without that, the second look sees the first one's list.
    async_setup_all_entity_ids_cache_invalidation(hass)
    entry = _bridge(hass, include=["sensor.late"])
    repair = SpookRepair(hass)

    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    hass.states.async_set("sensor.late", "1")
    await hass.async_block_till_done()
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert SpookRepair.inspect_on_entity_added_or_removed


async def test_moving_an_entity_to_the_other_list_is_a_new_finding(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an included entity that becomes an excluded one is reported anew.

    Ignoring "this bridge misses an entity" is no answer to "this bridge
    shows an entity you wanted hidden", even when it is the same name.
    """
    entry = _bridge(hass, include=["light.renamed_away"])
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    included = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    hass.config_entries.async_update_entry(
        entry,
        options={
            "filter": {
                "include_domains": [],
                "include_entities": [],
                "exclude_domains": [],
                "exclude_entities": ["light.renamed_away"],
            },
        },
    )
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    excluded = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    assert included
    assert excluded
    assert included.issue_id != excluded.issue_id


async def test_a_linked_sensor_that_is_gone_is_reported_with_its_accessory(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a linked sensor that does not exist is reported, with its accessory.

    The accessory loses what the sensor brought, like its battery, and the
    Home app says nothing about it.
    """
    hass.states.async_set("lock.front_door", "locked")
    hass.states.async_set("binary_sensor.front_door_charging", "off")
    entry = _bridge(
        hass,
        entity_config={
            "lock.front_door": {
                "linked_battery_sensor": "sensor.renamed_away",
                "linked_battery_charging_sensor": "binary_sensor.front_door_charging",
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_key == "homekit_unknown_entity_references"
    entities = issue.translation_placeholders["entities"]
    assert "`sensor.renamed_away` (linked to `lock.front_door`)" in entities
    assert "binary_sensor.front_door_charging" not in entities


async def test_linked_sensors_that_exist_are_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge whose linked sensors are all there is not reported."""
    hass.states.async_set("camera.porch", "idle")
    hass.states.async_set("binary_sensor.porch_motion", "off")
    hass.states.async_set("event.porch_doorbell", "unknown")
    entry = _bridge(
        hass,
        entity_config={
            "camera.porch": {
                "linked_motion_sensor": "binary_sensor.porch_motion",
                "linked_doorbell_sensor": "event.porch_doorbell",
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_settings_that_are_not_a_linked_sensor_are_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test other entity settings, and links that are not text, are ignored.

    An accessory type or a video codec is no entity ID, whatever it looks
    like, and a link that is no text is HomeKit's to turn away.
    """
    hass.states.async_set("switch.garden", "off")
    hass.states.async_set("camera.porch", "idle")
    entry = _bridge(
        hass,
        entity_config={
            "switch.garden": {"type": "sprinkler.zone", "name": "garden.tap"},
            "camera.porch": {
                "video_codec": "copy",
                "linked_motion_sensor": ["binary_sensor.renamed_away"],
                "linked_doorbell_sensor": None,
            },
        },
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_the_links_of_an_accessory_that_is_gone_are_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the sensors linked to an entity that is gone itself are ignored.

    There is no accessory to lose a battery, and pointing at its sensor
    would only send someone after the wrong half of the rename.
    """
    entry = _bridge(
        hass,
        entity_config={
            "lock.renamed_away": {"linked_battery_sensor": "sensor.renamed_away"}
        },
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_a_linked_sensor_in_a_yaml_bridge_says_to_edit_the_yaml(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a linked sensor of a bridge from YAML gets the YAML text."""
    hass.states.async_set("humidifier.bedroom", "on")
    entry = _bridge(
        hass,
        entity_config={
            "humidifier.bedroom": {"linked_humidity_sensor": "sensor.renamed_away"}
        },
        source=SOURCE_IMPORT,
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    assert issue.translation_key == "homekit_unknown_entity_references_yaml"
    assert (
        "`sensor.renamed_away` (linked to `humidifier.bedroom`)"
        in issue.translation_placeholders["entities"]
    )


async def test_a_linked_sensor_in_a_disabled_bridge_is_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge that is turned off is not reported on for its links."""
    hass.states.async_set("lock.front_door", "locked")
    entry = _bridge(
        hass,
        entity_config={
            "lock.front_door": {"linked_battery_sensor": "sensor.renamed_away"}
        },
        disabled_by=ConfigEntryDisabler.USER,
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_linking_an_included_entity_instead_is_a_new_finding(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a gone entity that moves from the filter to a link is reported anew.

    Ignoring "this bridge misses an entity" is no answer to "this lock
    misses its battery", even when it is the same name.
    """
    hass.states.async_set("lock.front_door", "locked")
    entry = _bridge(hass, include=["sensor.renamed_away"])
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    included = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    hass.config_entries.async_update_entry(
        entry,
        options={
            **entry.options,
            "filter": {**entry.options["filter"], "include_entities": []},
            "entity_config": {
                "lock.front_door": {"linked_battery_sensor": "sensor.renamed_away"}
            },
        },
    )
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    linked = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    assert included
    assert linked
    assert included.issue_id != linked.issue_id


async def test_the_links_of_an_entity_the_bridge_leaves_out_are_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a stale link on an entity HomeKit makes no accessory of is ignored.

    The filter can leave an entity out while its settings stay behind, and
    HomeKit skips a hidden entity unless the filter names it. Either way
    there is no accessory to lose anything.
    """
    hass.states.async_set("lock.front_door", "locked")
    hass.states.async_set("lock.back_door", "locked")
    hidden = entity_registry.async_get_or_create(
        "lock", "test", "garage", hidden_by=er.RegistryEntryHider.USER
    )
    hass.states.async_set(hidden.entity_id, "locked")
    gone_battery = {"linked_battery_sensor": "sensor.renamed_away"}
    entry = _bridge(
        hass,
        exclude=["lock.front_door"],
        entity_config={
            "lock.front_door": gone_battery,
            hidden.entity_id: gone_battery,
        },
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_the_same_gone_sensor_on_another_accessory_is_a_new_finding(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a missing link on one more accessory is reported anew.

    Ignoring "the front door misses its battery" is no answer to "the back
    door misses it too", even when it is the same sensor.
    """
    hass.states.async_set("lock.front_door", "locked")
    hass.states.async_set("lock.back_door", "locked")
    gone_battery = {"linked_battery_sensor": "sensor.renamed_away"}
    entry = _bridge(hass, entity_config={"lock.front_door": gone_battery})
    repair = SpookRepair(hass)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    front_only = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    hass.config_entries.async_update_entry(
        entry,
        options={
            **entry.options,
            "entity_config": {
                "lock.front_door": gone_battery,
                "lock.back_door": gone_battery,
            },
        },
    )
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    both = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )

    assert front_only
    assert both
    assert front_only.issue_id != both.issue_id


async def test_the_links_of_a_disabled_entity_are_left_alone(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    entity_registry: er.EntityRegistry,
) -> None:
    """Test a stale link on a disabled entity is ignored.

    A disabled entity has no state, and HomeKit makes its accessories from
    states, so there is nothing to lose.
    """
    disabled = entity_registry.async_get_or_create(
        "lock",
        "test",
        "shed",
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    entry = _bridge(
        hass,
        entity_config={
            disabled.entity_id: {"linked_battery_sensor": "sensor.renamed_away"}
        },
    )

    await SpookRepair(hass).async_inspect()

    assert not async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_a_bridge_leaving_out_accessory_mode_entities_skips_their_links(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a bridge that leaves out what wants accessory mode skips its links.

    Such a bridge makes no accessory of a camera or a lock, or of a TV, so a
    stale link on one costs nothing. A light is bridged all the same.
    """
    hass.states.async_set("lock.front_door", "locked")
    hass.states.async_set("media_player.living_room", "on", {"device_class": "tv"})
    hass.states.async_set("light.porch", "on")
    gone_battery = {"linked_battery_sensor": "sensor.renamed_away"}
    entry = _bridge(
        hass,
        entity_config={
            "lock.front_door": gone_battery,
            "media_player.living_room": gone_battery,
            "light.porch": {"linked_battery_sensor": "sensor.porch_gone"},
        },
        data={"exclude_accessory_mode": True},
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "sensor.porch_gone" in entities
    assert "sensor.renamed_away" not in entities


async def test_a_bridge_with_a_filter_it_cannot_read_does_not_stop_the_rest(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a filter HomeKit refuses skips that bridge's links, not the others.

    Home Assistant's own filter schema raises on it; the next bridge is still
    looked at.
    """
    hass.states.async_set("lock.front_door", "locked")
    gone_battery = {"linked_battery_sensor": "sensor.renamed_away"}
    broken = MockConfigEntry(
        domain="homekit",
        title="Broken Bridge",
        options={
            # Home Assistant's filter schema refuses an entity ID like this.
            "filter": {"include_entities": ["not an entity id!"]},
            "entity_config": {"lock.front_door": gone_battery},
        },
    )
    broken.add_to_hass(hass)
    entry = _bridge(hass, entity_config={"lock.front_door": gone_battery})

    await SpookRepair(hass).async_inspect()

    assert async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )


async def test_a_remote_is_left_out_for_accessory_mode_only_with_activities(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a remote counts as one for accessory mode only with activities.

    HomeKit pairs a remote with activities on its own, like a TV. A plain
    remote is bridged like anything else.
    """
    hass.states.async_set("remote.tv", "on", {"supported_features": 4})
    hass.states.async_set("remote.fan", "on", {"supported_features": 0})
    entry = _bridge(
        hass,
        entity_config={
            "remote.tv": {"linked_battery_sensor": "sensor.tv_remote_gone"},
            "remote.fan": {"linked_battery_sensor": "sensor.fan_remote_gone"},
        },
        data={"exclude_accessory_mode": True},
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(
        issue_registry, f"homekit_unknown_entity_references_{entry.entry_id}"
    )
    assert issue
    entities = issue.translation_placeholders["entities"]
    assert "sensor.fan_remote_gone" in entities
    assert "sensor.tv_remote_gone" not in entities
