"""Tests for the tools about the house: its map, its health, its diagnostics."""

# pylint: disable=wrong-import-order,redefined-outer-name,too-few-public-methods
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import json
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, NamedTuple
from urllib.parse import urldefrag, urlsplit

from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockUser,
    mock_integration,
    mock_platform,
)

from homeassistant.components.diagnostics import REDACTED
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.const import PERCENTAGE, STATE_ON, STATE_UNAVAILABLE, EntityCategory
from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.base.settings import (
    DEFAULT_LOW_BATTERY_LEVEL,
    async_get_settings,
)
from custom_components.spook.energy_dashboard.home_batteries import (
    async_setup_home_batteries,
)
from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
from custom_components.spook.house.integration_diagnostics import MAX_CHARACTERS
import pytest
from tests.battery_device_helpers import (
    HELIOS,
    SOLIS,
    BatteryDeviceParts,
    add_battery_device,
    async_follow_exclusions,
)
from tests.home_battery_helpers import async_make_home_battery

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult


def _context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


def _offered(hass: HomeAssistant) -> set[str]:
    """Return the names of the tools Spook hands out right now."""
    return {tool.name for tool in llm_tools.async_get_spook_tools(hass)}


async def _call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    offered = llm_tools.async_get_spook_tools(hass)
    tool = next(tool for tool in offered if tool.name == name)
    return await tool.async_call(
        hass, ToolInput(tool_name=name, tool_args=tool_args), _context(user)
    )


@pytest.fixture(autouse=True)
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


def _entry(hass: HomeAssistant, domain: str, **kwargs: Any) -> MockConfigEntry:
    """Return a config entry of an integration that is there, and loaded.

    An entry not loaded while its integration is not either did not load.
    """
    mock_integration(hass, MockModule(domain))
    hass.config.components.add(domain)
    entry = MockConfigEntry(domain=domain, **kwargs)
    entry.add_to_hass(hass)
    return entry


# The map.


