"""Tests for spook/happiness/subscribe.

The shape of an event is what Spook's frontends read, and frontends out
there keep reading it after Spook moved on. So it is pinned here exactly,
key for key.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    HOME_ASSISTANT_AGE,
    MODEL_VERSION,
    Lens,
    Part,
)
from custom_components.spook.happiness.gathering import (
    SIGNAL_HAPPINESS_CHANGED,
    async_get_happiness,
)
from custom_components.spook.happiness.model import measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Reading,
    age_reading,
)
from custom_components.spook.repairs import RepairSetupState

from ...happiness_helpers import pass_time

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from custom_components.spook.happiness.model import Happiness

COMMAND = "spook/happiness/subscribe"

# The number of a home where every check passes.
HAPPIEST = 100

PASSED = Reading(CheckState.PASSED)
FAILED = Reading(CheckState.FAILED)

# Every key of a check, of a lens, and of the counts. Forever, once shipped.
CHECK_KEYS = {
    "lens",
    "part",
    "weight",
    "noticed",
    "spook_rule",
    "cap",
    "state",
    "credit",
    "findings_ignored",
    "gain",
}
LENS_KEYS = {"score", "counts", "failing", "noticed", "parts"}


def _counts(**counts: int) -> dict[str, int]:
    """Return the counts of an event, zero but for these."""
    return {
        "checks_passed": 0,
        "checks_failed": 0,
        "checks_off": 0,
        "checks_ignored": 0,
        "checks_could_not_look": 0,
        "checks_nothing_to_look_at": 0,
        "findings_ignored": 0,
    } | counts


class _NoRepairs:
    """Repair manager that sets up no repairs."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


class _NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms.

    The subscription follows the happiness, whatever it is made of.
    """
    _ = skip_dependency_setup

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)

    async def _async_set_up() -> MockConfigEntry:
        # With dependencies skipped, the websocket API would find no web
        # server.
        assert await async_setup_component(hass, "http", {})
        await hass.async_block_till_done()

        entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        return entry

    return _async_set_up


def _happiness(**readings: Reading) -> Happiness:
    """Return the happiness with a home where every check passes but these."""
    home = {check.key: PASSED for check in CHECKS}
    home[HOME_ASSISTANT_AGE] = age_reading(0)

    return measure_happiness(home | readings)


async def _send(hass: HomeAssistant, happiness: Happiness) -> None:
    """Send a new happiness, the way the gathering does."""
    async_dispatcher_send(hass, SIGNAL_HAPPINESS_CHANGED, happiness)
    await hass.async_block_till_done()


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way.

    A ping goes after it, answered in order: an event that never comes
    fails the test on the pong, instead of waiting for it forever. A timeout
    would never run out with time frozen.
    """
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def _nothing_sent(client: MockHAClientWebSocket) -> bool:
    """Return whether nothing was sent since the last message read.

    A ping is answered in order, so a pong that comes first means nothing
    else was on its way.
    """
    await client.send_json_auto_id({"type": "ping"})
    return (await client.receive_json())["type"] == "pong"


async def test_no_word_yet_is_sent_as_none(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the first event says there is no word yet, rather than nothing.

    Right after a start the home has not settled, so there is no happiness.
    A frontend that waits for one before it shows anything shows nothing.
    """
    await set_up_spook()
    assert async_get_happiness(hass) is None

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)

    assert await _next_event(client, msg_id) == {"happiness": None}


async def test_the_first_event_is_the_happiness_there_is(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a frontend that comes later starts from what Spook gathered.

    The real gathering, once the home settled, not one sent by hand: the
    first event comes from asking, not from a signal.
    """
    await set_up_spook()
    for _ in range(10):
        await pass_time(hass, freezer, timedelta(seconds=15))
    happiness = async_get_happiness(hass)
    assert happiness is not None, "the home never settled"

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)

    event = await _next_event(client, msg_id)
    assert event["happiness"]["number"] == happiness.number
    assert event["happiness"]["mood"] == happiness.mood
    assert set(event["happiness"]["checks"]) == {check.key for check in CHECKS}


