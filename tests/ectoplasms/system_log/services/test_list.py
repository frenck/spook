"""Tests for the system_log.list action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import datetime
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components.system_log import DOMAIN
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.system_log.services import list as list_service

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant, ServiceResponse

HUE = logging.getLogger("homeassistant.components.hue.light")
GHOSTBOX = logging.getLogger("custom_components.ghostbox.sensor")
LIBRARY = logging.getLogger("aiohue.v2")


@pytest.fixture(autouse=True)
async def fixture_action(hass: HomeAssistant) -> None:
    """Set up the system log, as a start does, and the action."""
    assert await async_setup_component(hass, DOMAIN, {})
    assert list_service.SpookService(hass).async_register()


async def async_list(
    hass: HomeAssistant, user: MockUser | None = None, **data: Any
) -> list[dict[str, Any]]:
    """Call the action, as this user when given, and return the entries."""
    response: ServiceResponse = await hass.services.async_call(
        DOMAIN,
        "list",
        data,
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )

    assert isinstance(response, dict)
    assert list(response) == ["entries"]
    return response["entries"]


async def async_messages(hass: HomeAssistant, **data: Any) -> list[str]:
    """Return the first message of every entry the action lists."""
    return [entry["message"][0] for entry in await async_list(hass, **data)]


def log_a_bit() -> None:
    """Log one of each level, from three places."""
    HUE.error("The bridge is gone.")
    GHOSTBOX.warning("Boo, slowly.")
    LIBRARY.critical("Lost the event stream.")
    HUE.info("Not kept, too quiet.")


async def test_nothing_logged(hass: HomeAssistant) -> None:
    """Nothing logged, an empty list, not an error."""
    assert await async_list(hass) == []


async def test_an_entry_as_the_logs_page_shows_it(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Every field, the times in UTC, the level as the dropdown has it."""
    # From the same line twice, so the system log counts it as one entry.
    for when, message in (
        ("2026-12-01T09:00:00+00:00", "The bridge is gone."),
        ("2026-12-01T09:30:00+00:00", "The bridge is gone, again."),
    ):
        freezer.move_to(datetime.fromisoformat(when))
        HUE.error(message)

    entries = await async_list(hass)

    assert len(entries) == 1
    entry = entries[0]
    source = entry.pop("source")
    assert isinstance(entry.pop("line"), int)
    # The file is where the test logged from: this one.
    assert source.endswith("test_list.py")
    assert entry == {
        "name": "homeassistant.components.hue.light",
        "integration": "hue",
        "level": "error",
        "message": ["The bridge is gone.", "The bridge is gone, again."],
        "exception": "",
        "count": 2,
        "first_occurred": "2026-12-01T09:00:00+00:00",
        "last_occurred": "2026-12-01T09:30:00+00:00",
    }


async def test_the_exception_comes_along(hass: HomeAssistant) -> None:
    """An error with a traceback has it in the entry."""
    try:
        message = "Not a ghost"
        raise ValueError(message)  # noqa: TRY301
    except ValueError:
        HUE.exception("Something broke.")

    (entry,) = await async_list(hass)

    assert entry["message"] == ["Something broke."]
    assert "ValueError: Not a ghost" in entry["exception"]


async def test_newest_first(hass: HomeAssistant) -> None:
    """The most recent first, as the logs page lists them."""
    log_a_bit()

    assert await async_messages(hass) == [
        "Lost the event stream.",
        "Boo, slowly.",
        "The bridge is gone.",
    ]


async def test_the_integration_of_each_entry(hass: HomeAssistant) -> None:
    """Core and custom integrations by logger name, a library by none."""
    log_a_bit()

    assert {
        entry["name"]: entry["integration"] for entry in await async_list(hass)
    } == {
        "homeassistant.components.hue.light": "hue",
        "custom_components.ghostbox.sensor": "ghostbox",
        "aiohue.v2": None,
    }


