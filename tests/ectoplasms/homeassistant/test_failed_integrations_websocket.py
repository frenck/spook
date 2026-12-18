"""Tests for spook/failed_integrations/subscribe.

Each pins what Home Assistant does with a config entry, not only what the
subscription sends for it: the states a disabled entry, a retry, a reload
and a restart go through, and the issue a login asked for raises.
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
)
from homeassistant.core import CoreState
from homeassistant.exceptions import (
    ConfigEntryAuthFailed,
    ConfigEntryError,
    ConfigEntryNotReady,
)
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    mock_integration,
)

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY,
    STORAGE_VERSION,
)
from custom_components.spook.repairs import RepairSetupState
from custom_components.spook.base.settings import (
    FAILED_INTEGRATIONS_AFTER_MINUTES,
    async_get_settings,
)

from ...happiness.happiness_helpers import pass_time

from ...flaky_integration import mock_flaky_integration

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

COMMAND = "spook/failed_integrations/subscribe"

# An integration that sets up the way the test tells it to.
FLAKY = "flaky"

RETRYING = "integration_retrying"

QUARTER = timedelta(minutes=15)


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


class _Flaky:
    """How the flaky integration sets up, and how often it tried."""

    def __init__(self) -> None:
        """Start out not ready."""
        self.fails_with: Exception | None = ConfigEntryNotReady("Not there yet")
        self.unload_fails_with: Exception | None = None
        self.attempts = 0

    async def async_setup_entry(self, _: HomeAssistant, __: ConfigEntry) -> None:
        """Set up, or fail the way it is told to."""
        self.attempts += 1
        if self.fails_with is not None:
            raise self.fails_with

    async def async_unload_entry(self, _: HomeAssistant, __: ConfigEntry) -> None:
        """Unload, or fail the way it is told to."""
        if self.unload_fails_with is not None:
            raise self.unload_fails_with


@pytest.fixture(name="flaky")
def fixture_flaky(hass: HomeAssistant) -> Iterator[_Flaky]:
    """Provide an integration that sets up the way the test says."""
    behaviour = _Flaky()
    with mock_flaky_integration(hass, FLAKY, behaviour):
        yield behaviour


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms.

    The subscription reads the config entries and the timers of Spook's
    happiness, and nothing else of Spook.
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

    async def _async_set_up(*, running: bool = True) -> MockConfigEntry:
        # With dependencies skipped, the websocket API would find no web
        # server.
        assert await async_setup_component(hass, "http", {})
        await hass.async_block_till_done()

        if running:
            hass.set_state(CoreState.running)

        entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        return entry

    return _async_set_up


async def _flaky_entry(hass: HomeAssistant, **kwargs: Any) -> MockConfigEntry:
    """Add an entry of the flaky integration, and set it up."""
    entry = MockConfigEntry(domain=FLAKY, title="Bridge", **kwargs)
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription."""
    message = await client.receive_json()

    assert message["id"] == msg_id
    assert message["type"] == "event"
    return message["event"]


async def _nothing_sent(client: MockHAClientWebSocket) -> bool:
    """Return whether nothing was sent since the last message read.

    A ping is answered in order, so a pong that comes first means nothing
    else was on its way. A timeout would never run out with time frozen.
    """
    await client.send_json_auto_id({"type": "ping"})
    return (await client.receive_json())["type"] == "pong"


def _entries(event: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return the entries of an event, by entry ID."""
    return {row["entry_id"]: row for row in event["entries"]}


async def test_a_retry_shows_after_a_quarter_of_an_hour(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a retry shorter than the wait is not shown, and longer is.

    The premise: Home Assistant tries again by itself, several times in a
    quarter of an hour. One that loads in that time never showed.
    """
    await set_up_spook()
    started = dt_util.utcnow()
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.SETUP_RETRY

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, timedelta(minutes=14))
    assert flaky.attempts > 1, "Home Assistant did not try again"
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert await _nothing_sent(client)

    await pass_time(hass, freezer, timedelta(minutes=1))
    assert _entries(await _next_event(client, msg_id)) == {
        entry.entry_id: {
            "entry_id": entry.entry_id,
            "domain": FLAKY,
            "title": "Bridge",
            "only_entry": True,
            "state": "setup_retry",
            "reason": "Not there yet",
            "error_reason_translation_domain": None,
            "error_reason_translation_key": None,
            "error_reason_translation_placeholders": None,
            "since": started.isoformat(),
            "trying": False,
        }
    }


