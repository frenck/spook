"""Tests for the repairs.create service."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.components.repairs import DOMAIN
from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.repairs.services import create

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.mark.parametrize(
    ("options", "expected"),
    [({}, True), ({"is_fixable": False}, False), ({"is_fixable": True}, True)],
)
async def test_is_fixable(
    hass: HomeAssistant, options: dict[str, bool], *, expected: bool
) -> None:
    """Issues use the confirmation flow by default and can opt out."""
    assert await async_setup_component(hass, DOMAIN, {})
    create.SpookService(hass).async_register()

    await hass.services.async_call(
        DOMAIN,
        "create",
        {
            "issue_id": "offline",
            "title": "Offline",
            "description": "Device offline",
            **options,
        },
        blocking=True,
    )

    issue = ir.async_get(hass).async_get_issue("spook", "user_offline")
    assert issue is not None
    assert issue.is_fixable is expected
