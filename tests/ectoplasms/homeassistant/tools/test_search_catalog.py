"""Tests for Spook's tool that searches what Home Assistant can do."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from homeassistant.components.person import async_create_person
from homeassistant.helpers import device_registry as dr

from homeassistant.helpers.service import async_set_service_schema
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.search.catalog_search import (
    DATA_CATALOG_SEARCH,
    CatalogIndex,
    CatalogItem,
)
import pytest

from ....search.catalog_search_catalog import async_load_catalog

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceCall
    from homeassistant.helpers.llm import ToolResult

    from .conftest import CallTool

# A few of the integrations poll their entities on an interval.
pytestmark = pytest.mark.parametrize("expected_lingering_timers", [True])

_TOOL = "spook__search_catalog"

# A limit below what a search for lights finds.
_LIMIT = 2

# Past the wait after a change before the index is built again.
_PAST_COOLDOWN = timedelta(seconds=11)


@pytest.fixture
async def catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> AsyncIterator[None]:
    """Set up a small real catalog: lights, switches, the sun and zones.

    And stop the search after the test, the way Spook unloading does, or a
    rebuild waiting for its turn outlives it.
    """
    stop = await async_load_catalog(
        hass, monkeypatch, ("homeassistant", "light", "switch", "sun", "zone")
    )
    yield
    if (catalog_search := hass.data.get(DATA_CATALOG_SEARCH)) is not None:
        catalog_search.async_stop()
    stop()


@pytest.fixture
async def phone_catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    hass_admin_user: MockUser,
    skip_dependency_setup: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> AsyncIterator[None]:
    """Set up a catalog with the companion app on Frenck's phone.

    The app the way it registers: a config entry with the device name and
    the user, which Home Assistant names the notify action after.
    """
    # The app keeps track of timers on the phone, which needs intents.
    stop = await async_load_catalog(
        hass, monkeypatch, ("homeassistant", "notify", "intent")
    )
    assert await async_setup_component(hass, "person", {})
    await async_create_person(hass, "Frenck", user_id=hass_admin_user.id)

    MockConfigEntry(
        domain="mobile_app",
        data={
            "app_data": {"push_token": "PHONE", "push_url": "https://push.example.com"},
            "app_id": "io.homeassistant.companion.android",
            "app_name": "Home Assistant",
            "app_version": "1.0",
            "device_id": "phone-device",
            "device_name": "Frenck's Pixel",
            "manufacturer": "Google",
            "model": "Pixel",
            "os_name": "Android",
            "os_version": "16",
            "secret": "phone-secret",
            "supports_encryption": False,
            "user_id": hass_admin_user.id,
            "webhook_id": "phone-webhook",
        },
        source="registration",
        title="Frenck's Pixel",
    ).add_to_hass(hass)
    assert await async_setup_component(hass, "mobile_app", {"mobile_app": {}})
    await hass.async_block_till_done()

    yield
    if (catalog_search := hass.data.get(DATA_CATALOG_SEARCH)) is not None:
        catalog_search.async_stop()
    stop()


def _ids(result: ToolResult) -> list[str]:
    """Return what a search found, as kind and ID, in order."""
    assert not result.error, result.data
    return [f"{row['kind']}:{row['id']}" for row in result.data["results"]]


def _row(result: ToolResult, kind: str, item_id: str) -> dict[str, Any]:
    """Return the row of one item a search found."""
    return next(
        row
        for row in result.data["results"]
        if row["kind"] == kind and row["id"] == item_id
    )


@pytest.mark.usefixtures("catalog")
async def test_an_action_with_its_target_and_fields(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test 'turn on light' finds the action, what it takes, and why."""
    result = await call(_TOOL, hass_admin_user, queries=["turn on light"])

    assert _ids(result)[0] == "action:light.turn_on"
    row = result.data["results"][0]
    assert row["name"] == "Turn on light"
    assert row["description"].startswith("Turns on one or more lights")
    assert row["integration"] == "Light"
    assert row["target"] == {"domains": ["light"]}
    assert "brightness_pct" in row["fields"]["optional"]
    assert "required" not in row["fields"]
    assert row["why"]
    assert "partial" not in row
    assert "homeassistant__call_action" in result.data["hint"]