async def test_a_retry_that_loads_in_time_never_shows(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a device slow to answer, which loads a minute later, is not shown.

    And its timer is gone: when it retries again tomorrow, it waits again.
    """
    await set_up_spook()
    entry = await _flaky_entry(hass)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    flaky.fails_with = None
    await pass_time(hass, freezer, timedelta(minutes=1))
    assert entry.state is ConfigEntryState.LOADED
    assert await _nothing_sent(client)

    # A quarter of an hour since it first retried.
    await pass_time(hass, freezer, timedelta(minutes=14))
    assert await _nothing_sent(client)
    assert (
        hass.data[DATA_HAPPINESS_LASTS].async_first_seen(RETRYING, entry.entry_id)
        is None
    )


@pytest.mark.usefixtures("flaky")
async def test_a_row_stays_while_home_assistant_tries_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test every attempt passes through setting up, and the row stays.

    It says it is trying, instead of going and coming back with every
    attempt.
    """
    await set_up_spook()
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}

    states: list[ConfigEntryState] = []

    async def _setup_entry(_: HomeAssistant, set_up: ConfigEntry) -> None:
        states.append(set_up.state)
        msg = "Still not there"
        raise ConfigEntryNotReady(msg)

    mock_integration(hass, MockModule(FLAKY, async_setup_entry=_setup_entry))

    await pass_time(hass, freezer, timedelta(minutes=10))
    assert states == [ConfigEntryState.SETUP_IN_PROGRESS]

    trying = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert trying["trying"] is True
    back = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert back["trying"] is False
    assert back["reason"] == "Still not there"


async def test_a_setup_error_shows_with_its_reason(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a setup error carries what Home Assistant puts in words."""
    await set_up_spook()
    flaky.fails_with = ConfigEntryError(
        translation_domain=FLAKY,
        translation_key="wrong_firmware",
        translation_placeholders={"version": "1.2"},
    )
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.SETUP_ERROR

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, QUARTER)
    row = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert row["state"] == "setup_error"
    assert row["error_reason_translation_domain"] == FLAKY
    assert row["error_reason_translation_key"] == "wrong_firmware"
    assert row["error_reason_translation_placeholders"] == {"version": "1.2"}


async def test_an_entry_whose_integration_did_not_load_shows(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an entry left not loaded by its integration shows, as not loaded.

    Like a custom integration that raises on import. Home Assistant gives no
    reason, so the card says it did not load.
    """
    await set_up_spook()

    async def async_setup(_: HomeAssistant, __: Any) -> bool:
        """Fail to set up the integration itself."""
        return False

    mock_integration(hass, MockModule("did_not_load", async_setup=async_setup))
    entry = MockConfigEntry(domain="did_not_load")
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.NOT_LOADED

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, QUARTER)
    row = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert row["state"] == "not_loaded"
    assert row["reason"] is None
    assert row["since"] is not None


async def test_a_setup_error_shows_after_the_minutes_somebody_set(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a setup error waits the minutes set, not a quarter of an hour."""
    await set_up_spook()
    async_get_settings(hass).async_set_numbers({FAILED_INTEGRATIONS_AFTER_MINUTES: 30})
    flaky.fails_with = ConfigEntryError("Wrong password")
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.SETUP_ERROR

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, timedelta(minutes=29))
    assert await _nothing_sent(client)

    await pass_time(hass, freezer, timedelta(minutes=1))
    assert entry.entry_id in _entries(await _next_event(client, msg_id))


@pytest.mark.usefixtures("flaky")
async def test_fewer_minutes_set_shows_a_retry_at_once(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a retry that waited longer than the minutes set now shows at once."""
    await set_up_spook()
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.SETUP_RETRY

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, timedelta(minutes=5))
    assert await _nothing_sent(client)

    async_get_settings(hass).async_set_numbers({FAILED_INTEGRATIONS_AFTER_MINUTES: 3})
    await hass.async_block_till_done()

    # Sent on the change itself, before the answer to a ping: no timer that
    # runs out later.
    await client.send_json_auto_id({"type": "ping"})
    assert entry.entry_id in _entries(await _next_event(client, msg_id))
    assert (await client.receive_json())["type"] == "pong"


