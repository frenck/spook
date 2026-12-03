"""Tests for the logger.set_integration_level action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components.logger.helpers import DATA_LOGGER
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockModule, mock_integration
import voluptuous as vol

from custom_components.spook.ectoplasms.logger.services import set_integration_level

if TYPE_CHECKING:
    from collections.abc import Generator

    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

# Every logger the integration below logs through: its own package, and
# the library its manifest names.
LOGGERS = (
    "homeassistant.components.ghostbox",
    "custom_components.ghostbox",
    "ghostbox_client",
)


@pytest.fixture(autouse=True)
def restore_logging() -> Generator[None]:
    """Put back what the logger integration changes for the whole process.

    Log levels and the logger class outlive a test, the next one would
    start with debug logging still on.
    """
    logger_class = logging.getLoggerClass()
    levels = {name: logging.getLogger(name).level for name in LOGGERS}
    root_level = logging.getLogger().level

    yield

    logging.setLoggerClass(logger_class)
    for name, level in levels.items():
        # A logger made while the logger integration was set up ignores a
        # plain setLevel for a name it has a level for.
        logger = logging.getLogger(name)
        getattr(logger, "orig_setLevel", logger.setLevel)(level)
    logging.getLogger().setLevel(root_level)


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up the logger, a custom integration to log for, and the action."""
    mock_integration(
        hass,
        MockModule("ghostbox", partial_manifest={"loggers": ["ghostbox_client"]}),
        built_in=False,
    )
    assert await async_setup_component(hass, "logger", {})
    assert set_integration_level.SpookService(hass).async_register()


async def async_set(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> None:
    """Call the action, as this user when given."""
    await hass.services.async_call(
        "logger",
        "set_integration_level",
        data,
        blocking=True,
        context=Context(user_id=user.id) if user else None,
    )


async def async_stored(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> dict[str, Any]:
    """Return what the logger has stored, written as a shutdown writes it.

    Nothing written at all is nothing stored, too.
    """
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    return hass_storage.get("core.logger", {}).get("data", {}).get("logs", {})


def integration_levels() -> set[int]:
    """Return the levels set on the loggers of the integration."""
    return {logging.getLogger(name).level for name in LOGGERS}


async def test_debug_by_default(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Only the integration is the button: debug, kept through one restart."""
    await async_set(hass, integration="ghostbox")

    assert integration_levels() == {logging.DEBUG}
    assert await async_stored(hass, hass_storage) == {
        "ghostbox": {"level": "DEBUG", "persistence": "once", "type": "integration"}
    }


async def test_the_integration_page_shows_it(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The integration page reads the same level as when it set it there."""
    await async_set(hass, integration="ghostbox")

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "logger/log_info"})
    message = await client.receive_json()

    assert message["success"]
    assert {"domain": "ghostbox", "level": logging.DEBUG} in message["result"]


@pytest.mark.parametrize(
    ("level", "expected"),
    [
        ("info", logging.INFO),
        ("warning", logging.WARNING),
        ("error", logging.ERROR),
        ("critical", logging.CRITICAL),
        ("WARNING", logging.WARNING),
    ],
)
async def test_other_levels(hass: HomeAssistant, level: str, expected: int) -> None:
    """Any level of the dropdown, in either case."""
    await async_set(hass, integration="ghostbox", level=level)

    assert integration_levels() == {expected}


async def test_kept_permanently(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Permanent is stored as permanent, for every restart to come."""
    await async_set(hass, integration="ghostbox", persistence="permanent")

    assert await async_stored(hass, hass_storage) == {
        "ghostbox": {
            "level": "DEBUG",
            "persistence": "permanent",
            "type": "integration",
        }
    }


async def test_until_the_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """None is only in memory: a restart forgets it."""
    await async_set(hass, integration="ghostbox", persistence="none")

    assert integration_levels() == {logging.DEBUG}
    assert await async_stored(hass, hass_storage) == {}


async def test_back_to_the_default(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Default is the button that stops debug logging: nothing stored is left."""
    await async_set(hass, integration="ghostbox", persistence="permanent")
    await async_set(hass, integration="ghostbox", level="notset")

    assert integration_levels() == {logging.NOTSET}
    settings = hass.data[DATA_LOGGER].settings
    assert "ghostbox" not in settings.async_get_integration_domains()
    assert await async_stored(hass, hass_storage) == {}
    # Written, not just never stored: the permanent one is gone from disk.
    assert hass_storage["core.logger"]["data"] == {"logs": {}}


async def test_an_unknown_integration_is_refused(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """A typo is an error, and nothing is stored for it."""
    with pytest.raises(ServiceValidationError) as raised:
        await async_set(hass, integration="ghostbux")

    assert raised.value.translation_key == "logger_integration_not_found"
    assert raised.value.translation_placeholders == {"integration": "ghostbux"}
    assert await async_stored(hass, hass_storage) == {}


async def test_the_domain_is_cleaned_up(hass: HomeAssistant) -> None:
    """A domain typed with a capital or a space still finds the integration."""
    await async_set(hass, integration=" Ghostbox ")

    assert integration_levels() == {logging.DEBUG}


@pytest.mark.parametrize(
    "data",
    [
        {"integration": "ghostbox", "level": "verbose"},
        {"integration": "ghostbox", "persistence": "forever"},
        {"level": "debug"},
    ],
)
async def test_invalid_data_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """A level or a keep that does not exist, or no integration, is refused."""
    with pytest.raises(vol.Invalid):
        await async_set(hass, **data)

    assert integration_levels() == {logging.NOTSET}


async def test_allowed_for_an_admin(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An administrator sets the level, as on the integration page."""
    await async_set(hass, hass_admin_user, integration="ghostbox")

    assert integration_levels() == {logging.DEBUG}


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Only administrators, like the integration page's own command."""
    with pytest.raises(Unauthorized):
        await async_set(hass, hass_read_only_user, integration="ghostbox")

    assert integration_levels() == {logging.NOTSET}
