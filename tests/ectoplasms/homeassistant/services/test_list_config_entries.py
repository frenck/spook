"""Tests for the homeassistant.list_config_entries action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import UTC, datetime
from enum import Enum
import json
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    SOURCE_USER,
    ConfigEntryDisabler,
    ConfigEntryState,
)
from homeassistant.core import Context
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry, MockModule, mock_integration

from custom_components.spook.ectoplasms.homeassistant.services import (
    list_config_entries,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

PASSWORD = "correct-horse-battery-staple"  # noqa: S105
API_KEY = "sk-0123456789abcdef"


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up Home Assistant's own actions, and this one next to them."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert list_config_entries.SpookService(hass).async_register()


def add_entry(
    hass: HomeAssistant,
    domain: str,
    title: str,
    *,
    state: ConfigEntryState = ConfigEntryState.LOADED,
    **fields: Any,
) -> MockConfigEntry:
    """Add an integration entry in this state.

    The integration is a stand-in, so taking Home Assistant down after the
    test does not go looking for the real one to unload.
    """
    mock_integration(hass, MockModule(domain))
    entry = MockConfigEntry(domain=domain, title=title, state=state, **fields)
    entry.add_to_hass(hass)
    return entry


async def async_list(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> ServiceResponse:
    """Call the action, as this user when given."""
    response = await hass.services.async_call(
        "homeassistant",
        "list_config_entries",
        data,
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    assert list(response) == ["config_entries"]
    return response


async def async_titles(hass: HomeAssistant, **data: Any) -> list[str]:
    """Return the titles of the entries the action lists."""
    response = await async_list(hass, **data)
    return [row["title"] for row in response["config_entries"]]


async def test_an_entry_as_the_dashboard_shows_it(hass: HomeAssistant) -> None:
    """Each field the integrations dashboard has, in plain JSON."""
    created = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    entry = add_entry(
        hass,
        "hue",
        "Living room bridge",
        state=ConfigEntryState.SETUP_RETRY,
        reason="Bridge did not answer",
        source=SOURCE_USER,
        disabled_by=None,
        pref_disable_new_entities=True,
        pref_disable_polling=True,
        created_at=created,
    )

    response = await async_list(hass)

    assert response["config_entries"] == [
        {
            "entry_id": entry.entry_id,
            "domain": "hue",
            "title": "Living room bridge",
            "source": "user",
            "state": "setup_retry",
            "reason": "Bridge did not answer",
            "disabled_by": None,
            "pref_disable_new_entities": True,
            "pref_disable_polling": True,
            "created_at": "2026-01-02T03:04:05+00:00",
            "modified_at": entry.modified_at.isoformat(),
        }
    ]
    assert json.loads(json.dumps(response)) == response


async def test_a_disabled_entry_says_who_disabled_it(hass: HomeAssistant) -> None:
    """The value of the enum, not the enum."""
    add_entry(
        hass,
        "hue",
        "Bridge",
        state=ConfigEntryState.NOT_LOADED,
        disabled_by=ConfigEntryDisabler.USER,
    )

    (row,) = (await async_list(hass))["config_entries"]

    assert row["disabled_by"] == "user"
    assert not isinstance(row["disabled_by"], Enum)


async def test_never_the_data_or_options(hass: HomeAssistant) -> None:
    """Those hold what the integration logs in with."""
    add_entry(
        hass,
        "openai_conversation",
        "OpenAI",
        data={"api_key": API_KEY, "password": PASSWORD},
        options={"api_key": API_KEY, "prompt": PASSWORD},
    )

    response = await async_list(hass)

    (row,) = response["config_entries"]
    assert "data" not in row
    assert "options" not in row
    dumped = json.dumps(response)
    assert API_KEY not in dumped
    assert PASSWORD not in dumped


async def test_ignored_entries_are_listed(hass: HomeAssistant) -> None:
    """Like Home Assistant's own listing; the source says it is ignored."""
    add_entry(hass, "hue", "Bridge")
    add_entry(
        hass,
        "sonos",
        "Neighbors' speaker",
        source=SOURCE_IGNORE,
        state=ConfigEntryState.NOT_LOADED,
    )

    response = await async_list(hass)

    assert [(row["domain"], row["source"]) for row in response["config_entries"]] == [
        ("hue", "user"),
        ("sonos", "ignore"),
    ]