async def test_more_minutes_set_takes_a_row_off_again(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a row shown goes when the wait set is longer than its age now."""
    await set_up_spook()
    flaky.fails_with = ConfigEntryError("Wrong password")
    entry = await _flaky_entry(hass)

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    await pass_time(hass, freezer, timedelta(minutes=20))
    assert entry.entry_id in _entries(await _next_event(client, msg_id))

    async_get_settings(hass).async_set_numbers({FAILED_INTEGRATIONS_AFTER_MINUTES: 60})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "ping"})
    assert await _next_event(client, msg_id) == {"entries": []}
    assert (await client.receive_json())["type"] == "pong"

    await pass_time(hass, freezer, timedelta(minutes=40))
    assert entry.entry_id in _entries(await _next_event(client, msg_id))


async def test_a_failed_unload_shows_at_once_without_since(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    flaky: _Flaky,
) -> None:
    """Test a failed unload, which only a restart clears, shows right away.

    Spook's happiness keeps no timer for it, so there is no since to tell.
    """
    await set_up_spook()
    flaky.fails_with = None
    entry = await _flaky_entry(hass)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}

    flaky.unload_fails_with = RuntimeError("Stuck")
    assert not await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.FAILED_UNLOAD

    rows = _entries(await _next_event(client, msg_id))
    assert rows[entry.entry_id]["state"] == "failed_unload"
    assert rows[entry.entry_id]["since"] is None


@pytest.mark.parametrize(
    "kwargs",
    [{"disabled_by": ConfigEntryDisabler.USER}, {"source": SOURCE_IGNORE}],
    ids=["disabled", "ignored"],
)
async def test_an_entry_never_set_up_is_not_trouble(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
    kwargs: dict[str, Any],
) -> None:
    """Test a disabled or ignored entry is not loaded, and not shown.

    Home Assistant never tries to set it up.
    """
    await set_up_spook()
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass, **kwargs)

    assert entry.state is ConfigEntryState.NOT_LOADED
    assert flaky.attempts == 0

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}
    await pass_time(hass, freezer, QUARTER)
    assert await _nothing_sent(client)


async def test_disabling_a_shown_entry_takes_it_off(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test disabling an entry in trouble is somebody saying leave it.

    It goes to not loaded, which a shown row would otherwise stay in as
    trying again.
    """
    await set_up_spook()
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}

    await hass.config_entries.async_set_disabled_by(
        entry.entry_id, ConfigEntryDisabler.USER
    )
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    event = await _next_event(client, msg_id)
    while event["entries"]:
        event = await _next_event(client, msg_id)
    assert flaky.attempts > 0


@pytest.mark.usefixtures("flaky")
async def test_a_skipped_entry_is_not_shown(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an entry on Spook's skip list goes, and comes back when taken off.

    The same as Spook's happiness leaves it out. Its timer is kept, so it
    comes back with its age.
    """
    await set_up_spook()
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    since = _entries(await _next_event(client, msg_id))[entry.entry_id]["since"]
    assert since is not None
    settings = async_get_settings(hass)

    settings.async_add_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    assert await _next_event(client, msg_id) == {"entries": []}

    settings.async_remove_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    rows = _entries(await _next_event(client, msg_id))
    assert rows[entry.entry_id]["since"] == since


async def test_a_loaded_entry_is_not_trouble(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test fixing the cause and reloading takes the row away at once."""
    await set_up_spook()
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}

    flaky.fails_with = None
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED

    event = await _next_event(client, msg_id)
    while event["entries"]:
        assert event["entries"][0]["trying"] is True
        event = await _next_event(client, msg_id)


