"""Tests for how Spook's happiness reads the configuration lens.

Each pins what Home Assistant does, not what the reader does with it: an
issue that is ignored, inactive after a restart or hidden with its config
entry is not open, and a home without automations has none to judge.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.happiness.catalogue import CHECKS
from custom_components.spook.happiness.readings import CheckState, Reading
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.happiness.sources.not_loading import (
    async_read_not_loading,
)
from custom_components.spook.happiness.sources.spook_rules import (
    SPOOK_RULES,
    async_read_spook_rules,
    async_rules_still_to_look,
)
from custom_components.spook.repairs import CouldNotLook
from custom_components.spook.base.settings import async_get_settings

from .happiness_helpers import (
    raise_issue,
    restart_the_issue_registry,
    set_up_rules,
    stand_in_rule,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant

    from custom_components.spook.repairs import SpookRepairManager

# A rule about the home itself, so it always has something to look at.
RULE = "unknown_icons"
RULE_DOMAIN = "homeassistant"

# A rule about automations, for whether the home has any.
AUTOMATION_RULE = "automation_unknown_entity_references"

# A rule about people.
PERSON_RULE = "person_unknown_device_trackers"

# A rule about groups, of any kind.
GROUP_RULE = "group_unknown_members"


def _read(hass: HomeAssistant, manager: SpookRepairManager) -> dict[str, Reading]:
    """Return what the stand-in rules found."""
    return async_read_spook_rules(hass, manager, async_read_issues(hass))


async def _automations(hass: HomeAssistant, *configs: dict[str, Any]) -> None:
    """Set up automations, the way Home Assistant loads them from YAML."""
    assert await async_setup_component(
        hass, "automation", {"automation": list(configs)}
    )
    await hass.async_block_till_done()


_AUTOMATION = {
    "id": "fine",
    "alias": "Fine",
    "triggers": {"trigger": "event", "event_type": "test"},
    "actions": [],
}

_BROKEN_AUTOMATION = {
    "id": "broken",
    "alias": "Broken",
    "triggers": {"trigger": "no_such_trigger"},
    "actions": [],
}


def test_every_spook_rule_of_the_catalogue_is_read() -> None:
    """Test the reader covers the rules of the catalogue, no more, no less."""
    assert set(SPOOK_RULES) == {check.key for check in CHECKS if check.spook_rule}


async def test_a_rule_that_looked_and_found_nothing_passes(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a clean look of a rule with something to look at is a pass."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))

    assert _read(hass, manager)[RULE] == Reading(CheckState.PASSED)

    await manager.async_on_unload()


async def test_an_open_finding_fails_the_rule(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a finding the rule raised fails it."""
    manager = await set_up_rules(
        hass, freezer, stand_in_rule(RULE, RULE_DOMAIN, finds=("light.gone",))
    )

    assert _read(hass, manager)[RULE] == Reading(CheckState.FAILED)

    await manager.async_on_unload()