async def test_manifest_maps_floors_areas_and_integrations(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the floors hold their areas, and the integrations count entries."""
    ground = fr.async_get(hass).async_create("Ground floor", level=0)
    kitchen = ar.async_get(hass).async_create("Kitchen", floor_id=ground.floor_id)
    ar.async_get(hass).async_create("Garage")

    hue = _entry(hass, "hue")
    _entry(hass, "hue", disabled_by=ConfigEntryDisabler.USER)
    lamp = dr.async_get(hass).async_get_or_create(
        config_entry_id=hue.entry_id, identifiers={("hue", "lamp")}
    )
    dr.async_get(hass).async_update_device(lamp.id, area_id=kitchen.id)

    result = await _call(hass, "spook__manifest", hass_admin_user)

    assert not result.error
    assert result.data["floors"] == [
        {
            "floor_id": ground.floor_id,
            "name": "Ground floor",
            "level": 0,
            "outside": False,
            "areas": [
                {
                    "area_id": kitchen.id,
                    "name": "Kitchen",
                    "devices": 1,
                    "outside": False,
                }
            ],
        },
        {
            "floor_id": None,
            "name": None,
            "level": None,
            "outside": False,
            "areas": [
                {"area_id": "garage", "name": "Garage", "devices": 0, "outside": False}
            ],
        },
    ]
    assert result.data["integrations"] == [
        {"domain": "hue", "entries": 2, "disabled": 1}
    ]
    counts = result.data["counts"]
    assert (counts["floors"], counts["areas"], counts["devices"]) == (1, 2, 1)
    assert "next" not in result.data


async def test_manifest_of_a_house_without_areas_says_so(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an empty map says it is empty, not that nobody looked."""
    result = await _call(hass, "spook__manifest", hass_admin_user)

    assert result.data["floors"] == []
    assert "no areas" in result.data["areas_note"]


async def test_manifest_cuts_at_the_limit_and_says_what_is_left(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a cut list says how many more there are, and how to get them."""
    for name in ("Attic", "Bathroom", "Cellar"):
        ar.async_get(hass).async_create(name)

    result = await _call(hass, "spook__manifest", hass_admin_user, limit=2)

    assert [area["name"] for area in result.data["floors"][0]["areas"]] == [
        "Attic",
        "Bathroom",
    ]
    assert result.data["next"].startswith("1 more areas")


async def test_manifest_keeps_every_floor_when_the_areas_are_cut(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a floor past the limit is still on the map, saying it was cut.

    Before, a floor whose areas all fell past the limit was not there at
    all, and the map read as a house without that floor.
    """
    floors = fr.async_get(hass)
    ground = floors.async_create("Ground floor", level=0)
    upstairs = floors.async_create("Upstairs", level=1)
    for name in ("Hall", "Kitchen"):
        ar.async_get(hass).async_create(name, floor_id=ground.floor_id)
    for name in ("Bathroom", "Bedroom"):
        ar.async_get(hass).async_create(name, floor_id=upstairs.floor_id)

    result = await _call(hass, "spook__manifest", hass_admin_user, limit=3)

    assert [
        (floor["name"], len(floor["areas"]), floor.get("areas_left_out"))
        for floor in result.data["floors"]
    ] == [("Ground floor", 2, None), ("Upstairs", 1, 1)]
    assert result.data["next"].startswith("1 more areas")
    assert "spook__describe" in result.data["next"]

    result = await _call(hass, "spook__manifest", hass_admin_user, limit=2)

    assert [
        (floor["name"], len(floor["areas"]), floor.get("areas_left_out"))
        for floor in result.data["floors"]
    ] == [("Ground floor", 2, None), ("Upstairs", 0, 2)]


# Health.


async def test_health_reports_a_failed_integration_once(
    hass: HomeAssistant, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """Test a failing integration is listed, and its entities are not again."""
    broken = _entry(hass, "broken", title="Broken hub")
    broken.mock_state(hass, ConfigEntryState.SETUP_RETRY, reason="Hub is offline")
    fine = _entry(hass, "fine")

    registry = er.async_get(hass)
    of_broken = registry.async_get_or_create(
        "sensor", "broken", "a", config_entry=broken
    )
    of_fine = registry.async_get_or_create("sensor", "fine", "b", config_entry=fine)
    disabled = registry.async_get_or_create(
        "sensor",
        "fine",
        "c",
        config_entry=fine,
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    hass.states.async_set("sun.sun", "above_horizon")
    for entry in (of_broken, of_fine, disabled):
        hass.states.async_set(entry.entity_id, STATE_UNAVAILABLE)
    freezer.tick(timedelta(hours=25))

    result = await _call(hass, "spook__health", hass_admin_user)

    assert not result.error
    assert "spook__next_steps" in result.data["what_else"]
    assert result.data["integrations"]["items"] == [
        {
            "entry_id": broken.entry_id,
            "domain": "broken",
            "title": "Broken hub",
            "state": "setup_retry",
            "reason": "Hub is offline",
        }
    ]
    unavailable = result.data["unavailable"]
    assert [row["entity_id"] for row in unavailable["items"]] == [of_fine.entity_id]
    assert unavailable["per_integration"] == {"fine": 1}
    assert "note" not in unavailable


async def test_health_says_recent_changes_hide_how_long(
    hass: HomeAssistant, hass_admin_user: MockUser, freezer: FrozenDateTimeFactory
) -> None:
    """Test an empty list says every state changed within the window.

    Not that Home Assistant restarted: a busy house looks the same, and
    nothing keeps the start to tell the two apart.
    """
    hass.states.async_set("sensor.gone", STATE_UNAVAILABLE)
    freezer.tick(timedelta(hours=2))

    result = await _call(hass, "spook__health", hass_admin_user, section="unavailable")

    unavailable = result.data["unavailable"]
    assert unavailable["total"] == 0
    assert "changed within that window" in unavailable["note"]
    assert "started" not in unavailable["note"]
    assert "hint" in unavailable
    assert set(result.data) == {"unavailable", "what_else", "credit"}

    # Asked for less than the time since the start, it can tell.
    result = await _call(
        hass,
        "spook__health",
        hass_admin_user,
        section="unavailable",
        unavailable_for_hours=1,
    )

    assert [row["entity_id"] for row in result.data["unavailable"]["items"]] == [
        "sensor.gone"
    ]
    assert "note" not in result.data["unavailable"]


def _battery(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    name: str,
    domain: str,
    state: str,
) -> str:
    """Add a device with a battery entity in the given state, return its ID."""
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={(entry.domain, name)}, name=name
    )
    entity = er.async_get(hass).async_get_or_create(
        domain,
        entry.domain,
        name,
        config_entry=entry,
        device_id=device.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE if domain == "sensor" else None,
    )
    hass.states.async_set(entity.entity_id, state)
    return entity.entity_id


async def test_health_lists_low_batteries_lowest_first(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a level at or below the threshold, and a sensor saying low, count."""
    entry = _entry(hass, "zigbee")
    phones = _entry(hass, "mobile_app")

    says_low = _battery(hass, entry, "door", "binary_sensor", STATE_ON)
    nearly_empty = _battery(hass, entry, "window", "sensor", "5")
    low_enough = _battery(hass, entry, "motion", "sensor", "15")
    _battery(hass, entry, "button", "sensor", "80")
    _battery(hass, phones, "phone", "sensor", "3")

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    batteries = result.data["batteries"]
    assert batteries["at_or_below"] == DEFAULT_LOW_BATTERY_LEVEL
    assert [row["entity_id"] for row in batteries["items"]] == [
        says_low,
        nearly_empty,
        low_enough,
    ]
    assert batteries["items"][0]["level"] == "low"
    assert batteries["items"][0]["device"] == "door"

    result = await _call(
        hass, "spook__health", hass_admin_user, section="batteries", battery_level=10
    )

    assert [row["entity_id"] for row in result.data["batteries"]["items"]] == [
        says_low,
        nearly_empty,
    ]


async def test_health_never_calls_a_home_battery_low(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the battery of the energy dashboard at 5 percent is no low battery.

    It is run down on purpose. A remote at 5 percent next to it is low.
    """
    entry = _entry(hass, "inverter")
    remote = _battery(hass, entry, "remote", "sensor", "5")
    home_battery = er.async_get(hass).async_get(
        _battery(hass, entry, "home_battery", "sensor", "5")
    )
    assert home_battery is not None
    assert home_battery.device_id is not None
    await async_make_home_battery(hass, home_battery.device_id)

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    assert [row["entity_id"] for row in result.data["batteries"]["items"]] == [remote]


async def test_health_of_a_healthy_house_says_why_it_is_empty(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test every empty section says it looked, and found nothing."""
    result = await _call(hass, "spook__health", hass_admin_user)

    for section in ("integrations", "unavailable", "batteries"):
        assert result.data[section]["total"] == 0
        assert result.data[section]["hint"]


# Diagnostics.


@pytest.fixture
def diagnostics(hass: HomeAssistant) -> None:
    """Have the diagnostics integration loaded, which the tool waits for."""
    hass.config.components.add("diagnostics")


def _with_diagnostics(hass: HomeAssistant, domain: str, diagnostics: Any) -> None:
    """Give an integration diagnostics that return these, or raise them."""

    async def _get(*_: Any) -> Any:
        if isinstance(diagnostics, Exception):
            raise diagnostics
        return diagnostics

    mock_platform(
        hass,
        f"{domain}.diagnostics",
        SimpleNamespace(async_get_config_entry_diagnostics=_get),
    )


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_strip_secrets_however_deep(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a secret the integration forgot to redact never reaches the model."""
    entry = _entry(hass, "leaky")
    _with_diagnostics(
        hass,
        "leaky",
        {
            "config": {"host": "192.168.1.2", "api_key": "abc123"},
            "devices": [
                {"name": "Lamp", "auth": {"user": "me"}, "accessToken": "xyz"},
                {"name": "Plug", "header": "Bearer s3cr3t"},
            ],
            "seen": {1, 2},
        },
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, entry_id=entry.entry_id
    )

    assert not result.error
    assert result.data["diagnostics"] == {
        "config": {"host": "192.168.1.2", "api_key": REDACTED},
        "devices": [
            {"name": "Lamp", "auth": REDACTED, "accessToken": REDACTED},
            {"name": "Plug", "header": REDACTED},
        ],
        "seen": [1, 2],
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_need_a_signed_in_user(hass: HomeAssistant) -> None:
    """Test a request without a user, like a voice satellite, gets nothing."""
    entry = _entry(hass, "leaky")
    _with_diagnostics(hass, "leaky", {"config": {"host": "192.168.1.2"}})

    result = await _call(hass, "spook__get_diagnostics", None, entry_id=entry.entry_id)

    assert result.error
    assert "192.168.1.2" not in str(result.data)


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_drill_into_a_part(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a path picks a part, and a wrong one says what there is."""
    _entry(hass, "hub")
    _with_diagnostics(hass, "hub", {"devices": [{"name": "Lamp"}, {"name": "Plug"}]})

    result = await _call(
        hass,
        "spook__get_diagnostics",
        hass_admin_user,
        domain="hub",
        path=["devices", "1"],
    )

    assert result.data["diagnostics"] == {"name": "Plug"}

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="hub", path=["lights"]
    )

    assert result.error
    assert "its keys are: devices" in result.data["error"]


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_too_big_come_as_an_outline(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a huge answer is outlined, with the way down."""
    _entry(hass, "chatty")
    _with_diagnostics(
        hass,
        "chatty",
        {"devices": [{"name": f"Device {n}"} for n in range(5000)], "version": 3},
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="chatty"
    )

    assert "diagnostics" not in result.data
    assert result.data["outline"] == {"devices": "list of 5000", "version": 3}
    assert "path" in result.data["next"]


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_say_when_there_are_none(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an integration without diagnostics, and one that fails, say so."""
    _entry(hass, "plain")
    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="plain"
    )

    assert result.error
    assert "no diagnostics" in result.data["error"]

    _entry(hass, "flaky")
    _with_diagnostics(hass, "flaky", RuntimeError("password=hunter2"))
    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="flaky"
    )

    assert result.error
    assert "RuntimeError" in result.data["error"]
    assert "hunter2" not in result.data["error"]


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_of_a_domain_with_more_entries_asks_which(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test two entries of one integration come back to pick from."""
    first = _entry(hass, "twice", title="Upstairs")
    second = _entry(hass, "twice", title="Downstairs")

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="twice"
    )

    assert not result.error
    assert {row["entry_id"] for row in result.data["entries"]} == {
        first.entry_id,
        second.entry_id,
    }
    assert "entry_id" in result.data["next"]


async def test_diagnostics_wait_for_the_diagnostics_integration(
    hass: HomeAssistant,
) -> None:
    """Test the tool is only handed out with diagnostics loaded."""
    assert "spook__get_diagnostics" not in _offered(hass)

    hass.config.components.add("diagnostics")

    assert "spook__get_diagnostics" in _offered(hass)


# Without a recorder.


async def test_database_tools_wait_for_the_recorder(hass: HomeAssistant) -> None:
    """Test the tools that ask the recorder are not handed out without one."""
    offered = _offered(hass)

    assert "spook__database_usage" not in offered
    assert "spook__statistics_problems" not in offered
    assert {"spook__manifest", "spook__health"} <= offered


@dataclass
class _Client:
    """A client an integration hands over whole, password and all."""

    host: str
    password: str


class _Modelled:
    """An object that says what it holds with `as_dict`."""

    def as_dict(self) -> dict[str, Any]:
        """Return what it holds."""
        return {"name": "Hub", "otp": "123456"}


class _Opaque:
    """An object with nothing to say for itself but its text."""

    def __str__(self) -> str:
        """Return the secret its author printed into it."""
        return "token=hunter2"


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_take_objects_apart_and_never_print_them(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an object is judged field by field, and its text never sent."""
    _entry(hass, "objects")
    _with_diagnostics(
        hass,
        "objects",
        {
            "client": _Client("192.168.1.2", "hunter2"),
            "model": _Modelled(),
            "opaque": _Opaque(),
            "seen": datetime(2026, 12, 2, 12, 0, tzinfo=UTC),
            "raw": b"\x00\x01\x02",
        },
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="objects"
    )

    assert result.data["diagnostics"] == {
        "client": {"host": "192.168.1.2", "password": REDACTED},
        "model": {"name": "Hub", "otp": REDACTED},
        "opaque": "<_Opaque>",
        "seen": "2026-12-02T12:00:00+00:00",
        "raw": "<bytes of 3>",
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_strip_secrets_out_of_urls_and_short_keys(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a login in a URL, a secret query value and a PIN are redacted.

    The short words only as a whole part of a key: a mapping or a ping stay.
    """
    _entry(hass, "urls")
    _with_diagnostics(
        hass,
        "urls",
        {
            "stream": "http://admin:hunter2@192.168.1.2/live",
            "api": "https://api.example/v1?device=4&access_token=abc&page=2",
            "userPin": "1234",
            "wifi_psk": "letmein",
            "alarm-pwd": "0000",
            "mapping": {"a": 1},
            "ping": 12,
        },
    )

    result = await _call(hass, "spook__get_diagnostics", hass_admin_user, domain="urls")

    assert result.data["diagnostics"] == {
        "stream": f"http://{REDACTED}@192.168.1.2/live",
        "api": f"https://api.example/v1?device=4&access_token={REDACTED}&page=2",
        "userPin": REDACTED,
        "wifi_psk": REDACTED,
        "alarm-pwd": REDACTED,
        "mapping": {"a": 1},
        "ping": 12,
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_outline_fits_and_long_text_is_cut(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an outline of long values still fits, and a long text is cut."""
    _entry(hass, "wordy")
    _with_diagnostics(
        hass,
        "wordy",
        {
            "notes": {f"note {n}": "x" * 199 for n in range(150)},
            "log": "y" * (MAX_CHARACTERS * 2),
        },
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="wordy", path=["notes"]
    )

    assert len(json.dumps(result.data["outline"])) <= MAX_CHARACTERS
    assert result.data["outline"]

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="wordy", path=["log"]
    )

    assert set(result.data["diagnostics"]) == {"y"}
    assert len(json.dumps(result.data["diagnostics"])) <= MAX_CHARACTERS
    assert "Cut at" in result.data["note"]


async def test_health_lets_a_device_say_its_own_battery_is_fine(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a device that says its battery is not low is not low by its level.

    The same rule Spook's happiness reads batteries with.
    """
    entry = _entry(hass, "zigbee")
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("zigbee", "lock")}, name="lock"
    )
    for domain, state in (("binary_sensor", "off"), ("sensor", "5")):
        entity = er.async_get(hass).async_get_or_create(
            domain,
            "zigbee",
            f"lock_{domain}",
            config_entry=entry,
            device_id=device.id,
            original_device_class="battery",
            unit_of_measurement=PERCENTAGE if domain == "sensor" else None,
        )
        hass.states.async_set(entity.entity_id, state)

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    assert result.data["batteries"]["items"] == []


class _Key:
    """An object used as a key, whose text gives a secret away."""

    def __str__(self) -> str:
        """Return the secret its author printed into it."""
        return "password=hunter2"


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_clean_keys_like_values(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a key never carries out what a value would not.

    A URL with a login is cleaned, an object is its type only, and two keys
    that come out the same both stay.
    """
    _entry(hass, "keys")
    _with_diagnostics(
        hass,
        "keys",
        {
            "http://admin:hunter2@hub/live": "stream",
            _Key(): 1,
            _Key(): 2,
            3: "three",
        },
    )

    result = await _call(hass, "spook__get_diagnostics", hass_admin_user, domain="keys")

    assert result.data["diagnostics"] == {
        f"http://{REDACTED}@hub/live": "stream",
        "<_Key>": 1,
        "<_Key> (2)": 2,
        "3": "three",
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_judge_query_names_decoded(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a percent-encoded name of a secret query value is caught too."""
    _entry(hass, "encoded")
    _with_diagnostics(
        hass, "encoded", {"url": "https://hub/?p%61ssword=hunter2&%74oken=abc&page=2"}
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="encoded"
    )

    assert result.data["diagnostics"] == {
        "url": f"https://hub/?p%61ssword={REDACTED}&%74oken={REDACTED}&page=2"
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_fit_the_cap_as_json(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the cap holds for what is sent, escapes and long keys included.

    A quote is two characters once written out, so a text of quotes cut by
    characters is twice the cap. An outline of one key that alone is over
    the cap only says what the part is.
    """
    _entry(hass, "escapes")
    _with_diagnostics(
        hass,
        "escapes",
        {
            "quotes": '"' * (MAX_CHARACTERS + 1),
            "huge": {"k" * (MAX_CHARACTERS * 5): 1, "small": 2},
        },
    )

    result = await _call(
        hass,
        "spook__get_diagnostics",
        hass_admin_user,
        domain="escapes",
        path=["quotes"],
    )

    assert len(json.dumps(result.data["diagnostics"])) <= MAX_CHARACTERS
    assert "Cut at" in result.data["note"]

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="escapes", path=["huge"]
    )

    assert result.data["outline"] == "object with 2 keys"


class _Login(NamedTuple):
    """A named tuple an integration hands back from its diagnostics."""

    host: str
    password: str


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_judge_named_tuples_and_logins_with_an_at(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a named tuple keeps its field names, and a password with an @ goes.

    As a plain list the password of a named tuple is just another value, and
    a login cut at its first @ leaves the rest of the password in the URL.
    """
    _entry(hass, "tuples")
    _with_diagnostics(
        hass,
        "tuples",
        {
            "client": _Login("hub.local", "hunter2"),
            "stream": "http://admin:s3cr3t@tailsecret@hub/live",
            "camera": "rtsp://admin:pa#ss?word@cam/stream",
            "header": "Basic YWRtaW46aHVudGVyMg==",
            "challenge": 'Digest username="admin", response="6629fae4"',
        },
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="tuples"
    )

    assert result.data["diagnostics"] == {
        "client": {"host": "hub.local", "password": REDACTED},
        "stream": f"http://{REDACTED}@hub/live",
        "camera": f"rtsp://{REDACTED}@cam/stream",
        "header": REDACTED,
        "challenge": REDACTED,
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_judge_credentials_inside_a_text(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a credential in the middle of a text goes, and the text stays.

    A logged request carries its header along: the value is not the
    credential as a whole, so only judging whole values lets it through.
    """
    _entry(hass, "logged")
    _with_diagnostics(
        hass,
        "logged",
        {
            "request": "GET /api\nAuthorization: Basic YWRtaW46aHVudGVyMg==\nAccept: */*",
            "retry": "retried with Bearer abc123def456 after a 401",
            "digest": 'sent Digest username="admin", response="6629fae4"',
            "expiry": "token eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl expired",
            "words": "Bearer authentication is enabled on the hub",
            "short": "retried with Basic dTpw after a 401",
            "parsed": urlsplit("http://admin:hunter2@hub.local/api"),
            "relative": urlsplit("//alice:secret@hub.local/status"),
            "relative_text": "polled //alice:secret@hub.local/status",
            "headers": "Host: hub.local\nX-Api-Key: abc123\nCookie: session=xyz",
            "callback": "https://hub.local/callback#access_token=abc&state=on",
            "defragged": urldefrag("//alice:secret@hub.local/status#top"),
            "defragged_bytes": urldefrag(b"http://alice:secret@hub.local/"),
            "payload": 'login {"password": "hunter2", "client_secret": "s3", "user": "bob"}',
            "inline": "headers {'X-Api-Key': 's3cr3t', 'Accept': 'json'}",
            "pairs": "login password=hunter2 user=admin code_slot=3",
            "nested": 'login {"config": {"password": "hunter2"}}',
            "quoted_pair": "login password='open sesame' user=admin",
            "inside_quotes": 'message="login password=hunter2 user=bob"',
            "embedded": """login {'payload': '{"password": "hunter2"}'}""",
            "tuple": "login {'tokens': ('first-secret', 'second-secret')}",
            "spaced_names": "login {\"API Key\": \"k-1\", 'Access Token': 't-1'}",
            "encoded_container": "login "
            + json.dumps({"payload": json.dumps({"credentials": {"pw": "a}b c"}})}),
            "quote_in_encoded": "login "
            + json.dumps({"payload": json.dumps({"password": 'open "sesame"'})}),
            "escaped_spaces": r'login {"payload": "{\"password\": \"open sesame\"}"}',
            "double_encoded": r'login {"payload": "{\"password\": \"hunter2\"}"}',
            "nested_login": (
                'login {"credentials": {"username": "a", "value": "x"}, "user": "bob"}'
            ),
            "listed": "keys {'private_keys': ['a', {'b': ']'}], 'n': 2}",
            "open_mapping": 'login {"credentials": {"username": "a", ',
            "byte_value": "login {'password': b'open sesame', 'user': 'bob'}",
            "unclosed_pair": "login password='open sesame\nuser=admin",
            # An unclosed quote with a long run of backslashes: this used to
            # backtrack exponentially, and must come back at once.
            "unclosed": '{"password": "' + "\\\\" * 40,
            "unclosed_long": '{"password": "' + "\\\\" * 50_000,
        },
    )

    result = await _call(
        hass, "spook__get_diagnostics", hass_admin_user, domain="logged"
    )

    assert result.data["diagnostics"] == {
        "request": f"GET /api\nAuthorization: {REDACTED}\nAccept: */*",
        "retry": f"retried with Bearer {REDACTED} after a 401",
        "digest": f"sent Digest {REDACTED}",
        "expiry": f"token {REDACTED} expired",
        "words": REDACTED,
        "short": f"retried with Basic {REDACTED} after a 401",
        "parsed": f"http://{REDACTED}@hub.local/api",
        "relative": f"//{REDACTED}@hub.local/status",
        "relative_text": f"polled //{REDACTED}@hub.local/status",
        "headers": f"Host: hub.local\nX-Api-Key: {REDACTED}\nCookie: {REDACTED}",
        "callback": f"https://hub.local/callback#access_token={REDACTED}&state=on",
        "defragged": f"//{REDACTED}@hub.local/status#top",
        "defragged_bytes": "<bytes of 30>",
        "payload": (
            f'login {{"password": "{REDACTED}", "client_secret": "{REDACTED}", '
            '"user": "bob"}'
        ),
        "inline": f"headers {{'X-Api-Key': '{REDACTED}', 'Accept': 'json'}}",
        "pairs": f"login password={REDACTED} user=admin code_slot=3",
        "nested": f'login {{"config": {{"password": "{REDACTED}"}}}}',
        "quoted_pair": f"login password='{REDACTED}' user=admin",
        "inside_quotes": f'message="login password={REDACTED} user=bob"',
        "embedded": f"""login {{'payload': '{{"password": "{REDACTED}"}}'}}""",
        "tuple": f"login {{'tokens': {REDACTED}}}",
        "spaced_names": f"login {{\"API Key\": \"{REDACTED}\", 'Access Token': '{REDACTED}'}}",
        "encoded_container": "login "
        + json.dumps({"payload": json.dumps({"credentials": "@"})}).replace(
            '\\"@\\"', REDACTED
        ),
        "quote_in_encoded": "login "
        + json.dumps({"payload": json.dumps({"password": REDACTED})}),
        "escaped_spaces": rf'login {{"payload": "{{\"password\": \"{REDACTED}\"}}"}}',
        "double_encoded": rf'login {{"payload": "{{\"password\": \"{REDACTED}\"}}"}}',
        "nested_login": f'login {{"credentials": {REDACTED}, "user": "bob"}}',
        "listed": f"keys {{'private_keys': {REDACTED}, 'n': 2}}",
        "open_mapping": f'login {{"credentials": {REDACTED}',
        "byte_value": f"login {{'password': b'{REDACTED}', 'user': 'bob'}}",
        "unclosed_pair": f"login password={REDACTED}\nuser=admin",
        # Without a closing quote, the rest is taken as the value, and goes.
        "unclosed": f'{{"password": {REDACTED}',
        "unclosed_long": f'{{"password": {REDACTED}',
    }


@pytest.mark.usefixtures("diagnostics")
async def test_diagnostics_path_that_goes_nowhere_fits_the_cap(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the answer to a wrong path stays small with a huge key around."""
    _entry(hass, "huge_keys")
    # Keys of characters JSON escapes, six characters each once handed over.
    escaped = {"\x01" * 78 + f"{number:02}": number for number in range(50)}
    _with_diagnostics(
        hass,
        "huge_keys",
        {"k" * (MAX_CHARACTERS * 5): 1, "list": [1, 2], "escaped": escaped},
    )

    result = await _call(
        hass,
        "spook__get_diagnostics",
        hass_admin_user,
        domain="huge_keys",
        path=["nothing"],
    )

    assert result.error
    assert len(json.dumps(result.data)) <= MAX_CHARACTERS

    # Found, the huge key is not handed back whole as the path it was asked by.
    result = await _call(
        hass,
        "spook__get_diagnostics",
        hass_admin_user,
        domain="huge_keys",
        path=["k" * (MAX_CHARACTERS * 5)],
    )
    assert not result.error
    assert result.data["diagnostics"] == 1
    assert len(json.dumps(result.data)) <= MAX_CHARACTERS

    for path in (
        ["x" * (MAX_CHARACTERS * 5)],
        ["list", "\u00b2"],
        ["list", "1" * 5000],
        ["escaped", "nothing"],
    ):
        result = await _call(
            hass,
            "spook__get_diagnostics",
            hass_admin_user,
            domain="huge_keys",
            path=path,
        )
        assert result.error
        assert len(json.dumps(result.data)) <= MAX_CHARACTERS


async def test_health_reads_no_limit_and_no_skipped_battery(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test an agent hears of the same low batteries as X-ray: the real one only.

    Not the inverter of #3179 or the forecast of #3181, and not a battery
    whose device is skipped.
    """
    await async_follow_exclusions(hass)
    add_battery_device(hass, SOLIS)
    add_battery_device(hass, HELIOS)
    remote = add_battery_device(hass, BatteryDeviceParts("hue", {"battery": "5"}))
    skipped = add_battery_device(hass, BatteryDeviceParts("zha", {"battery": "5"}))
    async_get_settings(hass).async_add_exclusion("device", skipped)
    await async_setup_home_batteries(hass)
    await hass.async_block_till_done()

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    assert [row["device_id"] for row in result.data["batteries"]["items"]] == [remote]


async def test_health_does_not_call_an_unreadable_battery_fine(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a device whose battery gives no reading is counted apart.

    Saying none of its devices is low would claim a battery nobody can read
    is fine.
    """
    entry = _entry(hass, "zigbee")
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("zigbee", "lock")}, name="lock"
    )
    entity = er.async_get(hass).async_get_or_create(
        "sensor",
        "zigbee",
        "lock_battery",
        config_entry=entry,
        device_id=device.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    hass.states.async_set(entity.entity_id, STATE_UNAVAILABLE)

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    batteries = result.data["batteries"]
    assert batteries["items"] == []
    assert batteries["unreadable"] == 1
    assert "could be read" in batteries["hint"]

    # A sibling that reads fine does not make the device fine: one battery
    # nobody can read still leaves it unknown, the rule of happiness.
    sibling = er.async_get(hass).async_get_or_create(
        "sensor",
        "zigbee",
        "lock_battery_2",
        config_entry=entry,
        device_id=device.id,
        original_device_class="battery",
        unit_of_measurement=PERCENTAGE,
        entity_category=EntityCategory.DIAGNOSTIC,
    )
    hass.states.async_set(sibling.entity_id, "80")

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    assert result.data["batteries"]["unreadable"] == 1

    # One that says low makes it low, whatever its sibling would have said.
    hass.states.async_set(sibling.entity_id, "5")

    result = await _call(hass, "spook__health", hass_admin_user, section="batteries")

    batteries = result.data["batteries"]
    assert [row["entity_id"] for row in batteries["items"]] == [sibling.entity_id]
    assert "unreadable" not in batteries
