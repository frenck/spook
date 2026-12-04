"""Tests for the homeassistant.ignore_all_discovered action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant import config_entries
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_IGNORE, SOURCE_ZEROCONF
from homeassistant.core import Context
from pytest_homeassistant.common import (
    MockModule,
    mock_config_flow,
    mock_integration,
    mock_platform,
)
import pytest

from custom_components.spook.ectoplasms.homeassistant.services import (
    ignore_all_discovered,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

    from tests.common import MockUser


pytestmark = pytest.mark.usefixtures("spook_translations")

_DOMAIN = "gadget"


class _GadgetFlow(config_entries.ConfigFlow):
    """A config flow that finds gadgets, and waits to be confirmed."""

    VERSION = 1

    async def async_step_zeroconf(self, discovery_info: dict[str, Any]) -> Any:
        """Note what the gadget told about itself, and wait on somebody."""
        if "serial" in discovery_info:
            await self.async_set_unique_id(discovery_info["serial"])
        if "placeholders" in discovery_info:
            self.context["title_placeholders"] = discovery_info["placeholders"]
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


@pytest.fixture(autouse=True)
def _ignore_all_discovered(hass: HomeAssistant) -> None:
    """Register the action."""
    hass.config.components.add(DOMAIN)
    ignore_all_discovered.SpookService(hass).async_register()


def _flow_title(monkeypatch: pytest.MonkeyPatch, flow_title: str) -> None:
    """Give the gadget integration a flow title."""

    async def _async_get_translations(*_: Any, **__: Any) -> dict[str, str]:
        return {f"component.{_DOMAIN}.config.flow_title": flow_title}

    monkeypatch.setattr(
        ignore_all_discovered, "async_get_translations", _async_get_translations
    )


async def _find(hass: HomeAssistant, discovery_info: dict[str, Any]) -> None:
    """Have Home Assistant find a gadget."""
    await hass.config_entries.flow.async_init(
        _DOMAIN, context={"source": SOURCE_ZEROCONF}, data=discovery_info
    )
    await hass.async_block_till_done()


async def _ignore_all(hass: HomeAssistant, user: MockUser) -> None:
    """Call the action, as an administrator."""
    await hass.services.async_call(
        DOMAIN,
        "ignore_all_discovered",
        {},
        blocking=True,
        context=Context(user_id=user.id),
    )
    await hass.async_block_till_done()


def _ignored(hass: HomeAssistant) -> dict[str | None, str]:
    """Return the titles of the ignored entries, by unique ID."""
    return {
        entry.unique_id: entry.title
        for entry in hass.config_entries.async_entries(_DOMAIN)
        if entry.source == SOURCE_IGNORE
    }


async def test_a_discovery_without_unique_id_is_skipped(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
) -> None:
    """Ignore what can be ignored, and leave a discovery without unique ID be."""
    await _find(hass, {"placeholders": {"name": "Anonymous gadget"}})
    await _find(hass, {"serial": "AB12", "placeholders": {"name": "Desk gadget"}})

    await _ignore_all(hass, hass_admin_user)

    assert _ignored(hass) == {"AB12": "Desk gadget 👻"}

    remaining = hass.config_entries.flow.async_progress_by_handler(_DOMAIN)
    assert [flow["context"].get("unique_id") for flow in remaining] == [None]


async def test_a_flow_title_formats_with_its_placeholders(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Title the ignored entry after the flow title of the integration."""
    _flow_title(monkeypatch, "{name} at {host}")
    await _find(
        hass,
        {
            "serial": "AB12",
            "placeholders": {"name": "Desk gadget", "host": "10.0.0.2"},
        },
    )

    await _ignore_all(hass, hass_admin_user)

    assert _ignored(hass) == {"AB12": "Desk gadget at 10.0.0.2 👻"}


async def test_a_flow_title_missing_a_placeholder_falls_back_to_the_name(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fall back to the name when the flow title asks for more than there is."""
    _flow_title(monkeypatch, "{name} at {host}")
    await _find(hass, {"serial": "AB12", "placeholders": {"name": "Desk gadget"}})

    await _ignore_all(hass, hass_admin_user)

    assert _ignored(hass) == {"AB12": "Desk gadget 👻"}


async def test_a_flow_title_without_placeholders_falls_back_to_spook(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Still ignore a discovery that has no title placeholders at all."""
    _flow_title(monkeypatch, "{name}")
    await _find(hass, {"serial": "AB12"})
    await _find(hass, {"serial": "CD34", "placeholders": {"name": "Desk gadget"}})

    await _ignore_all(hass, hass_admin_user)

    assert _ignored(hass) == {
        "AB12": "Ignored by Spook 👻",
        "CD34": "Desk gadget 👻",
    }
