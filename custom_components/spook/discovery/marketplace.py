"""Spook - Your homie. Installing from the Marketplace, for discovery.

The Marketplace has no public way to install something: its panel does it
over a websocket command. This module does what that command does, through
the Marketplace's own objects. Every one of them is touched here and nowhere
else in discovery, and every touch is fenced. When the Marketplace moves
something, the flow sends people to the Marketplace with a link instead of
offering to install. When it moves something an install runs into, the
install fails with a message. Never a traceback.

Spook never accepts the Marketplace's first-run warning for anyone. It only
installs when somebody on this system accepted it already, the same rule the
Marketplace's own update entities follow.
"""

from __future__ import annotations

from contextlib import suppress
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)

from ..const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

# What a moved or renamed internal of the Marketplace raises when touched.
_MOVED = (ImportError, AttributeError, KeyError, TypeError)


class Availability(StrEnum):
    """Whether discovery can install a repository from its flow."""

    #: Installing from the flow works.
    READY = "ready"
    #: Nobody on this system accepted the Marketplace's first-run warning.
    WARNING_NOT_ACCEPTED = "warning_not_accepted"
    #: The Marketplace is not set up, does not have the repository, or
    #: changed in a way Spook does not follow. The link still works.
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True, slots=True)
class InstallResult:
    """How an install went."""

    #: Home Assistant runs the new code only after a restart.
    restart_required: bool


@dataclass(frozen=True, slots=True)
class Summary:
    """What the Marketplace shows of a repository, to choose between a few."""

    #: In the words of its author, as its repository has it.
    description: str
    #: The latest release, or commit when it has no releases.
    version: str
    #: Stars on GitHub.
    stars: int


class InstallError(HomeAssistantError):
    """The Marketplace did not install it, with its own words for why."""


def link(repository: str) -> str:
    """Return where the Marketplace shows a repository, in this Home Assistant."""
    owner, name = repository.split("/", 1)
    query = urlencode({"owner": owner, "repository": name, "category": "integration"})
    return f"/marketplace/_my_redirect/marketplace_repository?{query}"


@callback
def availability(hass: HomeAssistant, repository: str) -> Availability:
    """Return whether the flow can install a repository itself."""
    try:
        marketplace = _marketplace(hass)
        found = _repository(marketplace, repository)
        accepted = bool(marketplace.warning_acceptances)
    except _MOVED as err:
        LOGGER.debug("The Marketplace changed, discovery links to it instead: %r", err)
        return Availability.UNAVAILABLE
    except HomeAssistantError:
        return Availability.UNAVAILABLE

    if found is None:
        return Availability.UNAVAILABLE

    if not accepted:
        return Availability.WARNING_NOT_ACCEPTED

    return Availability.READY


@callback
def summary(hass: HomeAssistant, repository: str) -> Summary | None:
    """Return what the Marketplace shows of a repository, None when it cannot.

    The same fields its own panel shows. Without them a choice still works,
    on the names and the links to the repositories.
    """
    try:
        found = _repository(_marketplace(hass), repository)
        if found is None:
            return None
        return Summary(
            description=str(found.data.description or "").strip(),
            version=str(found.display_available_version or ""),
            stars=int(found.data.stargazers_count or 0),
        )
    except (*_MOVED, ValueError, HomeAssistantError) as err:
        LOGGER.debug("The Marketplace has no summary of %s: %r", repository, err)
        return None


@callback
def restart_required(hass: HomeAssistant, repository: str) -> bool:
    """Return whether the Marketplace waits for a restart for a repository.

    For an install somebody did in the Marketplace itself. When Spook cannot
    tell, it says no: the integration's own flow then has its say.
    """
    with suppress(*_MOVED, HomeAssistantError):
        found = _repository(_marketplace(hass), repository)
        return found is not None and bool(found.pending_restart)
    return False


async def async_install(
    hass: HomeAssistant,
    repository: str,
    progress: Callable[[int], None],
) -> InstallResult:
    """Install a repository, and tell how far along it is while it runs.

    Does what the Marketplace's install command does. The signal after a
    first install is what adds the repository's update entity, so it goes
    out even when a step after writing the files failed.
    """
    # Imported here, not at the top: a moved module is a link, not a Spook
    # that fails to load.
    try:  # pylint: disable=import-outside-toplevel
        from homeassistant.components.marketplace.const import (  # noqa: PLC0415
            SIGNAL_REPOSITORY_INSTALLED,
        )
        from homeassistant.components.marketplace.enums import (  # noqa: PLC0415
            MarketplaceSignal,
        )
        from homeassistant.components.marketplace.exceptions import (  # noqa: PLC0415
            MarketplaceError,
        )

        marketplace = _marketplace(hass)
        found = _repository(marketplace, repository)
        progress_signal = MarketplaceSignal.REPOSITORY_INSTALL_PROGRESS
    except (*_MOVED, HomeAssistantError) as err:
        raise InstallError(str(err)) from err

    if found is None:
        msg = f"The Marketplace does not have {repository}"
        raise InstallError(msg)

    @callback
    def _async_progress(data: dict[str, Any]) -> None:
        """Pass on how far the install of this repository is."""
        if str(data.get("repository")).lower() != repository.lower():
            return

        # False says the install stopped, which the install itself says too.
        value = data.get("progress")
        if isinstance(value, int) and not isinstance(value, bool):
            progress(value)

    unsubscribe = async_dispatcher_connect(hass, progress_signal, _async_progress)
    try:
        was_installed = found.data.installed
        try:
            await found.async_install_repository()
        finally:
            if not was_installed and found.data.installed:
                async_dispatcher_send(hass, SIGNAL_REPOSITORY_INSTALLED, found)
    except MarketplaceError as err:
        raise InstallError(str(err)) from err
    except _MOVED as err:
        raise InstallError(str(err)) from err
    finally:
        unsubscribe()

    # When Spook cannot tell, it says a restart is needed: that is never wrong,
    # only sometimes more than needed.
    try:
        restart = bool(found.pending_restart)
    except _MOVED:
        restart = True
    return InstallResult(restart_required=restart)


def _marketplace(hass: HomeAssistant) -> Any:
    """Return the Marketplace's manager, raising when it is not loaded."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.marketplace.base import (  # noqa: PLC0415
        async_get_marketplace,
    )

    return async_get_marketplace(hass)


def _repository(marketplace: Any, repository: str) -> Any | None:
    """Return a repository of the Marketplace's default catalog, or None.

    Never one somebody added by hand: discovery only points at what the
    Marketplace itself lists.
    """
    found = marketplace.repositories.get_by_full_name(repository)
    if found is None or not marketplace.repositories.is_default(found.data.id):
        return None
    return found