async def test_an_ignored_finding_is_not_open(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test ignoring stamps the issue, and a rule with only that is ignored.

    Home Assistant keeps an ignored issue active: it only writes down the
    version it was ignored in.
    """
    manager = await set_up_rules(
        hass, freezer, stand_in_rule(RULE, RULE_DOMAIN, finds=("light.gone",))
    )
    (issue_id,) = [
        issue_id for domain, issue_id in issue_registry.issues if domain == DOMAIN
    ]
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    issue = issue_registry.async_get_issue(DOMAIN, issue_id)
    assert issue is not None
    assert issue.active
    assert _read(hass, manager)[RULE] == Reading(CheckState.IGNORED, findings_ignored=1)

    await manager.async_on_unload()


async def test_an_open_finding_next_to_an_ignored_one_fails(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test one open finding fails the rule, and the ignored one is counted."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(RULE, RULE_DOMAIN, finds=("light.gone", "light.away")),
    )
    issue_id = next(
        issue_id for domain, issue_id in issue_registry.issues if domain == DOMAIN
    )
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    assert _read(hass, manager)[RULE] == Reading(CheckState.FAILED, findings_ignored=1)

    await manager.async_on_unload()


async def test_a_finding_from_before_a_restart_is_not_open(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    """Test an issue that is not persistent comes back from a start inactive.

    Home Assistant keeps it as an empty record that only holds its ignore,
    until its integration raises it again. Spook's issues are not persistent.
    """
    raise_issue(hass, DOMAIN, f"{RULE}_from_before")
    await restart_the_issue_registry(hass, hass_storage)

    issue = ir.async_get(hass).async_get_issue(DOMAIN, f"{RULE}_from_before")
    assert issue is not None
    assert not issue.active

    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))

    assert _read(hass, manager)[RULE] == Reading(CheckState.PASSED)

    await manager.async_on_unload()


async def test_a_finding_of_a_disabled_entry_is_not_open(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test Home Assistant hides the issues of a disabled config entry."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    raise_issue(hass, DOMAIN, f"{RULE}_of_an_entry", config_entry_id=entry.entry_id)
    await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )

    issue_registry = ir.async_get(hass)
    issue = issue_registry.async_get_issue(DOMAIN, f"{RULE}_of_an_entry")
    assert issue is not None
    assert issue_registry.async_is_hidden(issue)

    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))

    assert _read(hass, manager)[RULE] == Reading(CheckState.PASSED)

    await manager.async_on_unload()


async def test_spooks_other_issues_are_no_rules_finding(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the restart Spook asks for and a user's own issue fail no rule."""
    raise_issue(hass, DOMAIN, "restart_required", severity=ir.IssueSeverity.WARNING)
    raise_issue(hass, DOMAIN, "user_unknown_icons_test")

    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))

    readings = _read(hass, manager)
    assert all(reading.state is not CheckState.FAILED for reading in readings.values())

    await manager.async_on_unload()


async def test_a_rule_switched_off_is_off(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule somebody switched off is off, not passed."""
    async_get_settings(hass).async_set_rules_enabled({RULE: False})

    manager = await set_up_rules(hass, freezer, stand_in_rule(RULE, RULE_DOMAIN))

    assert manager.repairs == frozenset()
    assert _read(hass, manager)[RULE] == Reading(CheckState.OFF)

    await manager.async_on_unload()


async def test_a_rule_that_did_not_load_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule whose module did not load could not look.

    A module that fails to import never names its rule, so the manager does
    not know it, and the rule is not there to pass.
    """
    manager = await set_up_rules(hass, freezer)

    assert RULE not in manager.rules
    assert _read(hass, manager)[RULE] == Reading(CheckState.COULD_NOT_LOOK)

    await manager.async_on_unload()


async def test_a_rule_that_did_not_set_up_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule that failed to set up is known, and does not run."""
    manager = await set_up_rules(
        hass, freezer, stand_in_rule(RULE, RULE_DOMAIN, fails_to_set_up=True)
    )

    assert RULE in manager.rules
    assert manager.repairs == frozenset()
    assert _read(hass, manager)[RULE] == Reading(CheckState.COULD_NOT_LOOK)

    await manager.async_on_unload()


async def test_a_rule_that_has_not_looked_yet_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule that runs and has not looked yet could not look."""
    manager = await set_up_rules(
        hass, freezer, stand_in_rule(RULE, RULE_DOMAIN), look=False
    )

    assert async_rules_still_to_look(manager) == {RULE}
    assert _read(hass, manager)[RULE] == Reading(CheckState.COULD_NOT_LOOK)

    await manager.async_on_unload()


async def test_a_rule_whose_look_failed_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule whose last look failed or could not be done never passes."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(RULE, RULE_DOMAIN, fails_with=RuntimeError),
        stand_in_rule("unknown_area_sensors", RULE_DOMAIN, fails_with=CouldNotLook),
    )

    assert async_rules_still_to_look(manager) == set()
    readings = _read(hass, manager)
    assert readings[RULE] == Reading(CheckState.COULD_NOT_LOOK)
    assert readings["unknown_area_sensors"] == Reading(CheckState.COULD_NOT_LOOK)

    await manager.async_on_unload()


