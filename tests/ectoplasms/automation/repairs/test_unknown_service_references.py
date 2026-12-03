"""Tests for automation unknown service reference repairs."""

# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
import pytest

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.exceptions import ConfigEntryError, ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.automation.repairs.unknown_service_references import (
    SpookRepair,
)
from tests.flaky_integration import mock_flaky_integration
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "automation_unknown_service_references_automation.garage"

# Longer than Home Assistant waits before the first few attempts: 5 seconds,
# then 10, then 20, each with a little jitter on top.
PAST_THE_NEXT_ATTEMPT = timedelta(seconds=30)

# Longer than a repair waits before it looks, after being asked to.
PAST_THE_COOLDOWN = timedelta(seconds=5)

# Shaped after two blueprints in the wild: each calls the integration an
# input picks in a branch of its own, and nobody has all of them.
SEVERAL_INTEGRATIONS_BLUEPRINT = """
blueprint:
  name: Notify me
  domain: automation
  input:
    source:
      default: nordpool
variables:
  source: !input source
triggers:
  - trigger: event
    event_type: arrived
actions:
  - choose:
      - conditions: "{{ source == 'tibber' }}"
        sequence:
          - action: tibber.get_prices
      - conditions: "{{ source == 'telegram' }}"
        sequence:
          - action: telegram_bot.send_photo
  - action: light.turn_onn
"""


def test_automation_unknown_service_repair_inspects_when_components_load() -> None:
    """Test automation service references are rechecked when components load."""
    assert EVENT_COMPONENT_LOADED in SpookRepair.inspect_events


async def _unknown_in_automation(
    hass: HomeAssistant, actions: list[dict[str, Any]]
) -> set[str]:
    """Set up a real automation and ask the repair about it."""
    hass.services.async_register("light", "turn_on", lambda _call: None)
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "garage",
                "alias": "garage",
                "triggers": [{"trigger": "event", "event_type": "arrived"}],
                "actions": actions,
            }
        },
    )
    await hass.async_block_till_done()

    entity = hass.data["automation"].get_entity("automation.garage")
    repair = SpookRepair(hass)
    await repair._async_setup_inspection()  # noqa: SLF001
    return await repair._async_compute_unknown_references(entity)  # noqa: SLF001


async def test_actions_in_a_sequence_block_are_checked(hass: HomeAssistant) -> None:
    """The editor's "sequence" building block runs its steps like any other."""
    actions = [
        {
            "sequence": [
                {"action": "light.turn_on"},
                {"delay": 0},
                {"action": "cover.xopen_garage"},
                {"sequence": [{"action": "light.xdeeper"}]},
            ]
        }
    ]

    assert await _unknown_in_automation(hass, actions) == {
        "cover.xopen_garage",
        "light.xdeeper",
    }


async def test_a_parked_sequence_block_and_its_data_are_left_alone(
    hass: HomeAssistant,
) -> None:
    """A disabled block runs nothing, and a `sequence` in data is no step."""
    actions = [
        {"enabled": False, "sequence": [{"action": "cover.xparked_block"}]},
        {
            "sequence": [
                {"enabled": False, "action": "cover.xparked_step"},
                {
                    "action": "light.turn_on",
                    "data": {"sequence": [{"action": "cover.xjust_data"}]},
                },
            ]
        },
    ]

    assert await _unknown_in_automation(hass, actions) == set()


async def test_a_plain_service_template_is_read_like_action(
    hass: HomeAssistant,
) -> None:
    """The old key with a plain name calls that action, a template does not.

    The premise: validation keeps the plain name as text, the same as it
    keeps `action`, so Home Assistant calls it as written. A template
    becomes a Template, whatever it renders to when the step runs.
    """
    actions = [
        {"action": "cover.xopen_garage"},
        {"service_template": "light.xturn_on"},
        {"service_template": "{{ 'light' }}.xtemplated"},
        {"service_template": "light.turn_on"},
    ]

    validated = cv.SCRIPT_SCHEMA(actions)
    assert validated[1]["service_template"] == "light.xturn_on"
    assert not isinstance(validated[2]["service_template"], str)

    assert await _unknown_in_automation(hass, actions) == {
        "cover.xopen_garage",
        "light.xturn_on",
    }


