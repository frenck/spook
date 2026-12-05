"""Tests for the spook__ignore_discovery and spook__unignore_discovery tools."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

from homeassistant import config_entries
from homeassistant.config_entries import (
    SOURCE_IGNORE,
    SOURCE_REAUTH,
    SOURCE_ZEROCONF,
    DiscoveryKey,
)

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.homeassistant.tools.conftest import CallTool

_IGNORE = "spook__ignore_discovery"
_UNIGNORE = "spook__unignore_discovery"
_DOMAIN = "gadget"
_KEY = DiscoveryKey(domain="zeroconf", key="desk", version=1)


class _GadgetFlow(config_entries.ConfigFlow):
    """A config flow that finds gadgets, and waits to be confirmed."""

    VERSION = 1

    async def async_step_zeroconf(self, discovery_info: dict[str, Any]) -> Any:
        """Note what the gadget told about itself, and wait on somebody."""
        if "serial" in discovery_info:
            await self.async_set_unique_id(discovery_info["serial"])
        self.context["title_placeholders"] = {"name": discovery_info["name"]}
        return self.async_show_form(step_id="confirm")

    async def async_step_reauth(self, entry_data: dict[str, Any]) -> Any:
        """Ask for the password again."""
        del entry_data
        return self.async_show_form(step_id="confirm")

    async def async_step_confirm(self, user_input: dict[str, Any] | None = None) -> Any:
        """Wait for somebody to set the gadget up."""
        del user_input
        return self.async_show_form(step_id="confirm")


@pytest.fixture(autouse=True)
def _gadget(hass: HomeAssistant) -> Iterator[None]:
    """Provide an integration that discovers gadgets."""
    mock_integration(hass, MockModule(_DOMAIN))
    mock_platform(hass, f"{_DOMAIN}.config_flow", None)
    with mock_config_flow(_DOMAIN, _GadgetFlow):
        yield


async def _find(hass: HomeAssistant, **discovery_info: Any) -> str:
    """Have Home Assistant find a gadget, and return the ID of its flow."""
    result = await hass.config_entries.flow.async_init(
        _DOMAIN,
        context={"source": SOURCE_ZEROCONF, "discovery_key": _KEY},
        data=discovery_info,
    )
    await hass.async_block_till_done()
    return result["flow_id"]


def _ignored(hass: HomeAssistant) -> list[config_entries.ConfigEntry]:
    """Return the ignored entries of the gadget integration."""
    return [
        entry
        for entry in hass.config_entries.async_entries(_DOMAIN)
        if entry.source == SOURCE_IGNORE
    ]


async def test_ignore_by_its_short_id(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a discovery is ignored by the short ID Home Assistant's tools give.

    Titled the way the UI titles it, with the discovery key kept, so it can
    be found again once it is no longer ignored.
    """
    flow_id = await _find(hass, serial="AB12", name="Desk gadget")

    result = await call(_IGNORE, hass_admin_user, flow_id=f"{_DOMAIN}:{flow_id[-4:]}")
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "ignored"
    assert result.data["title"] == "Desk gadget"
    [entry] = _ignored(hass)
    assert result.data["entry_id"] == entry.entry_id
    assert entry.unique_id == "AB12"
    assert entry.title == "Desk gadget"
    assert entry.discovery_keys == {"zeroconf": (_KEY,)}
    assert not hass.config_entries.flow.async_progress_by_handler(_DOMAIN)


