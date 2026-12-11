"""Tests for the homeassistant.create_floor action."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from homeassistant.core import Context
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.homeassistant.services import create_floor

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import floor_registry as fr

    from tests.common import MockUser


pytestmark = pytest.mark.usefixtures("spook_translations")


@pytest.mark.parametrize(
    ("aliases", "expected"),
    [
        ("Downstairs", {"Downstairs"}),
        (["Downstairs", "Begane grond"], {"Downstairs", "Begane grond"}),
        (
            [" Downstairs ", "", "   ", "Downstairs", "Begane grond"],
            {"Downstairs", "Begane grond"},
        ),
    ],
    ids=["single string", "list", "trimmed, blanks and repeats dropped"],
)
async def test_aliases_take_a_single_string_or_a_list(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    floor_registry: fr.FloorRegistry,
    aliases: str | list[str],
    expected: set[str],
) -> None:
    """Test one alias can be given as a plain string, like on the other actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    create_floor.SpookService(hass).async_register()

    await hass.services.async_call(
        "homeassistant",
        "create_floor",
        {"name": "Ground floor", "aliases": aliases},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )

    created = floor_registry.async_get_floor_by_name("Ground floor")
    assert created is not None
    assert set(created.aliases) == expected