@pytest.mark.usefixtures("catalog")
async def test_a_trigger_and_a_condition_with_their_options(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a trigger and a condition are found, with options, not fields.

    'When' asks for a trigger, 'if' for a condition. The classic ones, which
    Home Assistant only describes in its frontend, are there too.
    """
    result = await call(_TOOL, hass_admin_user, queries=["when the sun sets"])
    assert _ids(result)[0] == "trigger:sun.sunset"
    assert _row(result, "trigger", "sun.sunset")["options"] == {"required": ["offset"]}

    result = await call(_TOOL, hass_admin_user, queries=["state"], kind="condition")
    assert _ids(result)[0] == "condition:state"
    assert _row(result, "condition", "state")["options"] == {
        "required": ["entity_id", "state"],
        "optional": ["attribute", "for", "match"],
    }

    result = await call(_TOOL, hass_admin_user, queries=["pause for 30 seconds"])
    assert "action:delay" in _ids(result)[:3]
    assert _row(result, "action", "delay")["building_block"]


@pytest.mark.usefixtures("catalog")
async def test_filters(call: CallTool, hass_admin_user: MockUser) -> None:
    """Test the kind and the integration narrow it down, by domain or name."""
    result = await call(_TOOL, hass_admin_user, queries=["turn on"], kind="trigger")
    assert _ids(result)
    assert {row["kind"] for row in result.data["results"]} == {"trigger"}

    by_domain = await call(
        _TOOL, hass_admin_user, queries=["turn on"], integration="switch"
    )
    by_name = await call(
        _TOOL, hass_admin_user, queries=["turn on"], integration="Switch"
    )
    assert _ids(by_domain) == _ids(by_name)
    assert {row["integration"] for row in by_domain.data["results"]} == {"Switch"}

    result = await call(_TOOL, hass_admin_user, queries=["turn on"], integration="hue")
    assert result.error
    assert "no integration 'hue'" in result.data["error"]


@pytest.mark.usefixtures("catalog")
async def test_the_house_language_and_english(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a Dutch house finds by the Dutch name, and the English one."""
    hass.config.language = "nl"

    result = await call(_TOOL, hass_admin_user, queries=["lamp aanzetten"])
    assert _ids(result)[0] == "action:light.turn_on"
    assert result.data["results"][0]["name"] == "Lamp aanzetten"

    result = await call(_TOOL, hass_admin_user, queries=["turn on light"])
    assert _ids(result)[0] == "action:light.turn_on"
    assert "English name" in result.data["results"][0]["why"]


@pytest.mark.usefixtures("catalog")
async def test_a_partial_match_is_marked(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a word that matches nothing leaves what matches the rest, marked."""
    result = await call(_TOOL, hass_admin_user, queries=["turn on the kitchen light"])

    assert _ids(result)[0] == "action:light.turn_on"
    assert result.data["results"][0]["partial"]
    assert "no match for 'kitchen'" in result.data["results"][0]["why"]
    assert "all but a word" in result.data["hint"]


@pytest.mark.usefixtures("catalog")
async def test_nothing_found_and_the_limit(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a search for nothing says so, and the limit cuts the rows only."""
    result = await call(_TOOL, hass_admin_user, queries=["xyzzy"])
    assert result.data["total"] == 0
    assert not result.data["results"]

    result = await call(_TOOL, hass_admin_user, queries=["light"], limit=_LIMIT)
    assert len(result.data["results"]) == _LIMIT
    assert result.data["total"] > _LIMIT

    result = await call(_TOOL, hass_admin_user, queries=["...", "!"])
    assert result.error
    assert "no words" in result.data["error"]


@pytest.mark.usefixtures("catalog")
async def test_only_for_administrators(
    hass: HomeAssistant, call: CallTool, hass_read_only_user: MockUser
) -> None:
    """Test a user who is not an administrator is refused, and nothing is built."""
    result = await call(_TOOL, hass_read_only_user, queries=["turn on light"])

    assert result.error
    assert "administrators" in result.data["error"]
    assert DATA_CATALOG_SEARCH not in hass.data


@pytest.mark.usefixtures("catalog")
async def test_a_satellite_without_a_user_searches(call: CallTool) -> None:
    """Test a request without a user searches: the catalog says nothing of people."""
    result = await call(_TOOL, None, queries=["turn on light"])

    assert _ids(result)[0] == "action:light.turn_on"


@pytest.mark.usefixtures("catalog")
async def test_nothing_is_built_at_setup(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the index waits for the first search, and goes with the tools."""
    put_away = await llm_tools.async_setup_spook_tools(hass)
    assert DATA_CATALOG_SEARCH not in hass.data

    await call(_TOOL, hass_admin_user, queries=["turn on light"])
    catalog_search = hass.data[DATA_CATALOG_SEARCH]
    assert catalog_search.built

    put_away()
    assert DATA_CATALOG_SEARCH not in hass.data
    assert not catalog_search.built


@pytest.mark.usefixtures("catalog")
async def test_an_action_coming_and_going_is_found(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a new action is found at the next search, and gone once removed."""
    assert not _ids(await call(_TOOL, hass_admin_user, queries=["espresso"]))

    async def _brew(_: ServiceCall) -> None:
        """Make a coffee."""

    hass.services.async_register("barista", "brew", _brew)
    async_set_service_schema(
        hass,
        "barista",
        "brew",
        {"name": "Brew an espresso", "description": "Makes a coffee.", "fields": {}},
    )
    await hass.async_block_till_done()
    assert _ids(await call(_TOOL, hass_admin_user, queries=["espresso"])) == [
        "action:barista.brew"
    ]

    hass.services.async_remove("barista", "brew")
    await hass.async_block_till_done()
    assert not _ids(await call(_TOOL, hass_admin_user, queries=["espresso"]))


@pytest.mark.usefixtures("catalog")
async def test_an_id_with_a_number_is_that_one(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an action ID with a number in it finds that action, not its twin.

    Numbers are dropped from questions, as they say how much. Not from an
    ID asked for as it is.
    """

    async def _run(_: ServiceCall) -> None:
        """Run a script."""

    for number in ("1", "2"):
        hass.services.async_register("script", f"bedroom_lights_{number}", _run)
    await hass.async_block_till_done()

    for number in ("1", "2"):
        found = _ids(
            await call(
                _TOOL, hass_admin_user, queries=[f"script.bedroom_lights_{number}"]
            )
        )
        assert found[0] == f"action:script.bedroom_lights_{number}"


@pytest.mark.usefixtures("catalog")
async def test_built_again_in_the_background_once_changes_stop(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test changes at 0 and 9 seconds build again 10 seconds after the last."""
    await call(_TOOL, hass_admin_user, queries=["turn on light"])

    async def _noop(_: ServiceCall) -> None:
        """Do nothing."""

    async def _pass(amount: timedelta) -> None:
        freezer.tick(amount)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()

    with patch(
        "custom_components.spook.search.catalog_search.CatalogIndex.from_source",
        wraps=CatalogIndex.from_source,
    ) as builds:
        hass.services.async_register("barista", "brew", _noop)
        await hass.async_block_till_done()
        await _pass(timedelta(seconds=9))

        hass.services.async_register("barista", "steam", _noop)
        await hass.async_block_till_done()
        await _pass(timedelta(seconds=9))
        assert not builds.called

        await _pass(timedelta(seconds=2))
        assert builds.call_count == 1


@pytest.mark.usefixtures("catalog")
async def test_a_new_language_is_found(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the house speaking another language builds the index again."""
    result = await call(_TOOL, hass_admin_user, queries=["turn on light"])
    assert result.data["results"][0]["name"] == "Turn on light"

    await hass.config.async_update(language="de")
    await hass.async_block_till_done()
    async_fire_time_changed(hass)

    result = await call(_TOOL, hass_admin_user, queries=["Leuchte einschalten"])
    assert _ids(result)[0] == "action:light.turn_on"
    assert result.data["results"][0]["name"] == "Leuchte einschalten"


@pytest.mark.usefixtures("catalog")
async def test_a_catalog_that_cannot_be_read(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a catalog that fails to read is told, and read again next time.

    The index there was is out of date then, and stays that way: the next
    search tries again, and finds what changed.
    """
    await call(_TOOL, hass_admin_user, queries=["turn on light"])

    async def _brew(_: ServiceCall) -> None:
        """Make a coffee."""

    hass.services.async_register("barista", "brew", _brew)
    async_set_service_schema(
        hass, "barista", "brew", {"name": "Brew an espresso", "fields": {}}
    )
    await hass.async_block_till_done()

    with patch(
        "custom_components.spook.search.catalog_search.async_read_source",
        side_effect=ModuleNotFoundError("No module named 'hassil'"),
    ):
        result = await call(_TOOL, hass_admin_user, queries=["espresso"])
    assert result.error
    assert "could not describe" in result.data["error"]

    result = await call(_TOOL, hass_admin_user, queries=["espresso"])
    assert _ids(result) == ["action:barista.brew"]


@pytest.mark.usefixtures("phone_catalog")
async def test_a_phone_notification_says_whom_and_what_it_reaches(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the companion app's notify action names its person and device.

    Its ID only has the device name in it, slugified the way Home Assistant
    does: `Frenck's Pixel` becomes `frenck_s_pixel`.
    """
    (phone,) = dr.async_entries_for_config_entry(
        dr.async_get(hass),
        hass.config_entries.async_entries("mobile_app")[0].entry_id,
    )

    result = await call(_TOOL, hass_admin_user, queries=["notification"], kind="action")

    row = _row(result, "action", "notify.mobile_app_frenck_s_pixel")
    assert row["reaches"] == {
        "device": {"device_id": phone.id, "name": "Frenck's Pixel"},
        "person": {"entity_id": "person.frenck", "name": "Frenck"},
    }
    # Only the app's own actions.
    assert "reaches" not in _row(result, "action", "notify.send_message")


@pytest.mark.usefixtures("phone_catalog")
async def test_a_phone_notification_names_no_person_without_a_user(
    call: CallTool,
) -> None:
    """Test a request without a user is told the device, not whose it is.

    The search reads, so it answers a voice satellite without a user. Who a
    phone belongs to is about people, which Spook only tells a signed-in
    administrator.
    """
    result = await call(_TOOL, None, queries=["notification"], kind="action")

    row = _row(result, "action", "notify.mobile_app_frenck_s_pixel")
    assert row["reaches"]["device"]["name"] == "Frenck's Pixel"
    assert "person" not in row["reaches"]


@pytest.mark.usefixtures("phone_catalog")
async def test_a_phone_without_push_does_not_take_the_name(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an app without push does not claim a pushing phone's action.

    Home Assistant only sends to registrations that can take a push, so the
    notify action keeps reaching the first phone. A second registration of
    the same name, without push, is not what it reaches.
    """
    (phone,) = dr.async_entries_for_config_entry(
        dr.async_get(hass),
        hass.config_entries.async_entries("mobile_app")[0].entry_id,
    )
    tablet = MockConfigEntry(
        domain="mobile_app",
        data={
            "app_data": {},
            "app_id": "io.homeassistant.companion.android",
            "app_name": "Home Assistant",
            "app_version": "1.0",
            "device_id": "tablet-device",
            "device_name": "Frenck's Pixel",
            "manufacturer": "Google",
            "model": "Pixel Tablet",
            "os_name": "Android",
            "os_version": "16",
            "secret": "tablet-secret",
            "supports_encryption": False,
            "user_id": None,
            "webhook_id": "tablet-webhook",
        },
        source="registration",
        title="Frenck's Pixel Tablet",
    )
    tablet.add_to_hass(hass)
    assert await hass.config_entries.async_setup(tablet.entry_id)
    await hass.async_block_till_done()

    result = await call(_TOOL, hass_admin_user, queries=["notification"], kind="action")

    row = _row(result, "action", "notify.mobile_app_frenck_s_pixel")
    assert row["reaches"] == {
        "device": {"device_id": phone.id, "name": "Frenck's Pixel"},
        "person": {"entity_id": "person.frenck", "name": "Frenck"},
    }


@pytest.fixture
async def motion_catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> AsyncIterator[None]:
    """Set up a catalog with lights and motion, to look for both at once."""
    stop = await async_load_catalog(
        hass, monkeypatch, ("homeassistant", "light", "binary_sensor", "motion")
    )
    yield
    if (catalog_search := hass.data.get(DATA_CATALOG_SEARCH)) is not None:
        catalog_search.async_stop()
    stop()


@pytest.mark.usefixtures("motion_catalog")
@pytest.mark.parametrize(
    ("language", "query"),
    [
        ("en", "keep light on while motion"),
        ("nl", "lamp aan bij beweging"),
    ],
)
async def test_every_concept_of_a_question_counts(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    language: str,
    query: str,
) -> None:
    """Test a question about a light and motion finds the motion trigger too."""
    hass.config.language = language

    result = await call(_TOOL, hass_admin_user, queries=[query], limit=5)

    assert "trigger:motion.detected" in _ids(result)


def _item(kind: str, item_id: str, name: str, description: str) -> CatalogItem:
    """Return an item of a made-up integration."""
    domain = item_id.split(".", 1)[0]
    return CatalogItem(
        kind=kind,
        id=item_id,
        domain=domain,
        integration=domain.title(),
        name=name,
        description=description,
    )


async def test_a_concept_takes_turns_past_one_weak_partial_hit() -> None:
    """Test one motion item far below the lights keeps motion its turn.

    The detection only matches "motion", so it is not a partial hit of the
    question. Turning detection on matches "on" and "motion", so it is,
    but far below every light. It does not make the lights about motion.
    """
    index = CatalogIndex(
        [
            *(
                _item("action", f"light.light_{name}", f"Light {name}", "Turns it on.")
                for name in ("a", "b", "c", "d", "e")
            ),
            _item(
                "action",
                "occupancy.turn_on_detection",
                "Turn on detection",
                "Turns on the motion sensor, after a pause.",
            ),
            _item(
                "trigger",
                "occupancy.detected",
                "Someone came in",
                "When motion is detected.",
            ),
        ]
    )

    found = index.search(["light on with motion"])

    assert [hit.thing.id for hit in found[:4]] == [
        "light.light_a",
        "occupancy.turn_on_detection",
        "light.light_b",
        "occupancy.detected",
    ]
    weak = found[1]
    assert weak.partial
    assert weak.why == ("name", "description", "no match for 'light'")
    assert found[3].why == ("description", "no match for 'light'")
