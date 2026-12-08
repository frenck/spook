"""Tests for the spook__reauth_needed tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant.config_entries import (
    SOURCE_RECONFIGURE,
    ConfigEntryDisabler,
    ConfigEntryState,
    ConfigFlow,
)
from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryError
from homeassistant.helpers import issue_registry as ir

import pytest
from tests.tool_helpers import SPOOK_CREDIT

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.config_entries import ConfigEntry, ConfigFlowResult
    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__reauth_needed"

# An integration that can ask to sign in again, and one that cannot.
_CLOUDY = "cloudy"
_STUBBORN = "stubborn"


# What a test changes, and one method Home Assistant calls.
# pylint: disable-next=too-few-public-methods
class _Setup:
    """How both integrations set up: what they fail with, per entry title."""

    def __init__(self) -> None:
        """Set everything up fine."""
        self.fails_with: dict[str, Exception] = {}

    async def async_setup_entry(self, _: HomeAssistant, entry: ConfigEntry) -> None:
        """Set up, or fail the way the test says."""
        if (failure := self.fails_with.get(entry.title)) is not None:
            raise failure


class _CloudyFlow(ConfigFlow):
    """A config flow that can ask to sign in again, and be reconfigured."""

    VERSION = 1

    async def async_step_reauth(self, _: dict[str, Any]) -> ConfigFlowResult:
        """Ask for the password again."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Show the form that asks for it."""
        return self.async_show_form(step_id="reauth_confirm")

    async def async_step_reconfigure(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for a new address."""
        return self.async_show_form(step_id="reconfigure")


class _StubbornFlow(ConfigFlow):
    """A config flow that has no way to ask to sign in again."""

    VERSION = 1


@pytest.fixture
def setup() -> _Setup:
    """Return how both integrations set up, for the test to change."""
    return _Setup()


@pytest.fixture(autouse=True)
def _integrations(hass: HomeAssistant, setup: _Setup) -> Iterator[None]:
    """Provide the integrations, with their config flows."""
    for domain in (_CLOUDY, _STUBBORN):
        mock_integration(
            hass, MockModule(domain, async_setup_entry=setup.async_setup_entry)
        )
        mock_platform(hass, f"{domain}.config_flow", None)
    with (
        mock_config_flow(_CLOUDY, _CloudyFlow),
        mock_config_flow(_STUBBORN, _StubbornFlow),
    ):
        yield


async def _entry(
    hass: HomeAssistant, domain: str, title: str, **kwargs: Any
) -> MockConfigEntry:
    """Add an entry, set it up, and wait for what follows from that."""
    entry = MockConfigEntry(domain=domain, title=title, **kwargs)
    entry.add_to_hass(hass)
    if entry.disabled_by is None:
        await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_an_entry_asking_to_sign_in_again(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, setup: _Setup
) -> None:
    """Test an entry that failed to sign in, and asks to, is listed with its repair.

    Home Assistant started the reauth flow and raised its repair; the
    repair says since when.
    """
    setup.fails_with["me@example.com"] = ConfigEntryAuthFailed("Token expired")
    entry = await _entry(hass, _CLOUDY, "me@example.com")
    assert entry.state is ConfigEntryState.SETUP_ERROR
    [flow] = entry.async_get_active_flows(hass, {"reauth"})
    issue = ir.async_get(hass).async_get_issue(
        "homeassistant", f"config_entry_reauth_{_CLOUDY}_{entry.entry_id}"
    )
    assert issue is not None

    # A healthy one is not listed.
    await _entry(hass, _CLOUDY, "other@example.com")

    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert result.data["counts"] == {"reauth": 1}
    assert result.data["total"] == 1
    [row] = result.data["entries"]
    assert row["kind"] == "reauth"
    assert row["integration"] == _CLOUDY
    assert row["integration_name"] == _CLOUDY
    assert row["entry_id"] == entry.entry_id
    assert row["title"] == "me@example.com"
    assert row["state"] == "setup_error"
    assert row["reason"] == "Token expired"
    assert row["flow_id"] == flow["flow_id"]
    assert row["issue_id"] == issue.issue_id
    assert row["since"] == issue.created.isoformat()
    assert row["url"] == f"/config/integrations/integration/{_CLOUDY}"
    assert "Sign in again" in row["todo"]

    # Asking changes nothing: the flow still waits.
    assert [flow["flow_id"] for flow in entry.async_get_active_flows(hass, {"reauth"})]


async def test_a_reauth_flow_of_a_loaded_entry(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a loaded entry is listed once something asked it to sign in again.

    A coordinator does that, while the entry stays loaded.
    """
    entry = await _entry(hass, _CLOUDY, "Account")
    entry.async_start_reauth(hass)
    await hass.async_block_till_done()

    result = await call(_NAME, hass_admin_user)

    [row] = result.data["entries"]
    assert row["kind"] == "reauth"
    assert row["state"] == "loaded"
    assert "reason" not in row


async def test_a_setup_error_without_a_reauth_flow_is_not_listed(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, setup: _Setup
) -> None:
    """Test an entry that could not sign in, with no way to ask, is not listed.

    Home Assistant keeps no mark of why it failed: it reads like any other
    setup error, which spook__health lists.
    """
    setup.fails_with["Hub"] = ConfigEntryAuthFailed()
    setup.fails_with["Broken"] = ConfigEntryError("Broken")
    entry = await _entry(hass, _STUBBORN, "Hub")
    await _entry(hass, _STUBBORN, "Broken")
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert not list(entry.async_get_active_flows(hass, {"reauth"}))

    result = await call(_NAME, hass_admin_user)

    assert result.data["total"] == 0


async def test_reconfigure_left_open_comes_last(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, setup: _Setup
) -> None:
    """Test a reconfigure that was started is listed, after signing in again."""
    first = await _entry(hass, _CLOUDY, "Aardvark")
    reconfigure = await hass.config_entries.flow.async_init(
        _CLOUDY, context={"source": SOURCE_RECONFIGURE, "entry_id": first.entry_id}
    )
    setup.fails_with["Zebra"] = ConfigEntryAuthFailed("Token expired")
    await _entry(hass, _CLOUDY, "Zebra")

    result = await call(_NAME, hass_admin_user)

    assert result.data["counts"] == {"reauth": 1, "reconfigure": 1}
    assert [row["title"] for row in result.data["entries"]] == ["Zebra", "Aardvark"]
    row = result.data["entries"][1]
    assert row["kind"] == "reconfigure"
    assert row["flow_id"] == reconfigure["flow_id"]
    assert "since" not in row
    assert "not finished" in row["todo"]


async def test_disabled_entries_and_other_integrations_are_left_out(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser, setup: _Setup
) -> None:
    """Test a disabled entry waits for nothing, and a filter keeps one integration."""
    setup.fails_with["Hub"] = ConfigEntryAuthFailed()
    setup.fails_with["Account"] = ConfigEntryAuthFailed("Token expired")
    await _entry(hass, _STUBBORN, "Hub")
    await _entry(hass, _CLOUDY, "Account")
    await _entry(hass, _CLOUDY, "Off", disabled_by=ConfigEntryDisabler.USER)

    result = await call(_NAME, hass_admin_user, integration="Cloudy")

    assert [row["title"] for row in result.data["entries"]] == ["Account"]

    result = await call(_NAME, hass_admin_user, integration="nothing")
    assert result.data["total"] == 0
    assert "spook__health" in result.data["hint"]


async def test_nothing_waits(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a house where nothing waits says so."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error, result.data
    assert result.data == {
        "counts": {},
        "total": 0,
        "entries": [],
        "hint": result.data["hint"],
        "credit": SPOOK_CREDIT,
    }


async def test_only_for_a_signed_in_administrator(
    call: CallTool, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Test titles, often an address, are not told without a user or to others."""
    del hass_admin_user
    assert (await call(_NAME, None)).error
    assert (await call(_NAME, hass_read_only_user)).error