async def test_a_reload_that_retries_keeps_the_row(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a setup error that retries after a reload stays on the card.

    Spook's happiness starts that over as another finding. The row going
    for a quarter of an hour, right after reload was pressed, would read as
    fixed.
    """
    await set_up_spook()
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}

    flaky.fails_with = ConfigEntryNotReady("Not there yet")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    event = await _next_event(client, msg_id)
    while _entries(event)[entry.entry_id]["trying"]:
        event = await _next_event(client, msg_id)
    assert _entries(event)[entry.entry_id]["state"] == "setup_retry"


async def test_a_row_skipped_while_it_retries_is_back_as_it_was(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test a setup error skipped, reloaded into retrying, and taken off shows at once.

    The row it had is kept while it is skipped, so it does not wait a
    quarter of an hour for the retry it turned into.
    """
    await set_up_spook()
    flaky.fails_with = ConfigEntryError("Broken")
    entry = await _flaky_entry(hass)
    await pass_time(hass, freezer, QUARTER)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}
    settings = async_get_settings(hass)

    settings.async_add_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    assert await _next_event(client, msg_id) == {"entries": []}

    flaky.fails_with = ConfigEntryNotReady("Not there yet")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY
    assert await _nothing_sent(client)

    settings.async_remove_exclusion("config_entry", entry.entry_id)
    await hass.async_block_till_done()
    row = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert row["state"] == "setup_retry"


async def test_a_retry_across_a_restart_keeps_its_age(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict[str, Any],
    set_up_spook: Any,
    flaky: _Flaky,
) -> None:
    """Test the age of a retry from before a restart is the one shown.

    Read naively, a retry of three days says a few minutes after a restart.
    The first sighting is what Spook's happiness wrote down.
    """
    three_days_ago = dt_util.utcnow() - timedelta(days=3)
    flaky.fails_with = None
    entry = MockConfigEntry(domain=FLAKY, title="Bridge")
    entry.add_to_hass(hass)
    hass_storage[STORAGE_KEY] = {
        "version": STORAGE_VERSION,
        "key": STORAGE_KEY,
        "data": {RETRYING: {entry.entry_id: three_days_ago.isoformat()}},
    }
    await set_up_spook()

    # Like after a start: the entry was not loaded, and sets up now.
    flaky.fails_with = ConfigEntryNotReady("Not there yet")
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    row = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert row["since"] == three_days_ago.isoformat()


async def test_nothing_while_home_assistant_starts(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    flaky: _Flaky,
) -> None:
    """Test no event at all before Home Assistant has started.

    Every entry is on its way then. A first event saying "none" would be a
    promise too.
    """
    flaky.fails_with = None
    hass.set_state(CoreState.starting)
    await set_up_spook(running=False)
    entry = await _flaky_entry(hass)
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)

    # An entry that changes while Home Assistant starts sends nothing either.
    flaky.unload_fails_with = RuntimeError("Stuck")
    assert not await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.FAILED_UNLOAD
    assert await _nothing_sent(client)

    await hass.async_start()
    await hass.async_block_till_done()
    assert set(_entries(await _next_event(client, msg_id))) == {entry.entry_id}


async def test_a_login_asked_for_is_left_to_the_repairs(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
    flaky: _Flaky,
) -> None:
    """Test an entry that wants a login is in setup error, and not shown.

    Home Assistant raised its repair issue for it, and the repairs card has
    it already.
    """
    await set_up_spook()
    flaky.fails_with = ConfigEntryAuthFailed("Token expired")
    entry = await _flaky_entry(hass)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert any(entry.async_get_active_flows(hass, {"reauth"}))

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}
    await pass_time(hass, freezer, QUARTER)
    assert await _nothing_sent(client)


@pytest.mark.usefixtures("flaky")
async def test_the_title_tells_two_entries_apart(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test an integration with two entries says which one is in trouble."""
    await set_up_spook()
    entry = await _flaky_entry(hass)
    MockConfigEntry(
        domain=FLAKY, title="Other", disabled_by=ConfigEntryDisabler.USER
    ).add_to_hass(hass)
    await pass_time(hass, freezer, QUARTER)

    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    row = _entries(await _next_event(client, msg_id))[entry.entry_id]
    assert row["only_entry"] is False


async def test_open_to_users_without_admin_rights(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights may follow it.

    Home Assistant hands such a user every config entry already: its own
    `config_entries/get` carries no admin check.
    """
    await set_up_spook()
    assert await async_setup_component(hass, "config", {})
    client = await hass_ws_client(hass, hass_read_only_access_token)

    await client.send_json_auto_id({"type": "config_entries/get"})
    answer = await client.receive_json()
    assert answer["success"], answer

    msg_id = await _subscribe(client)
    assert await _next_event(client, msg_id) == {"entries": []}


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends."""
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"not_loaded": True}