async def test_set_up_while_the_title_is_looked_up(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a discovery set up during the title lookup is not ignored.

    Home Assistant would replace the set up entry by the ignored one, and
    its devices and entities would go along with it.
    """
    flow_id = await _find(hass, serial="AB12", name="Desk gadget")
    configured = MockConfigEntry(domain=_DOMAIN, unique_id="AB12", title="Desk")

    async def _set_up_meanwhile(*_: Any) -> str:
        """Finish the discovery while Spook looks up its title."""
        hass.config_entries.flow.async_abort(flow_id)
        configured.add_to_hass(hass)
        return "Desk gadget"

    with patch(
        "custom_components.spook.ectoplasms.homeassistant.tools."
        "ignore_discovery.async_flow_title",
        _set_up_meanwhile,
    ):
        result = await call(_IGNORE, hass_admin_user, flow_id=flow_id)
    await hass.async_block_till_done()

    assert result.error
    assert "just now" in result.data["error"]
    assert not _ignored(hass)
    assert hass.config_entries.async_get_entry(configured.entry_id) is configured


async def test_unignore_removes_the_ignored_entry(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test stopping to ignore removes the entry, and says it is looked for."""
    flow_id = await _find(hass, serial="AB12", name="Desk gadget")
    ignored = await call(_IGNORE, hass_admin_user, flow_id=flow_id)

    result = await call(_UNIGNORE, hass_admin_user, entry_id=ignored.data["entry_id"])
    await hass.async_block_till_done()

    assert not result.error, result.data
    assert result.data["action"] == "unignored"
    assert "looks for it again now" in result.data["next"]
    assert not _ignored(hass)


async def test_unignore_without_a_discovery_key(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entry ignored without its key waits for the next discovery."""
    entry = MockConfigEntry(domain=_DOMAIN, source=SOURCE_IGNORE, unique_id="AB12")
    entry.add_to_hass(hass)

    result = await call(
        _UNIGNORE, hass_admin_user, entry_id=f"{_DOMAIN}:{entry.entry_id[-4:]}"
    )

    assert not result.error, result.data
    assert "next time" in result.data["next"]
    assert hass.config_entries.async_get_entry(entry.entry_id) is None


async def test_a_discovery_without_unique_id_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a discovery that does not say which device it is stays.

    There is nothing to recognize it by later.
    """
    flow_id = await _find(hass, name="Anonymous gadget")

    result = await call(_IGNORE, hass_admin_user, flow_id=flow_id)

    assert result.error
    assert "does not say which device" in result.data["error"]
    assert not _ignored(hass)


async def test_a_reauthentication_is_not_a_discovery(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a flow that is not a discovery is not ignored."""
    entry = MockConfigEntry(domain=_DOMAIN, unique_id="AB12")
    entry.add_to_hass(hass)
    result = await hass.config_entries.flow.async_init(
        _DOMAIN,
        context={"source": SOURCE_REAUTH, "entry_id": entry.entry_id},
        data={},
    )

    result = await call(_IGNORE, hass_admin_user, flow_id=result["flow_id"])

    assert result.error
    assert "not a discovery" in result.data["error"]
    assert not _ignored(hass)


async def test_an_unknown_flow(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test a flow that is not there is said to be not there."""
    result = await call(_IGNORE, hass_admin_user, flow_id=f"{_DOMAIN}:nope")

    assert result.error
    assert "config__get_flows_in_progress" in result.data["error"]


async def test_unignore_of_an_entry_in_use_is_refused(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entry in use is not removed: that has a tool of its own."""
    entry = MockConfigEntry(domain=_DOMAIN, title="Desk gadget")
    entry.add_to_hass(hass)

    result = await call(_UNIGNORE, hass_admin_user, entry_id=entry.entry_id)

    assert result.error
    assert "spook__remove_config_entry" in result.data["error"]
    assert hass.config_entries.async_get_entry(entry.entry_id) is not None


async def test_unignore_of_an_unknown_entry(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an entry that is not there is said to be not there."""
    result = await call(_UNIGNORE, hass_admin_user, entry_id="nope")

    assert result.error
    assert "config__get_config_entries" in result.data["error"]


async def test_refused_without_an_administrator(
    hass: HomeAssistant, call: CallTool, paulus: User
) -> None:
    """Test a user who is not an administrator ignores and unignores nothing."""
    flow_id = await _find(hass, serial="AB12", name="Desk gadget")
    entry = MockConfigEntry(domain=_DOMAIN, source=SOURCE_IGNORE, unique_id="CD34")
    entry.add_to_hass(hass)

    ignored = await call(_IGNORE, paulus, flow_id=flow_id)
    unignored = await call(_UNIGNORE, paulus, entry_id=entry.entry_id)

    assert ignored.error
    assert unignored.error
    assert [entry.unique_id for entry in _ignored(hass)] == ["CD34"]