async def test_an_open_finding_fails_also_when_the_look_did_not_land(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test not being able to look never makes the home better.

    A rule that could not look keeps what it reported before.
    """
    raise_issue(hass, DOMAIN, f"{RULE}_kept")

    manager = await set_up_rules(
        hass, freezer, stand_in_rule(RULE, RULE_DOMAIN, fails_with=CouldNotLook)
    )

    assert ir.async_get(hass).async_get_issue(DOMAIN, f"{RULE}_kept") is not None
    assert _read(hass, manager)[RULE] == Reading(CheckState.FAILED)

    await manager.async_on_unload()


async def test_a_rule_that_found_nothing_to_look_at_has_nothing_to_look_at(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule that said it had nothing to inspect does not pass.

    Its domain is there, so only the rule itself can tell.
    """
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(RULE, RULE_DOMAIN, finds_nothing_to_look_at=True),
    )

    assert async_rules_still_to_look(manager) == set()
    assert _read(hass, manager)[RULE] == Reading(CheckState.NOTHING_TO_LOOK_AT)

    await manager.async_on_unload()


async def test_an_open_finding_fails_also_with_nothing_to_look_at(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a finding that is open fails a rule that found nothing to look at."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(
            RULE, RULE_DOMAIN, finds=("light.gone",), finds_nothing_to_look_at=True
        ),
    )

    assert _read(hass, manager)[RULE] == Reading(CheckState.FAILED)

    await manager.async_on_unload()


async def test_an_ignored_finding_comes_before_nothing_to_look_at(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a rule with only an ignored finding is ignored, nothing to look at or not."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(
            RULE, RULE_DOMAIN, finds=("light.gone",), finds_nothing_to_look_at=True
        ),
    )
    (issue_id,) = [
        issue_id for domain, issue_id in issue_registry.issues if domain == DOMAIN
    ]
    ir.async_ignore_issue(hass, DOMAIN, issue_id, ignore=True)

    assert _read(hass, manager)[RULE] == Reading(CheckState.IGNORED, findings_ignored=1)

    await manager.async_on_unload()


