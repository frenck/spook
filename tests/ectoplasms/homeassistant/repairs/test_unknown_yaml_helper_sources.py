"""Tests for the unknown YAML helper sources repair."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry
import pytest

from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.homeassistant.repairs.unknown_yaml_helper_sources import (
    SpookRepair,
)
from custom_components.spook.references.entity_filtering import (
    async_setup_all_entity_ids_cache_invalidation,
)
from custom_components.spook.ui_helpers.sources import (
    async_yaml_helpers,
    yaml_helper_sources,
)
from custom_components.spook.repairs import LookOutcome
from tests.repair_helpers import async_issue_about, async_wait_out_the_repair

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts.

    History stats, filter and statistics read the recorder. The recorder
    fixtures insist on going first, and the shared fixture that enables
    custom integrations starts Home Assistant.
    """
    _ = recorder_db_url, enable_custom_integrations


def _issue_id(entity_id: str) -> str:
    """Return the Spook issue ID for a helper entity."""
    return f"unknown_yaml_helper_sources_{entity_id}"


# Every helper the repair reads, set up the way somebody writes it in YAML:
# the integration to set up, its configuration, the entity it makes and the
# sources that entity should say it runs on.
_HELPERS = [
    pytest.param(
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": "bayesian",
                "name": "Ghostly",
                "prior": 0.5,
                "observations": [
                    {
                        "platform": "state",
                        "entity_id": "sensor.ghost",
                        "to_state": "on",
                        "prob_given_true": 0.9,
                        "prob_given_false": 0.1,
                    },
                    # A template observation runs on no entity of its own.
                    {
                        "platform": "template",
                        "value_template": "{{ true }}",
                        "prob_given_true": 0.9,
                        "prob_given_false": 0.1,
                    },
                ],
            }
        },
        "binary_sensor.ghostly",
        {"sensor.ghost"},
        id="bayesian",
    ),
    pytest.param(
        "compensation",
        {
            "compensation": {
                "ghostly": {
                    "source": "sensor.ghost",
                    "data_points": [[1.0, 2.0], [2.0, 3.0]],
                }
            }
        },
        "sensor.compensation_sensor_ghost",
        {"sensor.ghost"},
        id="compensation",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "derivative",
                "name": "Ghostly",
                "source": "sensor.ghost",
            }
        },
        "sensor.ghostly",
        {"sensor.ghost"},
        id="derivative",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "filter",
                "name": "Ghostly",
                "entity_id": "sensor.ghost",
                "filters": [{"filter": "outlier"}],
            }
        },
        "sensor.ghostly",
        {"sensor.ghost"},
        id="filter",
    ),
    pytest.param(
        "generic_hygrostat",
        {
            "generic_hygrostat": {
                "name": "Ghostly",
                "humidifier": "switch.ghost",
                "target_sensor": "sensor.ghost",
            }
        },
        "humidifier.ghostly",
        {"switch.ghost", "sensor.ghost"},
        id="generic_hygrostat",
    ),
    pytest.param(
        "climate",
        {
            "climate": {
                "platform": "generic_thermostat",
                "name": "Ghostly",
                "heater": "switch.ghost",
                "target_sensor": "sensor.ghost",
            }
        },
        "climate.ghostly",
        {"switch.ghost", "sensor.ghost"},
        id="generic_thermostat",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "history_stats",
                "name": "Ghostly",
                "entity_id": "binary_sensor.ghost",
                "state": "on",
                "start": "{{ today_at() }}",
                "duration": {"hours": 1},
            }
        },
        "sensor.ghostly",
        {"binary_sensor.ghost"},
        id="history_stats",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "integration",
                "name": "Ghostly",
                "source": "sensor.ghost",
            }
        },
        "sensor.ghostly",
        {"sensor.ghost"},
        id="integration",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "min_max",
                "name": "Ghostly",
                "entity_ids": ["sensor.ghost", "sensor.spirit"],
            }
        },
        "sensor.ghostly",
        {"sensor.ghost", "sensor.spirit"},
        id="min_max",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "mold_indicator",
                "name": "Ghostly",
                "indoor_temp_sensor": "sensor.indoor_ghost",
                "outdoor_temp_sensor": "sensor.outdoor_ghost",
                "indoor_humidity_sensor": "sensor.humid_ghost",
                "calibration_factor": 2.0,
            }
        },
        "sensor.ghostly",
        {"sensor.indoor_ghost", "sensor.outdoor_ghost", "sensor.humid_ghost"},
        id="mold_indicator",
    ),
    pytest.param(
        "sensor",
        {
            "sensor": {
                "platform": "statistics",
                "name": "Ghostly",
                "entity_id": "sensor.ghost",
                "state_characteristic": "mean",
                "sampling_size": 20,
            }
        },
        "sensor.ghostly",
        {"sensor.ghost"},
        id="statistics",
    ),
    pytest.param(
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": "threshold",
                "name": "Ghostly",
                "entity_id": "sensor.ghost",
                "upper": 10,
            }
        },
        "binary_sensor.ghostly",
        {"sensor.ghost"},
        id="threshold",
    ),
    pytest.param(
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": "trend",
                "sensors": {"ghostly": {"entity_id": "sensor.ghost"}},
            }
        },
        "binary_sensor.ghostly",
        {"sensor.ghost"},
        id="trend",
    ),
    pytest.param(
        "utility_meter",
        {"utility_meter": {"ghostly": {"source": "sensor.ghost"}}},
        "sensor.ghostly",
        {"sensor.ghost"},
        id="utility_meter",
    ),
]


