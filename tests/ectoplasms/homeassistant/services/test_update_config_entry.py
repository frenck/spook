"""Tests for the homeassistant.update_config_entry action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.homeassistant.services import (
    update_config_entry,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("spook_translations")


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and this one next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert update_config_entry.SpookService(hass).async_register()


@pytest.fixture(name="entry")
def fixture_entry(hass: HomeAssistant) -> MockConfigEntry:
    """Return an integration entry with every setting this action leaves alone."""
    entry = MockConfigEntry(
        domain="hue",
        title="Bridge",
        data={"host": "192.0.2.10"},
        options={"allow_hue_groups": True},
        pref_disable_new_entities=False,
        pref_disable_polling=True,
    )
    entry.add_to_hass(hass)
    return entry


async def async_update(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> None:
    """Call the action, as this user when given."""
    await hass.services.async_call(
        "homeassistant",
        "update_config_entry",
        data,
        blocking=True,
        context=Context(user_id=user.id) if user else None,
    )


def settings(entry: MockConfigEntry) -> dict[str, Any]:
    """Return what the action can change, and what it should never touch."""
    return {
        "title": entry.title,
        "pref_disable_new_entities": entry.pref_disable_new_entities,
        "pref_disable_polling": entry.pref_disable_polling,
        "data": dict(entry.data),
        "options": dict(entry.options),
    }


async def test_renames_the_entry_and_nothing_else(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Only the title changes when only the title is given."""
    before = settings(entry)

    await async_update(hass, config_entry_id=entry.entry_id, title="Living room")

    assert settings(entry) == {**before, "title": "Living room"}


async def test_the_new_name_loses_surrounding_spaces(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """A space typed before or after the name is not part of it."""
    await async_update(hass, config_entry_id=entry.entry_id, title="  Living room ")

    assert entry.title == "Living room"


@pytest.mark.parametrize("disable", [True, False])
async def test_changes_new_entities_and_nothing_else(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    disable: bool,  # noqa: FBT001
) -> None:
    """Only the switch for new entities changes, either way."""
    hass.config_entries.async_update_entry(entry, pref_disable_new_entities=not disable)
    before = settings(entry)

    await async_update(
        hass, config_entry_id=entry.entry_id, disable_new_entities=disable
    )

    assert settings(entry) == {**before, "pref_disable_new_entities": disable}


async def test_changes_both_at_once(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Both given, both change. Polling stays where it was."""
    before = settings(entry)

    await async_update(
        hass,
        config_entry_id=entry.entry_id,
        title="Living room",
        disable_new_entities=True,
    )

    assert settings(entry) == {
        **before,
        "title": "Living room",
        "pref_disable_new_entities": True,
    }


async def test_nothing_to_change_is_refused(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """Only the entry ID is more likely a mistake than a wish."""
    before = settings(entry)

    with pytest.raises(ServiceValidationError, match="Nothing to update"):
        await async_update(hass, config_entry_id=entry.entry_id)

    assert settings(entry) == before


@pytest.mark.parametrize("title", ["", "   "])
async def test_an_empty_name_is_refused(
    hass: HomeAssistant, entry: MockConfigEntry, title: str
) -> None:
    """An integration without a name is impossible to find on the dashboard."""
    with pytest.raises(vol.Invalid):
        await async_update(hass, config_entry_id=entry.entry_id, title=title)

    assert entry.title == "Bridge"


async def test_an_unknown_entry_is_refused(hass: HomeAssistant) -> None:
    """The same translated error the other integration entry actions give."""
    with pytest.raises(
        HomeAssistantError, match="Integration entry nonexistent not found"
    ):
        await async_update(hass, config_entry_id="nonexistent", title="Living room")


async def test_allowed_for_an_admin(
    hass: HomeAssistant, entry: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """An administrator can rename an integration by hand."""
    await async_update(
        hass, hass_admin_user, config_entry_id=entry.entry_id, title="Living room"
    )

    assert entry.title == "Living room"


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, entry: MockConfigEntry, hass_read_only_user: MockUser
) -> None:
    """Home Assistant's own update is for administrators, and so is this."""
    before = settings(entry)

    with pytest.raises(Unauthorized):
        await async_update(
            hass,
            hass_read_only_user,
            config_entry_id=entry.entry_id,
            title="Living room",
        )

    assert settings(entry) == before
