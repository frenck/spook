"""Tests for Spook's take on restarting Home Assistant."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from homeassistant.const import RESTART_EXIT_CODE
from homeassistant.core import HassJob, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from custom_components.spook.ectoplasms.homeassistant.services import restart


def _call(
    hass: HomeAssistant, *, safe_mode: bool = False, force: bool = False
) -> ServiceCall:
    """Return a restart call, by default one that does not force it."""
    return ServiceCall(
        hass, "homeassistant", "restart", {"safe_mode": safe_mode, "force": force}
    )


def _service_that_records(
    hass: HomeAssistant, seen: list[ServiceCall]
) -> restart.SpookService:
    """Return the action, with a Home Assistant restart that only records."""

    async def _restarts(call: ServiceCall) -> None:
        seen.append(call)

    service = restart.SpookService(hass)
    service.overriden_service = SimpleNamespace(job=HassJob(_restarts))
    return service


async def test_a_refused_restart_is_not_reported_as_done(
    hass: HomeAssistant,
) -> None:
    """Test Home Assistant refusing to restart reaches whoever asked.

    It checks the configuration first and refuses when that is broken. The
    refusal went nowhere, so an automation asking for a restart carried on as
    if Home Assistant was on its way back up.
    """

    async def _refuses(_call: ServiceCall) -> None:
        msg = "The system cannot restart because the configuration is not valid"
        raise HomeAssistantError(msg)

    service = restart.SpookService(hass)
    service.overriden_service = SimpleNamespace(job=HassJob(_refuses))

    with pytest.raises(HomeAssistantError, match="configuration is not valid"):
        await service.async_handle_service(_call(hass))


async def test_a_restart_that_goes_ahead_is_handed_the_call(
    hass: HomeAssistant,
) -> None:
    """Test the call still reaches Home Assistant's own restart."""
    seen: list[ServiceCall] = []

    async def _restarts(call: ServiceCall) -> None:
        seen.append(call)

    service = restart.SpookService(hass)
    service.overriden_service = SimpleNamespace(job=HassJob(_restarts))
    call = _call(hass)

    await service.async_handle_service(call)

    assert seen == [call]


async def test_a_restart_in_safe_mode_is_handed_to_home_assistant(
    hass: HomeAssistant,
) -> None:
    """Test safe mode alone still goes to Home Assistant's own restart."""
    seen: list[ServiceCall] = []
    service = _service_that_records(hass, seen)
    call = _call(hass, safe_mode=True)

    await service.async_handle_service(call)

    assert seen == [call]


async def test_a_forced_restart_stops_home_assistant(
    hass: HomeAssistant,
) -> None:
    """Test force alone stops Home Assistant for a restart, skipping its checks."""
    seen: list[ServiceCall] = []
    service = _service_that_records(hass, seen)

    # Only for the call: the test itself still stops Home Assistant at the end.
    with patch.object(hass, "async_stop", AsyncMock()) as stop:
        await service.async_handle_service(_call(hass, force=True))
        await hass.data.pop("homeassistant_stop")

    stop.assert_awaited_once_with(RESTART_EXIT_CODE)
    assert not seen


async def test_a_forced_restart_in_safe_mode_is_refused(
    hass: HomeAssistant,
) -> None:
    """Test force and safe mode together are refused, before anything happens.

    A forced restart stops Home Assistant right away, so it never started in
    safe mode: the restart went ahead without what was asked for.
    """
    seen: list[ServiceCall] = []
    service = _service_that_records(hass, seen)

    with (
        patch.object(hass, "async_stop", AsyncMock()) as stop,
        pytest.raises(ServiceValidationError) as refused,
    ):
        await service.async_handle_service(_call(hass, safe_mode=True, force=True))

    assert refused.value.translation_key == "restart_force_safe_mode"
    assert "homeassistant_stop" not in hass.data
    stop.assert_not_called()
    assert not seen