async def test_sorted_by_domain_then_title_then_id(hass: HomeAssistant) -> None:
    """The way people read it, whatever the case, and the same every time."""
    add_entry(hass, "zha", "Basement", entry_id="e")
    add_entry(hass, "hue", "Bedroom", entry_id="c")
    add_entry(hass, "hue", "attic", entry_id="d")
    add_entry(hass, "met", "Home", entry_id="b")
    add_entry(hass, "met", "Home", entry_id="a")

    response = await async_list(hass)

    assert [
        (row["domain"], row["title"], row["entry_id"])
        for row in response["config_entries"]
    ] == [
        ("hue", "attic", "d"),
        ("hue", "Bedroom", "c"),
        ("met", "Home", "a"),
        ("met", "Home", "b"),
        ("zha", "Basement", "e"),
    ]


async def test_filters_by_domain(hass: HomeAssistant) -> None:
    """Any of the domains asked for."""
    add_entry(hass, "hue", "Bridge")
    add_entry(hass, "met", "Home")
    add_entry(hass, "zha", "Zigbee")

    assert await async_titles(hass, domain="hue") == ["Bridge"]
    assert await async_titles(hass, domain=["zha", "hue"]) == ["Bridge", "Zigbee"]


async def test_filters_by_state(hass: HomeAssistant) -> None:
    """Any of the states asked for."""
    add_entry(hass, "hue", "Bridge", state=ConfigEntryState.SETUP_RETRY)
    add_entry(hass, "met", "Home")
    add_entry(hass, "zha", "Zigbee", state=ConfigEntryState.SETUP_ERROR)

    assert await async_titles(hass, state="setup_retry") == ["Bridge"]
    assert await async_titles(hass, state=["setup_error", "setup_retry"]) == [
        "Bridge",
        "Zigbee",
    ]


async def test_domain_and_state_both_have_to_match(hass: HomeAssistant) -> None:
    """Across the two fields, an entry has to match both."""
    add_entry(hass, "hue", "Retrying bridge", state=ConfigEntryState.SETUP_RETRY)
    add_entry(hass, "hue", "Loaded bridge")
    add_entry(hass, "zha", "Zigbee", state=ConfigEntryState.SETUP_RETRY)

    assert await async_titles(hass, domain="hue", state="setup_retry") == [
        "Retrying bridge"
    ]


@pytest.mark.parametrize(
    "data",
    [{}, {"domain": []}, {"state": []}, {"domain": [], "state": []}],
    ids=["nothing", "empty domain", "empty state", "both empty"],
)
async def test_an_empty_field_is_a_field_left_out(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """A blueprint passes an empty list for an input nobody filled in."""
    add_entry(hass, "hue", "Bridge")
    add_entry(hass, "zha", "Zigbee", state=ConfigEntryState.SETUP_ERROR)

    assert await async_titles(hass, **data) == ["Bridge", "Zigbee"]


async def test_an_unknown_state_is_refused(hass: HomeAssistant) -> None:
    """A typo in a state would otherwise quietly list nothing."""
    with pytest.raises(vol.Invalid):
        await async_list(hass, state="retrying")


async def test_allowed_for_a_non_admin(
    hass: HomeAssistant, hass_admin_user: MockUser, hass_read_only_user: MockUser
) -> None:
    """Home Assistant's own listing is open to every user, and so is this."""
    add_entry(hass, "hue", "Bridge")

    for user in (hass_admin_user, hass_read_only_user):
        response = await async_list(hass, user)
        assert [row["title"] for row in response["config_entries"]] == ["Bridge"]