async def test_a_blueprint_for_integrations_that_are_not_there(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Test a blueprint's actions of integrations that are not loaded are left out.

    Whoever uses the blueprint cannot edit the branches for integrations
    they do not have, and those never run. A missing action of a loaded
    integration is still reported. #2068, #2019.
    """
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "frenck" / "notify.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(SEVERAL_INTEGRATIONS_BLUEPRINT, encoding="utf-8")
    hass.config.components.add("light")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "garage",
                "alias": "garage",
                "use_blueprint": {"path": "frenck/notify.yaml"},
            }
        },
    )
    await hass.async_block_till_done()

    entity = hass.data["automation"].get_entity("automation.garage")
    assert entity.referenced_blueprint == "frenck/notify.yaml"
    repair = SpookRepair(hass)
    await repair._async_setup_inspection()  # noqa: SLF001

    assert await repair._async_compute_unknown_references(entity) == {  # noqa: SLF001
        "light.turn_onn"
    }


async def test_written_by_hand_the_same_actions_are_reported(
    hass: HomeAssistant,
) -> None:
    """Test an automation somebody wrote themselves is judged in full."""
    hass.config.components.add("light")
    actions = [
        {
            "choose": [
                {
                    "conditions": "{{ source == 'tibber' }}",
                    "sequence": [{"action": "tibber.get_prices"}],
                }
            ]
        },
        {"action": "telegram_bot.send_photo"},
        {"action": "light.turn_onn"},
    ]

    assert await _unknown_in_automation(hass, actions) == {
        "tibber.get_prices",
        "telegram_bot.send_photo",
        "light.turn_onn",
    }


class _SpookyTV:
    """An integration that sets up the way the test says, when it says."""

    def __init__(self) -> None:
        """Start out not ready."""
        self.fails_with: Exception | None = ConfigEntryNotReady("Not home yet")

    async def async_setup_entry(self, hass: HomeAssistant, _: ConfigEntry) -> None:
        """Fail the way the test says, or load and bring the action."""
        if self.fails_with is not None:
            raise self.fails_with

        hass.services.async_register("spooky_tv", "haunt", lambda _call: None)

    async def async_unload_entry(self, hass: HomeAssistant, _: ConfigEntry) -> None:
        """Take the action away again."""
        hass.services.async_remove("spooky_tv", "haunt")


@pytest.fixture(name="spooky_tv")
def fixture_spooky_tv(hass: HomeAssistant) -> Iterator[_SpookyTV]:
    """Provide an integration that sets up the way the test says."""
    behaviour = _SpookyTV()
    with mock_flaky_integration(hass, "spooky_tv", behaviour):
        yield behaviour


async def _retrying_and_watched(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> tuple[ConfigEntry, SpookRepair]:
    """Set up an automation calling an integration that is retrying.

    The entry is set up for real, so it goes through every state Home
    Assistant gives it, and tells about each of them the way it does.
    """
    entry = MockConfigEntry(domain="spooky_tv")
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "garage",
                "alias": "garage",
                "triggers": [{"trigger": "event", "event_type": "arrived"}],
                "actions": [{"action": "spooky_tv.haunt"}],
            }
        },
    )
    await hass.async_block_till_done()

    repair = SpookRepair(hass)
    await repair.async_activate()
    await _next_attempt(hass, freezer)

    return entry, repair


async def _next_attempt(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Let Home Assistant try again, and the look that brings settle.

    Past the retry Home Assistant scheduled, and past the cooldown of the
    look a change asks for.
    """
    freezer.tick(PAST_THE_NEXT_ATTEMPT)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    freezer.tick(PAST_THE_COOLDOWN)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_an_integration_that_is_retrying_gets_no_issue_until_it_gives_up(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    spooky_tv: _SpookyTV,
) -> None:
    """Retrying is left alone, giving up is reported the moment it happens.

    Giving up brings nothing else that has the repair look: no action goes,
    none comes, and this repair has no daily look. Only the config entry
    telling it stopped retrying does.
    """
    entry, repair = await _retrying_and_watched(hass, freezer)

    # Attempt after attempt, still nothing to report.
    await _next_attempt(hass, freezer)
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert async_issue_about(issue_registry, ISSUE) is None

    spooky_tv.fails_with = ConfigEntryError("The ghost moved out")
    await _next_attempt(hass, freezer)
    assert entry.state is ConfigEntryState.SETUP_ERROR

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue is not None
    assert "spooky_tv.haunt" in issue.translation_placeholders["services"]

    await repair.async_deactivate()


async def test_an_integration_that_loads_after_retrying_never_gets_an_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    spooky_tv: _SpookyTV,
) -> None:
    """Retrying, then loaded with its action: nothing was ever wrong with it."""
    entry, repair = await _retrying_and_watched(hass, freezer)
    assert async_issue_about(issue_registry, ISSUE) is None

    spooky_tv.fails_with = None
    await _next_attempt(hass, freezer)
    assert entry.state is ConfigEntryState.LOADED

    assert async_issue_about(issue_registry, ISSUE) is None
    await repair.async_deactivate()
