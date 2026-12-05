"""Tests for how Spook's Thread tools read Thread's diagnostics."""

from __future__ import annotations

from homeassistant.components.thread.discovery import ThreadRouterDiscoveryData

from custom_components.spook.ectoplasms.thread.networks import routes_of

from .conftest import HOME_EXTENDED_PAN_ID, OTBR_EXTENDED_ADDRESS, OTBR_SERVER


def _router(server: str | None) -> ThreadRouterDiscoveryData:
    """Return a border router as Thread reads it from mDNS."""
    return ThreadRouterDiscoveryData(
        instance_name="HomeAssistant OpenThreadBorderRouter #0BBF",
        addresses=["fe80::1"],
        border_agent_id=None,
        brand="homeassistant",
        extended_address=OTBR_EXTENDED_ADDRESS,
        extended_pan_id=HOME_EXTENDED_PAN_ID,
        model_name="OpenThreadBorderRouter",
        network_name="Home",
        server=server,
        thread_version="1.3.0",
        unconfigured=None,
        vendor_name="HomeAssistant",
    )


def test_a_router_without_a_server_name_was_not_read() -> None:
    """Thread's diagnostics skip it: not read, which is not the same as none."""
    routing = {
        HOME_EXTENDED_PAN_ID: {
            "name": "Home",
            "routers": {},
            "prefixes": set(),
            "unexpected_routers": set(),
        }
    }

    assert routes_of(routing, _router(None)) == (None, None)
    # One the diagnostics did not get to, the same.
    assert routes_of(routing, _router(OTBR_SERVER)) == (None, None)


def test_a_router_without_routes() -> None:
    """Read, and nothing there: empty, not None."""
    routing = {
        HOME_EXTENDED_PAN_ID: {
            "name": "Home",
            "routers": {OTBR_SERVER: {"routes": {}, "neighbours": {}}},
            "prefixes": set(),
            "unexpected_routers": set(),
        }
    }

    assert routes_of(routing, _router(OTBR_SERVER)) == ([], [])
