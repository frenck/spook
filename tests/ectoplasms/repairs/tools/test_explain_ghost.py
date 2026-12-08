"""Tests for what spook__explain_ghost makes of what a repair found.

The issues are filed the way each repair files them, with what it wrote
down as its findings. Most are bare entity IDs. A few repairs say more in
a finding, and the tool takes that apart rather than reading it as
something that is no entity ID at all.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.repairs.tools import explain_ghost
from custom_components.spook.issues.exclusions import IssueOwner, async_get_issue_owners
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from custom_components.spook.issues.exclusions import ExcludedKind

pytestmark = pytest.mark.usefixtures("spook_translations")


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Set up Spook's tools, with a kitchen temperature sensor there is."""
    hass.states.async_set("sensor.kitchen_temperature", "21")

    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


def _file(
    hass: HomeAssistant,
    issue_id: str,
    owner: IssueOwner,
    translation_key: str,
) -> None:
    """File an issue with what it is about, the way a repair does."""
    async_get_issue_owners(hass)[issue_id] = owner
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=translation_key,
        translation_placeholders={},
    )


async def _explain(
    hass: HomeAssistant, user: MockUser, issue_id: str
) -> list[dict[str, Any]]:
    """Return the findings spook__explain_ghost gives for an issue."""
    name = "spook__explain_ghost"
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    result: ToolResult = await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args={"issue_id": issue_id}),
        LLMContext(
            platform="test",
            context=Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )
    assert not result.error, result.data
    return result.data["findings"]


def _owner(kind: ExcludedKind, thing_id: str, *findings: str) -> IssueOwner:
    """Return what an issue is about, with what it found."""
    return IssueOwner(kind, thing_id, findings)


@pytest.mark.parametrize(
    ("repair", "kind"),
    [
        ("unknown_engines", "assist_pipeline"),
        ("unknown_integration_option_references", "config_entry"),
    ],
)
async def test_every_repair_of_missing_entities_explains_them(
    hass: HomeAssistant, hass_admin_user: MockUser, repair: str, kind: ExcludedKind
) -> None:
    """Test the repairs that describe missing entities get them explained.

    Each of these words its findings with what became of an entity ID, so
    the tool gives the same as data: a status and the candidates.
    """
    _file(
        hass,
        f"{repair}_thing_abc",
        _owner(kind, "thing", "sensor.kitchen_temperatur"),
        repair,
    )

    (finding,) = await _explain(hass, hass_admin_user, f"{repair}_thing_abc")

    assert finding["reference"] == "sensor.kitchen_temperatur"
    assert finding["status"] == "unknown"
    assert [candidate["entity_id"] for candidate in finding["candidates"]] == [
        "sensor.kitchen_temperature"
    ]