async def test_a_look_that_failed_after_nothing_to_look_at_could_not_look(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a look that said it had nothing, and then failed, is no look."""
    manager = await set_up_rules(
        hass,
        freezer,
        stand_in_rule(
            RULE, RULE_DOMAIN, finds_nothing_to_look_at=True, fails_with=RuntimeError
        ),
    )

    assert _read(hass, manager)[RULE] == Reading(CheckState.COULD_NOT_LOOK)

    await manager.async_on_unload()


async def test_automation_rules_in_a_home_without_automations(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule about automations has nothing to look at without any.

    Not when the integration is missing, and not when it is loaded with no
    automation in it, which is every home with the default configuration.
    """
    manager = await set_up_rules(
        hass, freezer, stand_in_rule(AUTOMATION_RULE, "automation")
    )
    assert _read(hass, manager)[AUTOMATION_RULE] == Reading(
        CheckState.NOTHING_TO_LOOK_AT
    )

    await _automations(hass)
    assert "automation" in hass.config.components
    assert _read(hass, manager)[AUTOMATION_RULE] == Reading(
        CheckState.NOTHING_TO_LOOK_AT
    )

    await manager.async_on_unload()


async def test_automation_rules_in_a_home_with_automations(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule about automations passes once there is one to look at."""
    await _automations(hass, _AUTOMATION)

    manager = await set_up_rules(
        hass, freezer, stand_in_rule(AUTOMATION_RULE, "automation")
    )

    assert _read(hass, manager)[AUTOMATION_RULE] == Reading(CheckState.PASSED)

    await manager.async_on_unload()


async def test_person_rules_in_a_home_without_people(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the person integration loaded with nobody in it is nothing to look at.

    The default configuration loads it, people or not.
    """
    assert await async_setup_component(hass, "person", {})
    await hass.async_block_till_done()
    assert "person" in hass.config.components

    manager = await set_up_rules(hass, freezer, stand_in_rule(PERSON_RULE, "person"))
    assert _read(hass, manager)[PERSON_RULE] == Reading(CheckState.NOTHING_TO_LOOK_AT)

    await manager.async_on_unload()


async def test_group_rules_see_a_light_group(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a light group counts as a group, while it is no `group.` entity."""
    manager = await set_up_rules(hass, freezer, stand_in_rule(GROUP_RULE, "group"))
    assert _read(hass, manager)[GROUP_RULE] == Reading(CheckState.NOTHING_TO_LOOK_AT)

    assert await async_setup_component(
        hass,
        "light",
        {
            "light": {
                "platform": "group",
                "name": "Living",
                "entities": ["light.one", "light.two"],
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.async_entity_ids("group") == []
    assert hass.states.get("light.living") is not None

    assert _read(hass, manager)[GROUP_RULE] == Reading(CheckState.PASSED)

    await manager.async_on_unload()


async def test_a_noticed_rule_is_not_waited_for(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a rule that moves no number is not what a start waits for."""
    manager = await set_up_rules(
        hass, freezer, stand_in_rule("empty_areas", RULE_DOMAIN), look=False
    )

    assert async_rules_still_to_look(manager) == set()

    await manager.async_on_unload()


async def test_automations_not_loading(hass: HomeAssistant) -> None:
    """Test an automation that does not validate fails, the others do not.

    Home Assistant sets one up anyway, as an entity that says it is broken,
    and raises an error about it in the automation domain.
    """
    await _automations(hass, _AUTOMATION, _BROKEN_AUTOMATION)

    issues = [
        issue
        for issue in ir.async_get(hass).issues.values()
        if issue.domain == "automation"
    ]
    assert [issue.translation_key for issue in issues] == ["validation_failed_triggers"]
    assert issues[0].severity is ir.IssueSeverity.ERROR

    readings = async_read_not_loading(hass, async_read_issues(hass))
    assert readings["automations_not_loading"] == Reading(CheckState.FAILED)
    assert readings["scripts_not_loading"] == Reading(CheckState.NOTHING_TO_LOOK_AT)


async def test_automations_all_loading(hass: HomeAssistant) -> None:
    """Test automations that all validate pass."""
    await _automations(hass, _AUTOMATION)

    readings = async_read_not_loading(hass, async_read_issues(hass))
    assert readings["automations_not_loading"] == Reading(CheckState.PASSED)


async def test_an_action_that_was_not_there_is_not_not_loading(
    hass: HomeAssistant,
) -> None:
    """Test the other error the automation domain raises is not this check's.

    An automation that called an action that was not there loaded fine.
    """
    await _automations(hass, _AUTOMATION)
    raise_issue(
        hass,
        "automation",
        "automation.fine_service_not_found_light.on",
        translation_key="service_not_found",
        is_persistent=True,
    )

    readings = async_read_not_loading(hass, async_read_issues(hass))
    assert readings["automations_not_loading"] == Reading(CheckState.PASSED)


async def test_automations_not_loading_from_before_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test a validation issue from before a restart is not open.

    It is not persistent: Home Assistant raises it again once the automation
    is set up, and until then it is an empty record.
    """
    await _automations(hass, _AUTOMATION, _BROKEN_AUTOMATION)
    await restart_the_issue_registry(hass, hass_storage)

    readings = async_read_not_loading(hass, async_read_issues(hass))
    assert readings["automations_not_loading"] == Reading(CheckState.PASSED)