async def _async_set_up(
    hass: HomeAssistant, integration: str, config: dict[str, Any]
) -> None:
    """Set up a helper from its YAML configuration."""
    assert await async_setup_component(hass, integration, config)
    await hass.async_block_till_done()


def _sources_of(hass: HomeAssistant, entity_id: str) -> set[str]:
    """Return the sources the repair reads from one running helper."""
    found = [
        yaml_helper_sources(platform, entity)
        for platform, entity in async_yaml_helpers(hass)
        if entity.entity_id == entity_id
    ]
    assert found, f"{entity_id} is not a helper the repair reads"
    return found[0]


async def _async_trend(hass: HomeAssistant, source: str = "sensor.ghost") -> None:
    """Set up a trend helper from YAML following this source."""
    await _async_set_up(
        hass,
        "binary_sensor",
        {
            "binary_sensor": {
                "platform": "trend",
                "sensors": {"ghostly": {"entity_id": source}},
            }
        },
    )


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(("integration", "config", "entity_id", "sources"), _HELPERS)
async def test_the_running_helper_says_what_it_runs_on(
    hass: HomeAssistant,
    integration: str,
    config: dict[str, Any],
    entity_id: str,
    sources: set[str],
) -> None:
    """Test each helper set up in YAML gives up exactly its configured sources.

    Read from attributes Home Assistant keeps to itself, so this is where a
    rename in Home Assistant shows up, rather than as a repair gone quiet.
    """
    await _async_set_up(hass, integration, config)

    assert _sources_of(hass, entity_id) == sources


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(("integration", "config", "entity_id", "sources"), _HELPERS)
async def test_a_missing_source_is_reported(
    hass: HomeAssistant,
    integration: str,
    config: dict[str, Any],
    entity_id: str,
    sources: set[str],
) -> None:
    """Test each helper set up in YAML on a missing source gets an issue."""
    await _async_set_up(hass, integration, config)

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(ir.async_get(hass), _issue_id(entity_id))
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["sources"] == "\n".join(
        f"- `{source}`" for source in sorted(sources)
    )


