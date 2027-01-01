"""Tests for the fence around the Marketplace's internals."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import PropertyMock, patch

import pytest

from custom_components.spook.discovery import marketplace

from .conftest import MESHTASTIC_REPOSITORY

if TYPE_CHECKING:
    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant


async def test_without_the_marketplace_there_is_nothing_to_install_with(
    hass: HomeAssistant,
) -> None:
    """Not loaded is a message, not a traceback."""
    assert (
        marketplace.availability(hass, MESHTASTIC_REPOSITORY)
        is marketplace.Availability.UNAVAILABLE
    )
    with pytest.raises(marketplace.InstallError):
        await marketplace.async_install(hass, MESHTASTIC_REPOSITORY, lambda _: None)


async def test_an_install_that_cannot_tell_about_a_restart_asks_for_one(
    hass: HomeAssistant, meshtastic_repository: Repository
) -> None:
    """A moved `pending_restart` means restart: never wrong, sometimes more than needed."""

    async def _async_install_repository(_ref: str | None) -> None:
        meshtastic_repository.data.installed = True

    # pylint: disable-next=protected-access
    meshtastic_repository._async_install_repository = _async_install_repository  # noqa: SLF001

    with patch.object(
        type(meshtastic_repository),
        "pending_restart",
        PropertyMock(side_effect=AttributeError),
        create=True,
    ):
        result = await marketplace.async_install(
            hass, MESHTASTIC_REPOSITORY, lambda _: None
        )

    assert result.restart_required


async def test_a_repository_the_marketplace_does_not_have(
    hass: HomeAssistant, meshtastic_repository: Repository
) -> None:
    """Gone from the catalog since the entry was written: the link, and no install."""
    _ = meshtastic_repository
    assert (
        marketplace.availability(hass, "someone/else")
        is marketplace.Availability.UNAVAILABLE
    )
    with pytest.raises(marketplace.InstallError):
        await marketplace.async_install(hass, "someone/else", lambda _: None)


def test_the_link_opens_the_repository_in_the_marketplace() -> None:
    """The redirect the Marketplace's own panel takes, inside this Home Assistant."""
    assert marketplace.link("SukramJ/homematicip_local") == (
        "/marketplace/_my_redirect/marketplace_repository"
        "?owner=SukramJ&repository=homematicip_local&category=integration"
    )
