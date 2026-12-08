"""The ESPHome tools: a made-up ESPHome device, and Spook's tools found for it.

ESPHome's own integration needs its library, which Spook's tests do not
install. What Spook reads of it is small: the runtime data on a config
entry, and the API client on that. So that is made up here, shaped like
ESPHome's own: what a device tells about itself, and a client that hands
log messages to whoever subscribes.
"""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field
import sys
from types import ModuleType, SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.helpers.llm import ToolResult

type CallTool = Callable[..., Awaitable[ToolResult]]

ESPHOME = "esphome"
MAC = "AA:BB:CC:DD:EE:01"
HOST = "192.168.1.50"
NAME = "kitchen-sensor"
DASHBOARD_MODULE = "homeassistant.components.esphome.dashboard"
ADDON_SLUG = "5c53de3b_esphome"


@dataclass
class FakeClient:
    """ESPHome's API client, as far as Spook uses it: the logs.

    Every subscribe sends the level to the device, the way the real one
    does. The messages are handed to each listener that is not the one that
    only sets a level, right after it subscribes.
    """

    hass: HomeAssistant
    messages: list[bytes] = field(default_factory=list)
    subscriptions: list[dict[str, Any]] = field(default_factory=list)
    listeners: set[Callable[[Any], None]] = field(default_factory=set)
    fails: Exception | None = None

    def subscribe_logs(
        self,
        on_log: Callable[[Any], None],
        log_level: int | None = None,
        # Positional, as in ESPHome's own client.
        dump_config: bool | None = None,  # noqa: FBT001
    ) -> Callable[[], None]:
        """Take a listener, and send its messages along."""
        if self.fails is not None:
            raise self.fails

        self.subscriptions.append({"log_level": log_level, "dump_config": dump_config})
        self.listeners.add(on_log)
        for message in self.messages:
            self.hass.loop.call_soon(on_log, SimpleNamespace(message=message, level=5))

        @callback
        def _unsubscribe() -> None:
            self.listeners.discard(on_log)

        return _unsubscribe


def device_info(**changes: Any) -> SimpleNamespace:
    """Return what the device tells about itself, as ESPHome's library has it."""
    return SimpleNamespace(
        **{
            "name": NAME,
            "friendly_name": "Kitchen sensor",
            "mac_address": MAC,
            "compilation_time": "Dec  1 2026, 10:00:00",
            "model": "esp32dev",
            "manufacturer": "Espressif",
            "has_deep_sleep": False,
            "esphome_version": "2026.11.2",
            "project_name": "",
            "project_version": "",
            **changes,
        }
    )


@pytest.fixture
async def spook_tools(hass: HomeAssistant) -> None:
    """Find Spook's tools, the way setting Spook up does."""
    assert await async_setup_component(hass, "homeassistant", {})
    hass.config.components.add(DOMAIN)
    hass.config.components.add(ESPHOME)
    await llm_tools.async_setup_spook_tools(hass)


@pytest.fixture
def client(hass: HomeAssistant) -> FakeClient:
    """Return the API client of the device."""
    return FakeClient(hass)


@pytest.fixture
def make_device(
    hass: HomeAssistant, client: FakeClient, spook_tools: None
) -> Iterator[Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]]]:
    """Return what adds an ESPHome device, with the runtime data ESPHome keeps.

    Its entries are put back to not loaded after the test: Home Assistant
    would unload a loaded one with ESPHome's own code, which needs its
    library.
    """
    _ = spook_tools
    made: list[MockConfigEntry] = []

    def _make(
        *,
        state: ConfigEntryState = ConfigEntryState.LOADED,
        available: bool = True,
        options: dict[str, Any] | None = None,
        **info: Any,
    ) -> tuple[MockConfigEntry, dr.DeviceEntry]:
        entry = MockConfigEntry(
            domain=ESPHOME,
            title="Kitchen sensor",
            unique_id=MAC.lower(),
            data={"host": HOST, "device_name": NAME},
            options=options or {},
            state=state,
        )
        entry.add_to_hass(hass)
        made.append(entry)
        device = dr.async_get(hass).async_get_or_create(
            config_entry_id=entry.entry_id,
            connections={(dr.CONNECTION_NETWORK_MAC, MAC.lower())},
            name="Kitchen sensor",
        )
        if state is ConfigEntryState.LOADED:
            entry.runtime_data = SimpleNamespace(
                client=client,
                available=available,
                expected_disconnect=False,
                device_info=device_info(**info),
                main_device_entry_id=device.id,
            )
        return entry, device

    yield _make

    for entry in made:
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.fixture
def dashboard(monkeypatch: pytest.MonkeyPatch) -> Callable[[Any], None]:
    """Return what puts ESPHome's dashboard module in place, with what it returns.

    The real one needs ESPHome's library to import. Without this, it fails
    to import, which the tools say.
    """

    def _put(found: Any) -> None:
        module = ModuleType(DASHBOARD_MODULE)
        module.async_get_dashboard = lambda _hass: found  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, DASHBOARD_MODULE, module)

    return _put


def llm_context(user: MockUser | None) -> LLMContext:
    """Return the context a conversation agent hands a tool."""
    return LLMContext(
        platform="test",
        context=None if user is None else Context(user_id=user.id),
        language="en",
        assistant="conversation",
        device_id=None,
    )


@pytest.fixture
def call(hass: HomeAssistant) -> CallTool:
    """Return what calls one of Spook's tools the way Home Assistant would."""

    async def _call(
        tool_name: str, user: MockUser | None, /, **tool_args: Any
    ) -> ToolResult:
        tools = llm_tools.async_get_spook_tools(hass)
        tool = next(tool for tool in tools if tool.name == tool_name)
        return await tool.async_call(
            hass, ToolInput(tool_name=tool_name, tool_args=tool_args), llm_context(user)
        )

    return _call