async def test_a_new_happiness_is_sent(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test every new happiness is sent, in full."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"happiness": None}

    await _send(hass, _happiness())
    first = (await _next_event(client, msg_id))["happiness"]
    assert first["number"] == HAPPIEST
    assert first["mood"] == "over_the_moon"

    await _send(hass, _happiness(low_disk_space=FAILED))
    second = (await _next_event(client, msg_id))["happiness"]
    assert second["number"] == CAP_NOT_OKAY
    assert second["cap"] == {"value": 74, "check": "low_disk_space"}
    assert set(second["checks"]) == {check.key for check in CHECKS}


async def test_the_whole_shape(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test every key of an event, worked out by the real model.

    Low disk space fails and caps the number at 74. Home Assistant is three
    months behind, which keeps 70 percent of its weight. An integration
    missing is ignored with two findings, the off-site backup is switched
    off, and Docker could not be looked at. An unused blueprint is noticed,
    which costs nothing.
    """
    await set_up_spook()
    happiness = _happiness(
        home_assistant_age=age_reading(3),
        low_disk_space=FAILED,
        integration_missing=Reading(CheckState.IGNORED, findings_ignored=2),
        backup_leaves_machine=Reading(CheckState.OFF),
        docker_exposed=Reading(CheckState.COULD_NOT_LOOK),
        unused_blueprints=FAILED,
    )
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await _send(hass, happiness)
    event = await _next_event(client, msg_id)

    assert set(event) == {"happiness"}
    shown = event["happiness"]
    checks = shown.pop("checks")
    assert shown == {
        "model_version": MODEL_VERSION,
        "number": 74,
        "total": 94,
        "mood": "uneasy",
        "cap": {"value": 74, "check": "low_disk_space"},
        "counts": _counts(
            checks_passed=89,
            checks_failed=2,
            checks_off=1,
            checks_ignored=1,
            checks_could_not_look=1,
            findings_ignored=2,
        ),
        "noticed": ["unused_blueprints"],
        "lenses": {
            "configuration": {
                "score": 100,
                "counts": _counts(checks_passed=63),
                "failing": [],
                "noticed": ["unused_blueprints"],
                "parts": {"automations": 100, "dashboards": 100, "helpers": 100},
            },
            "reliable": {
                "score": 100,
                "counts": _counts(
                    checks_passed=7, checks_ignored=1, findings_ignored=2
                ),
                "failing": [],
                "noticed": [],
                "parts": {},
            },
            "up_to_date": {
                "score": 88,
                "counts": _counts(checks_passed=4, checks_failed=1),
                "failing": ["home_assistant_age"],
                "noticed": [],
                "parts": {},
            },
            "recoverable": {
                "score": 100,
                "counts": _counts(checks_passed=3, checks_off=1),
                "failing": [],
                "noticed": [],
                "parts": {},
            },
            "secure": {
                "score": 100,
                "counts": _counts(checks_passed=4, checks_could_not_look=1),
                "failing": [],
                "noticed": [],
                "parts": {},
            },
            "system": {
                "score": 81,
                "counts": _counts(checks_passed=8, checks_failed=1),
                "failing": ["low_disk_space"],
                "noticed": [],
                "parts": {},
            },
        },
    }

    # Every check, in catalogue order, with the same keys.
    assert list(checks) == [check.key for check in CHECKS]
    for key, check in checks.items():
        assert set(check) == CHECK_KEYS, key

    # One of each kind, in full: the others only differ in their values.
    expected = {
        "home_assistant_age": {
            "lens": "up_to_date",
            "part": None,
            "weight": 5,
            "noticed": False,
            "spook_rule": False,
            "cap": None,
            "state": "failed",
            "credit": 0.7,
            "findings_ignored": 0,
            "gain": 0,
        },
        "low_disk_space": {
            "lens": "system",
            "part": None,
            "weight": 5,
            "noticed": False,
            "spook_rule": False,
            "cap": 74,
            "state": "failed",
            "credit": 0,
            "findings_ignored": 0,
            "gain": 24,
        },
        "integration_missing": {
            "lens": "reliable",
            "part": None,
            "weight": 3,
            "noticed": False,
            "spook_rule": False,
            "cap": None,
            "state": "ignored",
            "credit": None,
            "findings_ignored": 2,
            "gain": None,
        },
        "backup_leaves_machine": {
            "lens": "recoverable",
            "part": None,
            "weight": 1,
            "noticed": False,
            "spook_rule": False,
            "cap": None,
            "state": "off",
            "credit": None,
            "findings_ignored": 0,
            "gain": None,
        },
        "docker_exposed": {
            "lens": "secure",
            "part": None,
            "weight": 5,
            "noticed": False,
            "spook_rule": False,
            "cap": 74,
            "state": "could_not_look",
            "credit": None,
            "findings_ignored": 0,
            "gain": None,
        },
        "unused_blueprints": {
            "lens": "configuration",
            "part": "automations",
            "weight": 0,
            "noticed": True,
            "spook_rule": True,
            "cap": None,
            "state": "failed",
            "credit": 0,
            "findings_ignored": 0,
            "gain": None,
        },
        "automation_unknown_entity_references": {
            "lens": "configuration",
            "part": "automations",
            "weight": 3,
            "noticed": False,
            "spook_rule": True,
            "cap": None,
            "state": "passed",
            "credit": 1,
            "findings_ignored": 0,
            "gain": None,
        },
    }
    for key, check in expected.items():
        assert checks[key] == check, key


async def test_the_names_are_the_ones_of_the_model(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test every lens and part of the model is in an event, by its value.

    A lens or a part added to the model shows up in the frontend's union
    too, or this tells which one is missing.
    """
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await _send(hass, _happiness())
    shown = (await _next_event(client, msg_id))["happiness"]

    assert list(shown["lenses"]) == [lens.value for lens in Lens]
    for lens in shown["lenses"].values():
        assert set(lens) == LENS_KEYS
    assert list(shown["lenses"]["configuration"]["parts"]) == [
        part.value for part in Part
    ]


async def test_unsubscribing_stops_the_events(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a frontend that let go hears nothing more."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await client.send_json_auto_id(
        {"type": "unsubscribe_events", "subscription": msg_id}
    )
    assert (await client.receive_json())["success"]

    await _send(hass, _happiness())

    assert await _nothing_sent(client)


async def test_the_happiness_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal.

    The checks tell whether a password leaked or Docker is open to the
    network.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    Set up again, a new subscription works, and the old one hears nothing
    more.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await _next_event(client, msg_id) == {"not_loaded": True}

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    new_id = await _subscribe(client)
    assert await _next_event(client, new_id) == {"happiness": None}

    await _send(hass, _happiness())

    # The next message is the new subscription's: the old one is gone.
    assert (await _next_event(client, new_id))["happiness"]["number"] == HAPPIEST
    assert await _nothing_sent(client)