@pytest.mark.parametrize(
    ("source", "integration"),
    [
        ("custom_components/ghostbox/sensor.py", "ghostbox"),
        ("homeassistant/components/hue/light.py", "hue"),
        ("components/hue/light.py", "hue"),
        ("/usr/lib/python3/site-packages/aiohue/v2.py", None),
    ],
)
def test_the_integration_from_the_file(source: str, integration: str | None) -> None:
    """A library logger is filed by the file it logged from, like the logs page."""
    assert list_service.log_entry_integration("aiohue.v2", source) == integration


@pytest.mark.parametrize(
    ("level", "expected"),
    [
        (["error"], ["The bridge is gone."]),
        ("warning", ["Boo, slowly."]),
        (["critical", "ERROR"], ["Lost the event stream.", "The bridge is gone."]),
        ([], ["Lost the event stream.", "Boo, slowly.", "The bridge is gone."]),
    ],
)
async def test_by_level(
    hass: HomeAssistant, level: str | list[str], expected: list[str]
) -> None:
    """One or more levels, in either case. None is every level."""
    log_a_bit()

    assert await async_messages(hass, level=level) == expected


@pytest.mark.parametrize(
    ("integration", "expected"),
    [
        (["hue"], ["The bridge is gone."]),
        ("Ghostbox", ["Boo, slowly."]),
        (["hue", "ghostbox"], ["Boo, slowly.", "The bridge is gone."]),
        (["zwave_js"], []),
        ([], ["Lost the event stream.", "Boo, slowly.", "The bridge is gone."]),
        (["", " "], ["Lost the event stream.", "Boo, slowly.", "The bridge is gone."]),
        (["hue", ""], ["The bridge is gone."]),
    ],
)
async def test_by_integration(
    hass: HomeAssistant, integration: str | list[str], expected: list[str]
) -> None:
    """One or more integrations, by domain. None is everything."""
    log_a_bit()

    assert await async_messages(hass, integration=integration) == expected


async def test_level_and_integration_together(hass: HomeAssistant) -> None:
    """Both filters at once: only what matches both."""
    log_a_bit()
    HUE.warning("The bridge is slow.")

    assert await async_messages(hass, integration="hue", level="warning") == [
        "The bridge is slow."
    ]


async def test_a_limit_keeps_the_most_recent(hass: HomeAssistant) -> None:
    """The limit cuts after the filters, keeping the newest."""
    log_a_bit()

    assert await async_messages(hass, limit=2) == [
        "Lost the event stream.",
        "Boo, slowly.",
    ]
    assert await async_messages(hass, limit=1, integration="hue") == [
        "The bridge is gone."
    ]
    assert await async_messages(hass, limit=50) == [
        "Lost the event stream.",
        "Boo, slowly.",
        "The bridge is gone.",
    ]


@pytest.mark.parametrize(
    "data",
    [
        {"level": "info"},
        {"level": ["error", "debug"]},
        {"limit": 0},
        {"limit": "many"},
    ],
)
async def test_invalid_data_is_refused(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Levels the system log never keeps, and a limit below one, are refused."""
    with pytest.raises(vol.Invalid):
        await async_list(hass, **data)


async def test_the_same_as_the_logs_page(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The same entries, in the same order, as the logs page reads."""
    log_a_bit()

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "system_log/list"})
    message = await client.receive_json()

    assert message["success"]
    assert [
        (entry["name"], entry["message"], entry["count"]) for entry in message["result"]
    ] == [
        (entry["name"], entry["message"], entry["count"])
        for entry in await async_list(hass)
    ]


async def test_the_response_is_a_copy(hass: HomeAssistant) -> None:
    """What an automation does with the response leaves the log be."""
    HUE.error("Untouched.")

    entries = await async_list(hass)
    entries[0]["message"].append("Changed.")
    entries.clear()

    assert await async_messages(hass) == ["Untouched."]
    assert (await async_list(hass))[0]["message"] == ["Untouched."]


async def test_allowed_for_an_admin(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """An administrator reads the log, as on the logs page."""
    HUE.error("For the admin.")

    entries = await async_list(hass, hass_admin_user)

    assert [entry["message"] for entry in entries] == [["For the admin."]]


async def test_refused_for_a_non_admin(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Only administrators, like the logs page's own command."""
    HUE.error("Not for everybody.")

    with pytest.raises(Unauthorized):
        await async_list(hass, hass_read_only_user)
