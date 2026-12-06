"""Tests for the spook__set_update_channel tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from aiohasupervisor import SupervisorError
import probatio

import pytest
from tests.ectoplasms.hassio.conftest import SYSTEM_TOOLS, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__set_update_channel"


def _channel(supervisor: Supervisor) -> str:
    """Return the channel the Supervisor is on."""
    return str(supervisor.system["supervisor"]["channel"])


async def test_beta_takes_a_confirm(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test beta is only joined with the token of the answer shown first."""
    preview = await call(_NAME, hass_admin_user, channel="beta")

    assert not preview.error
    assert preview.data["action"] == "nothing_changed"
    assert preview.data["channel_before"] == "stable"
    assert preview.data["channel"] == "beta"
    assert "backup" in preview.data["what_it_means"]
    assert _channel(supervisor) == "stable"
    assert not supervisor.written

    result = await call(
        _NAME, hass_admin_user, channel="beta", confirm=preview.data["confirm"]
    )

    assert not result.error
    assert result.data["action"] == "switched"
    assert _channel(supervisor) == "beta"
    assert supervisor.written == [
        ("set_supervisor_options", "supervisor", {"channel": "beta"})
    ]
    # Reloaded, so the updates of the new channel show.
    assert supervisor.reloads == 1


async def test_a_wrong_token_changes_nothing(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the token of another channel does not switch to this one."""
    beta = await call(_NAME, hass_admin_user, channel="beta")

    result = await call(
        _NAME, hass_admin_user, channel="dev", confirm=beta.data["confirm"]
    )

    assert result.error
    assert "Nothing was changed" in result.data["error"]
    assert _channel(supervisor) == "stable"


async def test_a_token_from_before_a_switch_is_refused(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a channel switched on the Updates page in between voids the token."""
    supervisor.system["supervisor"]["channel"] = "beta"
    preview = await call(_NAME, hass_admin_user, channel="dev")
    supervisor.system["supervisor"]["channel"] = "stable"

    result = await call(
        _NAME, hass_admin_user, channel="dev", confirm=preview.data["confirm"]
    )

    assert result.error
    assert _channel(supervisor) == "stable"


async def test_back_to_stable_right_away(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test leaving the beta needs no confirm."""
    supervisor.system["supervisor"]["channel"] = "beta"

    result = await call(_NAME, hass_admin_user, channel="stable")

    assert not result.error
    assert result.data["action"] == "switched"
    assert _channel(supervisor) == "stable"


async def test_the_channel_it_is_on_changes_nothing(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test asking for the channel it is on already says so, and writes nothing."""
    result = await call(_NAME, hass_admin_user, channel="stable")

    assert result.data["action"] == "nothing_to_change"
    assert not supervisor.written
    assert supervisor.reloads == 0


async def test_switched_when_the_reload_fails(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a reload that fails still says the channel is switched."""
    supervisor.system["supervisor"]["channel"] = "beta"
    supervisor.failing_writes["reload"] = SupervisorError("Supervisor is busy")

    result = await call(_NAME, hass_admin_user, channel="stable")

    assert not result.error
    assert result.data["action"] == "switched"
    assert "Supervisor is busy" in result.data["note"]
    assert _channel(supervisor) == "stable"


@pytest.mark.usefixtures("supervisor")
async def test_refuses_an_unknown_channel(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test only stable, beta and dev are channels."""
    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, channel="nightly")


async def test_needs_a_user(call: CallTool, supervisor: Supervisor) -> None:
    """Test it switches nothing without a signed-in administrator."""
    result = await call(_NAME, None, channel="stable")

    assert result.error
    assert not supervisor.written


def test_only_offered_with_the_supervisor(hass: HomeAssistant) -> None:
    """Test the system tools wait for the Supervisor."""
    assert not offered(hass) & SYSTEM_TOOLS

    hass.config.components.add("hassio")

    assert offered(hass) >= SYSTEM_TOOLS
