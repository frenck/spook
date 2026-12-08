"""Tests for the spook__list_updates tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from custom_components.spook.llm_tools.base import MAX_LIMIT
import probatio
import pytest
from tests.ectoplasms.update.conftest import UPDATE_TOOLS, make_unavailable, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.update.conftest import CallTool, MockUpdateEntity

_NAME = "spook__list_updates"


def test_no_update_integration_no_tools(hass: HomeAssistant) -> None:
    """Test no update tool is handed out without the update integration."""
    assert not offered(hass) & UPDATE_TOOLS


@pytest.mark.usefixtures("updates")
def test_update_integration_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every update tool is handed out once it is set up."""
    assert offered(hass) >= UPDATE_TOOLS


@pytest.mark.usefixtures("updates")
async def test_list_what_waits(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test only what has an update waiting is listed, by name, in full."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["total"] == 4  # noqa: PLR2004
    assert result.data["updates_waiting"] == 4  # noqa: PLR2004
    assert [row["entity_id"] for row in result.data["updates"]] == [
        "update.app",
        "update.auto",
        "update.firmware",
        "update.notify_only",
    ]
    assert result.data["updates"][2] == {
        "entity_id": "update.firmware",
        "name": "Firmware",
        "title": "Thing OS",
        "state": "on",
        "installed_version": "1.0.0",
        "latest_version": "1.1.0",
        "skipped": False,
        "in_progress": False,
        "update_percentage": None,
        "auto_update": False,
        "release_summary": "Faster, and fewer bugs.",
        "release_url": "https://example.com/firmware/1.1.0",
        "supports": {
            "install": True,
            "specific_version": True,
            "backup": True,
            "release_notes": True,
            "progress": False,
        },
    }
    assert result.data["updates"][3]["supports"] == dict.fromkeys(
        ("install", "specific_version", "backup", "release_notes", "progress"),
        False,
    )
    assert result.data["updates"][1]["auto_update"] is True


async def test_include_all(
    hass_admin_user: MockUser,
    updates: dict[str, MockUpdateEntity],
    call: CallTool,
) -> None:
    """Test up to date, skipped and unavailable show with include_all only."""
    make_unavailable(updates["app"])
    await call("spook__skip_update", hass_admin_user, entity_id="update.firmware")

    waiting = await call(_NAME, hass_admin_user)
    everything = await call(_NAME, hass_admin_user, include_all=True)

    assert [row["entity_id"] for row in waiting.data["updates"]] == [
        "update.auto",
        "update.notify_only",
    ]
    assert everything.data["total"] == 5  # noqa: PLR2004
    assert everything.data["updates_waiting"] == 2  # noqa: PLR2004
    states = {row["entity_id"]: row for row in everything.data["updates"]}
    assert states["update.app"]["state"] == "unavailable"
    assert states["update.current"]["state"] == "off"
    assert states["update.firmware"]["state"] == "off"
    assert states["update.firmware"]["skipped"] is True


@pytest.mark.usefixtures("updates")
async def test_limit_keeps_the_total(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a limit cuts the list, and the total still counts them all."""
    result = await call(_NAME, hass_admin_user, limit=1)

    assert result.data["total"] == 4  # noqa: PLR2004
    assert len(result.data["updates"]) == 1


@pytest.mark.usefixtures("updates")
async def test_limit_has_a_ceiling(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test a limit beyond the maximum is turned away by the schema."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, limit=MAX_LIMIT + 1)


@pytest.mark.usefixtures("updates")
async def test_reading_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator is refused even a read."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert "administrators" in result.data["error"]


@pytest.mark.usefixtures("updates")
async def test_reading_without_a_user(call: CallTool) -> None:
    """Test a read without a user is answered, as every read only tool is."""
    result = await call(_NAME, None)

    assert not result.error
    assert result.data["total"] == 4  # noqa: PLR2004
