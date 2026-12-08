"""Tests for the spook__entity_usage_ranking tool.

The home of `tests.xray.xray_usage_home`: the kitchen lamp is named by an
automation, a blueprint automation, a script, a scene, a template helper
and a dashboard. The motion sensor by an automation and a group.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.usage import DATA_XRAY_USAGE
from tests.xray.xray_usage_home import async_set_up_home

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__entity_usage_ranking"


@pytest.fixture(autouse=True)
async def stop_xray(hass: HomeAssistant) -> Any:
    """Stop X-ray after each test, the way Spook unloading does."""
    yield
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()


@pytest.fixture
async def home(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> dict[str, str]:
    """Set up the home, with every kind of place that uses it."""
    return await async_set_up_home(hass, hass_storage, tmp_path)


def _row(data: dict[str, Any], entity_id: str) -> dict[str, Any]:
    """Return the row of one entity."""
    return next(row for row in data["ranking"] if row["entity_id"] == entity_id)


async def test_the_most_used_entity_comes_first(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test the kitchen lamp tops the list, counted per kind of place."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    first = result.data["ranking"][0]
    assert first["entity_id"] == home["kitchen_lamp"]
    assert first["by_kind"] == {
        "automation": 2,
        "script": 1,
        "scene": 1,
        "template": 1,
        "dashboard": 1,
    }
    assert first["total"] == sum(first["by_kind"].values())

    motion = _row(result.data, home["motion"])
    assert motion["by_kind"] == {"automation": 1, "group": 1}

    # Used nowhere: counted, not listed.
    entity_ids = {row["entity_id"] for row in result.data["ranking"]}
    assert home["lamp_signal"] not in entity_ids
    assert result.data["unused"] > 0
    assert "Never advise deleting" in result.data["unused_note"]
    assert result.data["not_read"]


async def test_only_the_kinds_asked_for_count(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test counting only in scenes and scripts leaves the rest out."""
    result = await call(_NAME, hass_admin_user, count_in=["scene", "script"])

    assert result.data["counted_in"] == ["script", "scene"]
    assert [row["entity_id"] for row in result.data["ranking"]] == [
        home["kitchen_lamp"]
    ]
    assert result.data["ranking"][0]["by_kind"] == {"script": 1, "scene": 1}


async def test_unused_entities_for_a_clean_up(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    home: dict[str, str],
) -> None:
    """Test the unused ones of a domain, least used first, disabled told."""
    er.async_get(hass).async_update_entity(
        home["lamp_signal"], disabled_by=er.RegistryEntryDisabler.USER
    )

    result = await call(
        _NAME,
        hass_admin_user,
        domain="sensor",
        include_unused=True,
        sort="least_used",
    )

    assert not result.error, result.data
    assert all(row["entity_id"].startswith("sensor.") for row in result.data["ranking"])
    signal = _row(result.data, home["lamp_signal"])
    assert signal["total"] == 0
    assert signal["by_kind"] == {}
    assert signal["disabled"] is True
    assert result.data["ranking"][0]["total"] == 0
    assert result.data["unused"] == result.data["total"] - result.data["used"]


async def test_a_long_list_is_cut_and_says_so(
    call: CallTool, hass_admin_user: MockUser, home: dict[str, str]
) -> None:
    """Test the limit cuts the list, and the rest is counted."""
    result = await call(_NAME, hass_admin_user, include_unused=True, limit=1)

    assert len(result.data["ranking"]) == 1
    assert result.data["ranking"][0]["entity_id"] == home["kitchen_lamp"]
    assert f"{result.data['total'] - 1} more" in result.data["next"]
