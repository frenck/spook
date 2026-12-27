"""Tests for the note Spook puts on top of its first findings."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components.spook.const import DOMAIN
from custom_components.spook.issues.welcome import (
    WELCOME_FOR,
    WELCOME_ISSUE_ID,
    async_setup_welcome,
    async_welcome_on_setup,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant


@pytest.fixture(name="entry")
def entry_fixture(hass: HomeAssistant) -> MockConfigEntry:
    """Return Spook's config entry, not set up."""
    config_entry = MockConfigEntry(domain=DOMAIN)
    config_entry.add_to_hass(hass)
    return config_entry


def _finding(
    hass: HomeAssistant, issue_id: str, translation_key: str = "unused_labels"
) -> None:
    """File a finding the way a repair does."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key=translation_key,
    )


def _welcome(hass: HomeAssistant) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, WELCOME_ISSUE_ID)


async def test_no_welcome_without_a_setup_by_somebody(
    hass: HomeAssistant, entry: MockConfigEntry
) -> None:
    """An update or a restart walks past the config flow: no note."""
    stop = await async_setup_welcome(hass, entry)

    assert _welcome(hass) is None
    stop()


async def test_welcome_counts_the_open_findings(
    hass: HomeAssistant, entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """The count follows what is open.

    Left out are the ignored ones, the note, and what somebody made themselves.
    """
    async_welcome_on_setup(hass)
    stop = await async_setup_welcome(hass, entry)

    issue = _welcome(hass)
    assert issue is not None
    assert issue.is_fixable
    assert issue.is_persistent
    assert issue.config_entry_id == entry.entry_id
    assert issue.translation_placeholders == {"count": "0"}

    _finding(hass, "unused_labels_one")
    _finding(hass, "unused_labels_two")
    _finding(hass, "unused_labels_three")
    ir.async_ignore_issue(hass, DOMAIN, "unused_labels_three", ignore=True)
    _finding(hass, "user_one", "user_issue")
    _finding(hass, "user_two", "user_issue_not_fixable")
    freezer.tick(timedelta(seconds=3))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    issue = _welcome(hass)
    assert issue is not None
    assert issue.translation_placeholders["count"] == "2"
    stop()


async def test_welcome_goes_after_a_week(
    hass: HomeAssistant, entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """A week on, the note takes itself down."""
    async_welcome_on_setup(hass)
    stop = await async_setup_welcome(hass, entry)

    freezer.tick(WELCOME_FOR)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert _welcome(hass) is None

    # A finding after that does not put it back.
    _finding(hass, "unused_labels_one")
    freezer.tick(timedelta(seconds=3))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert _welcome(hass) is None
    stop()


async def test_welcome_stays_away_after_got_it(
    hass: HomeAssistant, entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Put away, a finding after that does not put the note back."""
    async_welcome_on_setup(hass)
    stop = await async_setup_welcome(hass, entry)

    # What Home Assistant does once the fix flow of the note finishes.
    ir.async_delete_issue(hass, DOMAIN, WELCOME_ISSUE_ID)
    _finding(hass, "unused_labels_one")
    freezer.tick(timedelta(seconds=3))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    assert _welcome(hass) is None
    stop()


async def test_welcome_kept_over_a_restart(
    hass: HomeAssistant, entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    """Up already, the note stays current; older than a week, it goes."""
    async_welcome_on_setup(hass)
    stop = await async_setup_welcome(hass, entry)
    stop()
    created = _welcome(hass).created

    # Spook set up again, by a restart: same note, same week.
    stop = await async_setup_welcome(hass, entry)
    assert _welcome(hass).created == created
    stop()

    freezer.move_to(created + WELCOME_FOR + timedelta(minutes=1))
    assert dt_util.utcnow() > created + WELCOME_FOR
    stop = await async_setup_welcome(hass, entry)
    assert _welcome(hass) is None
    stop()