async def test_an_area_sensor_keeps_its_setting(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the area setting a finding is in comes along, apart from the ID."""
    _file(
        hass,
        "unknown_area_sensors_kitchen_abc",
        _owner("area", "kitchen", "temperature_entity_id:sensor.kitchen_temperatur"),
        "unknown_area_sensors_temperature",
    )

    (finding,) = await _explain(
        hass, hass_admin_user, "unknown_area_sensors_kitchen_abc"
    )

    assert finding["reference"] == "sensor.kitchen_temperatur"
    assert finding["field"] == "temperature_entity_id"
    assert finding["status"] == "unknown"
    assert finding["candidates"][0]["entity_id"] == "sensor.kitchen_temperature"


async def test_homekit_keeps_whether_it_includes_excludes_or_links(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each HomeKit finding says which list it is on, apart from the ID."""
    _file(
        hass,
        "homekit_unknown_entity_references_bridge_abc",
        _owner(
            "config_entry",
            "bridge",
            "light.porch",
            "excluded:sensor.kitchen_temperatur",
            "linked:lock.front_door:sensor.front_door_battery",
        ),
        "homekit_unknown_entity_references",
    )

    findings = await _explain(
        hass, hass_admin_user, "homekit_unknown_entity_references_bridge_abc"
    )

    assert [
        (finding["reference"], finding["status"], finding.get("role"))
        for finding in findings
    ] == [
        ("sensor.kitchen_temperatur", "unknown", "excluded"),
        ("light.porch", "unknown", "included"),
        ("sensor.front_door_battery", "unknown", "linked"),
    ]
    assert findings[2]["accessory"] == "lock.front_door"


async def test_a_template_says_which_only_a_disabled_step_uses(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a reference only a disabled step uses is still an entity ID."""
    _file(
        hass,
        "template_unknown_entity_references_sensor.heat_abc",
        _owner("entity", "sensor.heat", "sensor.kitchen_temperatur (disabled)"),
        "template_unknown_entity_references_yaml",
    )

    (finding,) = await _explain(
        hass, hass_admin_user, "template_unknown_entity_references_sensor.heat_abc"
    )

    assert finding["reference"] == "sensor.kitchen_temperatur"
    assert finding["disabled"] is True
    assert finding["status"] == "unknown"


@pytest.mark.parametrize(
    ("domain", "repair"),
    [
        ("template", "template_unknown_entity_references"),
        ("min_max", "min_max_unknown_sources"),
    ],
)
async def test_a_ui_helper_is_not_told_it_meant_itself(
    hass: HomeAssistant, hass_admin_user: MockUser, domain: str, repair: str
) -> None:
    """Test the entities of a helper's entry are never a candidate.

    A helper made in the UI is filed under its config entry, not its entity,
    and `sensor.daily_power_peak` looks a lot like the helper itself. #1967.
    """
    entry = MockConfigEntry(domain=domain, title="Daily power")
    entry.add_to_hass(hass)
    er.async_get(hass).async_get_or_create(
        "sensor",
        domain,
        "daily_power",
        config_entry=entry,
        suggested_object_id="daily_power",
    )
    hass.states.async_set("sensor.daily_power", "3")
    issue_id = f"{repair}_{entry.entry_id}"
    _file(
        hass,
        issue_id,
        _owner("config_entry", entry.entry_id, "sensor.daily_power_peak"),
        repair,
    )

    (finding,) = await _explain(hass, hass_admin_user, issue_id)

    assert finding["reference"] == "sensor.daily_power_peak"
    assert finding["candidates"] == []


def test_a_candidate_in_other_case_gets_no_swap() -> None:
    """Test a candidate that differs in case only is not offered as a swap.

    spook__replace_reference reads an entity ID in lower case, finds the two
    the same, and refuses: the call offered would only be an error.
    """
    finding = {
        "reference": "light.KITCHEN",
        "status": "unknown",
        "candidates": [
            {
                "entity_id": "light.kitchen",
                "reason": "same_id_other_case",
                "similarity": 1.0,
            }
        ],
    }

    # pylint: disable-next=protected-access
    assert explain_ghost._with_a_fix(finding) == finding  # noqa: SLF001


def test_a_reference_with_capitals_gets_no_swap() -> None:
    """Test a typo with capitals in it gets its candidate, but no swap.

    spook__replace_reference reads the old entity ID in lower case, and
    swaps only a place that wrote it that way: light.kitchenX it never finds.
    """
    finding = {
        "reference": "light.kitchenX",
        "status": "unknown",
        "candidates": [
            {"entity_id": "light.kitchen", "reason": "similar_name", "similarity": 0.9}
        ],
    }

    # pylint: disable-next=protected-access
    assert explain_ghost._with_a_fix(finding) == finding  # noqa: SLF001


def test_a_lower_case_typo_gets_a_swap() -> None:
    """Test a typo in lower case gets the swap to its one candidate."""
    finding = {
        "reference": "light.kitchenx",
        "status": "unknown",
        "candidates": [
            {"entity_id": "light.kitchen", "reason": "similar_name", "similarity": 0.9}
        ],
    }

    # pylint: disable-next=protected-access
    fixed = explain_ghost._with_a_fix(finding)  # noqa: SLF001

    assert fixed["replace_with"]["arguments"] == {
        "old": "light.kitchenx",
        "new": "light.kitchen",
    }