async def test_the_issue_names_the_helper_and_what_it_misses(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue says which helper, of what kind, and only what is gone."""
    hass.states.async_set("switch.heater", "off")
    await _async_set_up(
        hass,
        "climate",
        {
            "climate": {
                "platform": "generic_thermostat",
                "name": "Ghostly",
                "heater": "switch.heater",
                "target_sensor": "sensor.ghost",
            }
        },
    )

    await SpookRepair(hass).async_inspect()

    issue = async_issue_about(issue_registry, _issue_id("climate.ghostly"))
    assert issue
    assert not issue.is_fixable
    assert issue.issue_domain == "generic_thermostat"
    assert issue.translation_key == "unknown_yaml_helper_sources"
    assert issue.translation_placeholders == {
        "helper": "Ghostly",
        "entity_id": "climate.ghostly",
        "domain": "generic_thermostat",
        "sources": "- `sensor.ghost`",
    }


async def test_an_existing_source_is_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper set up in YAML on a source that exists has no issue."""
    hass.states.async_set("sensor.real", "1")
    await _async_trend(hass, "sensor.real")
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert async_issue_about(issue_registry, _issue_id("binary_sensor.ghostly")) is None
    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.FINE


async def test_a_source_arriving_late_takes_the_issue_along(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a state-only source showing up clears the issue by itself.

    A YAML sensor without a unique ID arrives as a state and nothing else,
    often well after the helper reading it was set up. Nothing else brings
    a look then.
    """
    async_setup_all_entity_ids_cache_invalidation(hass)
    await _async_trend(hass)
    repair = SpookRepair(hass)
    await repair.async_activate()
    await async_wait_out_the_repair(hass, freezer)
    await hass.async_block_till_done()
    reported = async_issue_about(issue_registry, _issue_id("binary_sensor.ghostly"))

    hass.states.async_set("sensor.ghost", "1")
    await async_wait_out_the_repair(hass, freezer)
    await hass.async_block_till_done()
    still_reported = async_issue_about(
        issue_registry, _issue_id("binary_sensor.ghostly")
    )
    await repair.async_deactivate()

    assert reported
    assert still_reported is None


async def test_a_reload_with_the_source_fixed_takes_the_issue_along(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test fixing the YAML and reloading clears the issue.

    A helper with a unique ID is in the entity registry, so a reload never
    takes its state away: it waits the reload out as a restored state, and
    neither side of that is an entity coming or going.
    """
    hass.states.async_set("sensor.real", "1")
    trend = {
        "platform": "trend",
        "sensors": {"ghostly": {"entity_id": "sensor.ghost", "unique_id": "ghostly"}},
    }
    await _async_set_up(hass, "binary_sensor", {"binary_sensor": trend})
    repair = SpookRepair(hass)
    await repair.async_activate()
    await async_wait_out_the_repair(hass, freezer)
    await hass.async_block_till_done()
    reported = async_issue_about(issue_registry, _issue_id("binary_sensor.ghostly"))

    trend["sensors"]["ghostly"]["entity_id"] = "sensor.real"
    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value={"binary_sensor": trend},
    ):
        await hass.services.async_call("trend", "reload", blocking=True)
    await hass.async_block_till_done()
    await async_wait_out_the_repair(hass, freezer)
    await hass.async_block_till_done()
    still_reported = async_issue_about(
        issue_registry, _issue_id("binary_sensor.ghostly")
    )
    await repair.async_deactivate()

    assert reported
    assert still_reported is None


async def test_a_helper_made_in_the_ui_is_not_reported_here(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a helper with a config entry is left to the repair reading those.

    It runs on the same entity platform as one from YAML, so it would be
    reported twice otherwise.
    """
    entry = MockConfigEntry(
        domain="derivative",
        title="Ghostly",
        options={
            "name": "Ghostly",
            "source": "sensor.ghost",
            "round": 2.0,
            "time_window": {"hours": 0, "minutes": 0, "seconds": 0},
            "unit_time": "h",
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.ghostly")
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert async_issue_about(issue_registry, _issue_id("sensor.ghostly")) is None
    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_an_attribute_home_assistant_renamed_reads_as_nothing(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a helper whose source attribute is gone is quietly not reported.

    No error, and no report about a source it has no way to know.
    """
    await _async_trend(hass)
    (entity,) = [
        entity
        for _, entity in async_yaml_helpers(hass)
        if entity.entity_id == "binary_sensor.ghostly"
    ]
    monkeypatch.delattr(entity, "_entity_id")

    await SpookRepair(hass).async_inspect()

    assert _sources_of(hass, "binary_sensor.ghostly") == set()
    assert async_issue_about(issue_registry, _issue_id("binary_sensor.ghostly")) is None


async def test_no_helper_from_yaml_is_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without helpers set up in YAML has nothing to judge."""
    repair = SpookRepair(hass)

    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert repair.last_look
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT
