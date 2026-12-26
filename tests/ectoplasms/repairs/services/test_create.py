"""Tests for the repairs.create service."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.components.repairs import DOMAIN
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.repairs.services import create

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.mark.parametrize(
    ("options", "expected", "text"),
    [
        ({}, True, "user_issue.fix_flow.step.confirm.description"),
        ({"fixable": True}, True, "user_issue.fix_flow.step.confirm.description"),
        ({"fixable": False}, False, "user_issue_not_fixable.description"),
    ],
)
async def test_fixable(
    hass: HomeAssistant, options: dict[str, bool], text: str, *, expected: bool
) -> None:
    """Issues use the confirmation flow by default and can opt out.

    Home Assistant's dialog reads the text from the confirmation, or from the
    issue itself when there is none. Not there, and it shows the translation key
    in place of what the person wrote.
    """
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
    assert issue.translation_key == text.partition(".")[0]
    assert issue.translation_placeholders == {
        "title": "Offline",
        "description": "Device offline",
    }

    translations = await async_get_translations(hass, "en", "issues", {"spook"})
    assert translations[f"component.spook.issues.{text}"] == "{description}"
