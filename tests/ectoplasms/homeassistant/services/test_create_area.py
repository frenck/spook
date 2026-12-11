"""Tests for the homeassistant.create_area action."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from homeassistant.core import Context
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.homeassistant.services import create_area

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar

    from tests.common import MockUser


pytestmark = pytest.mark.usefixtures("spook_translations")


@pytest.mark.parametrize(
    ("aliases", "expected"),
    [
        ("Cooking", {"Cooking"}),
        (["Cooking", "Keuken"], {"Cooking", "Keuken"}),
        ([" Cooking ", "", "   ", "Cooking", "Keuken"], {"Cooking", "Keuken"}),
    ],
    ids=["single string", "list", "trimmed, blanks and repeats dropped"],
)
async def test_aliases_take_a_single_string_or_a_list(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    area_registry: ar.AreaRegistry,
    aliases: str | list[str],
    expected: set[str],
) -> None:
    """Test one alias can be given as a plain string, like on the other actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    create_area.SpookService(hass).async_register()

    await hass.services.async_call(
        "homeassistant",
        "create_area",
        {"name": "Kitchen", "aliases": aliases},
        blocking=True,
        context=Context(user_id=hass_admin_user.id),
    )

    created = area_registry.async_get_area_by_name("Kitchen")
    assert created is not None
    assert set(created.aliases) == expected
