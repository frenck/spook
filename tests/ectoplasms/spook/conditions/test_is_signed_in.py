"""Tests for the spook.is_signed_in condition.

A session in a browser or an app is somebody signed in. When it was last
used is when it last got a fresh access token, which is what Home Assistant
records for it.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.auth.models import TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
from homeassistant.helpers import condition
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration when it goes looking for the platform.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import HomeAssistant


async def _check(hass: HomeAssistant, options: dict[str, Any] | None = None) -> bool:
    """Validate the condition the way an automation does, and ask it once."""
    config: dict[str, Any] = {"condition": "spook.is_signed_in"}
    if options is not None:
        config["options"] = options

    validated = await condition.async_validate_condition_config(hass, config)
    checker = await condition.async_from_config(hass, validated)
    return checker.async_check() is True


async def _signed_in(
    hass: HomeAssistant, user: User, address: str = "192.168.1.23"
) -> RefreshToken:
    """Return a session of the user, used just now from this address."""
    token = await hass.auth.async_create_refresh_token(
        user, "https://home-assistant.io/android"
    )
    hass.auth.async_create_access_token(token, address)
    return token


async def test_nobody_signed_in(hass: HomeAssistant) -> None:
    """Test a house where nobody has a session does not pass."""
    await hass.auth.async_create_user("Anna")

    assert not await _check(hass)


async def test_somebody_signed_in(hass: HomeAssistant) -> None:
    """Test a session anywhere passes, and signing it out ends that.

    The users were looked up when the condition was validated. A session
    made or removed after that is seen all the same.
    """
    anna = await hass.auth.async_create_user("Anna")
    assert not await _check(hass)

    token = await _signed_in(hass, anna)
    assert await _check(hass)

    hass.auth.async_remove_refresh_token(token)
    assert not await _check(hass)


async def test_a_user_added_later_is_seen(hass: HomeAssistant) -> None:
    """Test a user added after the condition first validated counts too."""
    assert not await _check(hass)

    anna = await hass.auth.async_create_user("Anna")
    await hass.async_block_till_done()
    await _signed_in(hass, anna)

    assert await _check(hass)


async def test_a_long_lived_access_token_is_not_signed_in(
    hass: HomeAssistant,
) -> None:
    """Test a long-lived access token, used or not, does not count."""
    anna = await hass.auth.async_create_user("Anna")
    token = await hass.auth.async_create_refresh_token(
        anna,
        client_name="Heating",
        token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=3650),
    )
    # Handed out with an access token right away, which Home Assistant logs
    # as a use, from the address that asked.
    hass.auth.async_create_access_token(token, "192.168.1.5")

    assert not await _check(hass)


async def test_what_home_assistant_runs_on_is_not_signed_in(
    hass: HomeAssistant,
) -> None:
    """Test a system user's token does not count."""
    system = await hass.auth.async_create_system_user("Supervisor")
    await hass.auth.async_create_refresh_token(system)

    assert not await _check(hass)


async def test_only_the_people_named(hass: HomeAssistant) -> None:
    """Test a person narrows it down to the user they are linked to."""
    anna = await hass.auth.async_create_user("Anna")
    bert = await hass.auth.async_create_user("Bert")
    assert await async_setup_component(
        hass,
        "person",
        {
            "person": [
                {"id": "anna", "name": "Anna", "user_id": anna.id},
                {"id": "bert", "name": "Bert", "user_id": bert.id},
                {"id": "casper", "name": "Casper"},
            ]
        },
    )
    await _signed_in(hass, bert)

    assert not await _check(hass, {"person": "person.anna"})
    assert await _check(hass, {"person": ["person.anna", "person.bert"]})
    # A person without a user has nothing to match against.
    assert not await _check(hass, {"person": "person.casper"})


async def test_used_within(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    """Test a session counts only while its last use is recent enough."""
    anna = await hass.auth.async_create_user("Anna")
    token = await _signed_in(hass, anna)

    assert await _check(hass, {"within": "01:00:00"})

    freezer.tick(timedelta(minutes=61))
    assert not await _check(hass, {"within": "01:00:00"})
    # Without a window, a session nobody uses is still a session.
    assert await _check(hass)

    # An open browser gets a fresh access token, which is a use.
    hass.auth.async_create_access_token(token, "192.168.1.23")
    assert await _check(hass, {"within": "01:00:00"})


async def test_an_empty_person_list_is_no_filter(hass: HomeAssistant) -> None:
    """Test an empty person list is the same as leaving it out."""
    anna = await hass.auth.async_create_user("Anna")
    await _signed_in(hass, anna)

    assert await _check(hass, {"person": []})


async def test_where_from_is_not_an_option(hass: HomeAssistant) -> None:
    """Test the condition does not take a network to narrow it down by.

    Any user can have a condition checked, and it cannot tell who asks. It
    says whether somebody is signed in, never from where.
    """
    with pytest.raises(vol.Invalid):
        await _check(hass, {"network": "192.168.1.0/24"})


async def _check_unvalidated(hass: HomeAssistant, options: dict[str, Any]) -> bool:
    """Build the condition from a config that skipped validation, and ask it."""
    checker = await condition.async_from_config(
        hass, {"condition": "spook.is_signed_in", "options": options}
    )
    return checker.async_check() is True


async def test_unvalidated_still_knows_the_users(hass: HomeAssistant) -> None:
    """Test a condition built without validation still sees who is signed in.

    Validation is where the users are looked up. Setting up does it too, so
    a condition that skipped validation does not report nobody, ever.
    """
    anna = await hass.auth.async_create_user("Anna")
    await _signed_in(hass, anna)

    assert await _check_unvalidated(hass, {})


async def test_unvalidated_within(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test a window written as text works without validation too."""
    anna = await hass.auth.async_create_user("Anna")
    await _signed_in(hass, anna)

    assert await _check_unvalidated(hass, {"within": "01:00:00"})
    assert await _check_unvalidated(hass, {"within": {"minutes": 90}})

    freezer.tick(timedelta(minutes=61))
    assert not await _check_unvalidated(hass, {"within": "01:00:00"})
    assert await _check_unvalidated(hass, {"within": {"minutes": 90}})


async def test_unvalidated_single_person(hass: HomeAssistant) -> None:
    """Test a single person, not in a list, works without validation too."""
    anna = await hass.auth.async_create_user("Anna")
    assert await async_setup_component(
        hass,
        "person",
        {"person": [{"id": "anna", "name": "Anna", "user_id": anna.id}]},
    )
    await _signed_in(hass, anna)

    assert await _check_unvalidated(hass, {"person": "person.anna"})


async def test_unvalidated_typo_is_refused(hass: HomeAssistant) -> None:
    """Test a config that skipped validation fails the same way on a typo."""
    with pytest.raises(vol.Invalid):
        await _check_unvalidated(hass, {"within": "an hour"})
