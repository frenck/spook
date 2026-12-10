"""Tests for the spook__host_info tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components import usb
from homeassistant.components.hassio import HassioNotReadyError
from homeassistant.components.usb.models import SerialDevice, USBDevice
from homeassistant.const import __version__

from custom_components.spook.system import host as host_tools
from custom_components.spook.ectoplasms.homeassistant.tools import host_info
import pytest
from tests.ectoplasms.hassio.conftest import issue, offered, supervisor_stand_in

if TYPE_CHECKING:
    from collections.abc import Iterator

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__host_info"

# How busy the made-up processor is, and how full its memory.
_CPU_PERCENT = 37.5
_MEMORY_PERCENT = 75.0

# 2026-12-05 12:00 UTC, and the machine booted three days, four hours and
# five minutes before that.
_NOW = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
_BOOTED = datetime(2026, 12, 2, 7, 55, tzinfo=UTC)

_ZIGBEE_BY_ID = "/dev/serial/by-id/usb-Nabu_Casa_ZBT-2_1234-if00"
_ZWAVE_BY_ID = "/dev/serial/by-id/usb-Nabu_Casa_ZWA-2_5678-if00"
_GONE_BY_ID = "/dev/serial/by-id/usb-Nabu_Casa_ZBT-1_9999-if00"


def _temperature(current: float, label: str = "") -> SimpleNamespace:
    """Return one reading of a temperature sensor, as psutil has it."""
    return SimpleNamespace(label=label, current=current, high=None, critical=None)


class _Kernel:
    """What psutil reads from the kernel, made up, the way psutil answers."""

    def __init__(self) -> None:
        """Start with a machine that has everything to tell."""
        self.temperatures: dict[str, list[SimpleNamespace]] = {
            "acpitz": [_temperature(80.0)],
            "nvme": [_temperature(75.0, "Composite")],
            "coretemp": [
                _temperature(48.0, "Package id 0"),
                _temperature(52.5, "Core 1"),
            ],
        }
        self.cpu_intervals: list[float | None] = []

    def cpu_percent(self, interval: float | None = None) -> float:
        """Return 0.0 for a first call without an interval, as psutil does."""
        self.cpu_intervals.append(interval)
        return _CPU_PERCENT if interval else 0.0

    def sensors_temperatures(self) -> dict[str, list[SimpleNamespace]]:
        """Return the temperature sensors."""
        return self.temperatures


@pytest.fixture
def kernel(freezer: FrozenDateTimeFactory) -> Iterator[_Kernel]:
    """Return the kernel stand-in, swapped in for psutil, at a fixed time."""
    freezer.move_to(_NOW)
    stand_in = _Kernel()
    gibi = 1024**3
    psutil = host_tools.psutil
    with (
        patch.object(psutil, "boot_time", return_value=_BOOTED.timestamp()),
        patch.object(
            psutil,
            "virtual_memory",
            return_value=SimpleNamespace(
                total=4 * gibi, available=1 * gibi, percent=75.0
            ),
        ),
        patch.object(psutil, "cpu_percent", side_effect=stand_in.cpu_percent),
        patch.object(psutil, "cpu_count", return_value=4),
        patch.object(psutil, "getloadavg", return_value=(0.5, 0.25, 0.1)),
        patch.object(
            psutil,
            "sensors_temperatures",
            side_effect=stand_in.sensors_temperatures,
            create=True,
        ),
        patch.object(
            psutil,
            "disk_usage",
            return_value=SimpleNamespace(
                total=64 * gibi, used=16 * gibi, free=48 * gibi, percent=25.0
            ),
        ),
    ):
        yield stand_in


@pytest.fixture
def supervisor(hass: HomeAssistant) -> Iterator[Supervisor]:
    """Return the Supervisor stand-in of the app tools' tests."""
    with supervisor_stand_in(hass) as stand_in:
        yield stand_in


@pytest.fixture
def serial_ports(hass: HomeAssistant) -> Iterator[None]:
    """Return a Zigbee stick, a Z-Wave stick and a built-in port, USB loaded."""
    hass.config.components.add(usb.DOMAIN)
    ports = [
        SerialDevice(
            device="/dev/ttyS0",
            serial_number=None,
            manufacturer=None,
            description=None,
        ),
        USBDevice(
            device=_ZWAVE_BY_ID,
            resolved_device="/dev/ttyACM0",
            vid="303A",
            pid="4001",
            serial_number="5678",
            manufacturer="Nabu Casa",
            description="ZWA-2",
        ),
        USBDevice(
            device=_ZIGBEE_BY_ID,
            resolved_device="/dev/ttyACM1",
            vid="303A",
            pid="831A",
            serial_number="1234",
            manufacturer="Nabu Casa",
            description="ZBT-2",
        ),
    ]
    with patch.object(usb, "async_scan_serial_ports", AsyncMock(return_value=ports)):
        yield


@pytest.mark.usefixtures("kernel")
async def test_offered_without_supervisor(hass: HomeAssistant) -> None:
    """Test the tool is handed out without the Supervisor integration."""
    assert _NAME in offered(hass)


@pytest.mark.usefixtures("kernel")
async def test_without_supervisor(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the machine is read from the kernel, the Supervisor's parts null."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data

    assert data["uptime"] == {
        "booted_at": "2026-12-02T07:55:00+00:00",
        "up_seconds": 3 * 86400 + 4 * 3600 + 5 * 60,
        "up_for": "3 days, 4 hours",
    }
    assert data["memory"] == {
        "total_mb": 4096.0,
        "used_mb": 3072.0,
        "free_mb": 1024.0,
        "used_percent": 75.0,
    }
    assert data["cpu"] == {
        "used_percent": 37.5,
        "measured_over_seconds": 0.5,
        "cores": 4,
        "load_average": [0.5, 0.25, 0.1],
    }
    # The hottest reading of the processor, not of the board or the disk.
    assert data["cpu_temperature"] == {
        "celsius": 52.5,
        "sensor": "coretemp",
        "label": "Core 1",
    }
    assert data["disk"] == {
        "total_gb": 64.0,
        "used_gb": 16.0,
        "free_gb": 48.0,
        "used_percent": 25.0,
        "measured_at": hass.config.config_dir,
    }
    assert data["machine"]["kernel"]
    assert data["machine"]["board"] is None

    for section in (
        "operating_system",
        "network",
        "network_storage",
        "supervisor",
        "health",
    ):
        assert data[section] is None
        assert "without the Supervisor" in data["not_known"][section]
    assert data["home_assistant"] == {"version": __version__}

    # Without the USB integration, the ports are not known, and said so.
    assert data["serial_ports"] is None
    assert "USB integration" in data["not_known"]["serial_ports"]
    assert "memory" not in data["not_known"]


@pytest.mark.usefixtures("kernel", "supervisor")
async def test_without_the_supervisor_library(
    hass_admin_user: MockUser, call: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an installation without the Supervisor's client library.

    The tool loads all the same, and tells what the kernel knows.
    """
    monkeypatch.setattr(host_info, "async_supervisor_sections", None)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["health"] is None
    assert result.data["not_known"]["health"] == host_tools.WITHOUT_SUPERVISOR
    assert result.data["memory"]["used_percent"] == _MEMORY_PERCENT


async def test_cpu_is_measured(
    hass_admin_user: MockUser, call: CallTool, kernel: _Kernel
) -> None:
    """Test the processor is watched for a moment, never read on a first call.

    Without an interval psutil answers 0.0 the first time, which reads as
    an idle machine.
    """
    result = await call(_NAME, hass_admin_user)

    assert result.data["cpu"]["used_percent"] == _CPU_PERCENT
    assert kernel.cpu_intervals == [host_tools.CPU_SAMPLE_SECONDS]
    assert host_tools.CPU_SAMPLE_SECONDS > 0


async def test_no_temperature_sensor(
    hass_admin_user: MockUser, call: CallTool, kernel: _Kernel
) -> None:
    """Test a machine without a processor sensor says so, board sensors aside."""
    kernel.temperatures = {"acpitz": [_temperature(40.0)]}

    result = await call(_NAME, hass_admin_user)

    assert result.data["cpu_temperature"] is None
    assert "no processor temperature" in result.data["not_known"]["cpu_temperature"]


@pytest.mark.usefixtures("kernel")
async def test_no_temperatures_at_all(
    hass_admin_user: MockUser, call: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an operating system psutil reads no temperatures on."""
    monkeypatch.delattr(host_tools.psutil, "sensors_temperatures")

    result = await call(_NAME, hass_admin_user)

    assert result.data["cpu_temperature"] is None
    assert "does not tell" in result.data["not_known"]["cpu_temperature"]


@pytest.mark.usefixtures("kernel", "serial_ports")
async def test_serial_ports(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the serial ports, their stable path first, and what uses them."""
    zha = MockConfigEntry(
        domain="zha",
        title="Zigbee",
        data={"device": {"path": _ZIGBEE_BY_ID}, "radio_type": "ezsp"},
    )
    zha.add_to_hass(hass)
    # Z-Wave JS through the app only knows where the app listens.
    MockConfigEntry(
        domain="zwave_js",
        title="Z-Wave",
        data={"url": "ws://core-zwave-js:3000", "use_addon": True},
    ).add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)

    ports = result.data["serial_ports"]
    assert "serial_ports" not in result.data.get("not_known", {})
    # USB sticks first, by the device they are now, the built-in port last.
    zwave, zigbee, builtin = ports
    assert next(iter(zigbee)) == "by_id_path"
    assert zigbee == {
        "by_id_path": _ZIGBEE_BY_ID,
        "device": "/dev/ttyACM1",
        "found": True,
        "vid": "303A",
        "pid": "831A",
        "serial_number": "1234",
        "manufacturer": "Nabu Casa",
        "description": "ZBT-2",
        "used_by": [
            {
                "kind": "config_entry",
                "title": "Zigbee",
                "integration": "zha",
                "config_entry_id": zha.entry_id,
                "app": None,
                "active": False,
            }
        ],
    }
    assert zwave["by_id_path"] == _ZWAVE_BY_ID
    assert zwave["device"] == "/dev/ttyACM0"
    assert zwave["used_by"] == []
    # A port without a by-id link has no stable path to give.
    assert builtin["by_id_path"] is None
    assert builtin["device"] == "/dev/ttyS0"
    assert builtin["vid"] is None


@pytest.mark.usefixtures("kernel", "serial_ports")
async def test_serial_port_set_up_but_not_plugged_in(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a port an integration uses that the scan did not find comes first."""
    zha = MockConfigEntry(
        domain="zha",
        title="Zigbee",
        data={"device": {"path": _GONE_BY_ID}, "radio_type": "ezsp"},
    )
    zha.add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)

    gone, *found = result.data["serial_ports"]
    assert gone == {
        "by_id_path": _GONE_BY_ID,
        "device": _GONE_BY_ID,
        "found": False,
        "vid": None,
        "pid": None,
        "serial_number": None,
        "manufacturer": None,
        "description": None,
        "used_by": [
            {
                "kind": "config_entry",
                "title": "Zigbee",
                "integration": "zha",
                "config_entry_id": zha.entry_id,
                "app": None,
                "active": False,
            }
        ],
    }
    assert [port["found"] for port in found] == [True, True, True]


@pytest.mark.usefixtures("kernel", "serial_ports")
async def test_network_radio_is_found(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a radio on the network is found while set up, never in a scan."""
    MockConfigEntry(
        domain="zha",
        title="Zigbee",
        data={"device": {"path": "socket://192.168.1.20:6638"}, "radio_type": "ezsp"},
    ).add_to_hass(hass)

    result = await call(_NAME, hass_admin_user)

    network = next(
        port
        for port in result.data["serial_ports"]
        if port["device"] == "socket://192.168.1.20:6638"
    )
    assert network["found"] is True
    assert network["by_id_path"] is None


@pytest.mark.usefixtures("kernel")
async def test_serial_scan_fails(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a scan that fails is said to have failed, not passed off as none."""
    hass.config.components.add(usb.DOMAIN)
    with patch.object(
        usb, "async_scan_serial_ports", AsyncMock(side_effect=OSError("busy"))
    ):
        result = await call(_NAME, hass_admin_user)

    assert result.data["serial_ports"] is None
    assert "busy" in result.data["not_known"]["serial_ports"]


@pytest.mark.usefixtures("kernel")
async def test_kernel_fails_for_one_part(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a part the kernel does not tell is said so, the rest still read."""
    with patch.object(
        host_tools.psutil, "virtual_memory", side_effect=OSError("no meminfo")
    ):
        result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data["memory"] is None
    assert "no meminfo" in result.data["not_known"]["memory"]
    assert result.data["cpu"]["used_percent"] == _CPU_PERCENT


@pytest.mark.usefixtures("supervisor", "kernel")
async def test_home_assistant_os(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test the machine, its OS and boot slots, disk, network and versions."""
    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["machine"]["board"] == "green"
    assert data["machine"]["arch"] == "aarch64"
    assert data["machine"]["kernel"] == "6.12.40-haos"
    # An empty virtualization is no virtualization.
    assert data["machine"]["virtualization"] is None

    os = data["operating_system"]
    assert os["home_assistant_os"] is True
    assert os["version"] == "17.0"
    assert os["latest_version"] == "17.1"
    assert os["update_available"] is True
    assert os["booted_from"] == "B"
    assert os["boot_slots"] == [
        {"slot": "A", "booted": False, "version": "16.3", "status": "good"},
        {"slot": "B", "booted": True, "version": "17.0", "status": "good"},
    ]

    # The Supervisor's data disk, not the disk the config is on.
    assert data["disk"] == {
        "total_gb": 30.0,
        "used_gb": 9.5,
        "free_gb": 20.5,
        "used_percent": 31.7,
        "lifetime_used_percent": 10.0,
    }

    network = data["network"]
    assert network["host_internet"] is True
    # The primary interface comes first.
    primary, wifi = network["interfaces"]
    assert primary["interface"] == "end0"
    assert primary["primary"] is True
    assert primary["type"] == "ethernet"
    assert primary["ipv4"]["addresses"] == ["192.168.1.10/24"]
    assert primary["ipv4"]["gateway"] == "192.168.1.1"
    assert "wifi" not in primary
    assert wifi["type"] == "wireless"
    assert wifi["connected"] is False
    assert wifi["wifi"] == {"ssid": "Ghosts", "signal": 60}

    storage = data["network_storage"]
    assert storage["default_backup_location"] == "nas"
    assert storage["mounts"] == [
        {
            "name": "nas",
            "type": "cifs",
            "usage": "backup",
            "server": "nas.local",
            "share": "backups",
            "path": None,
            "state": "failed",
            "read_only": False,
        }
    ]

    assert data["supervisor"]["version"] == "2026.12.0"
    assert data["supervisor"]["update_available"] is True
    assert data["home_assistant"]["version"] == "2026.12.0"
    assert data["home_assistant"]["update_available"] is False

    assert data["health"]["healthy"] is True
    assert data["health"]["supported"] is True
    assert data["health"]["issues"] == 0
    assert "note" not in data["health"]

    # What the kernel tells is there too.
    assert data["memory"]["used_percent"] == _MEMORY_PERCENT
    assert "operating_system" not in data.get("not_known", {})


@pytest.mark.usefixtures("kernel")
async def test_uptime_from_supervisor(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the Supervisor's boot time wins, in microseconds as it counts."""
    booted = datetime(2026, 12, 5, 11, 0, 30, tzinfo=UTC)
    supervisor.system["host"]["boot_timestamp"] = int(booted.timestamp() * 1_000_000)

    result = await call(_NAME, hass_admin_user)

    assert result.data["uptime"] == {
        "booted_at": "2026-12-05T11:00:30+00:00",
        "up_seconds": 3570,
        "up_for": "59 minutes",
    }


@pytest.mark.usefixtures("kernel")
async def test_other_operating_system(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test a system without Home Assistant OS is not asked about it."""
    supervisor.system["root"]["features"] = ["reboot", "shutdown"]

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["operating_system"]["home_assistant_os"] is False
    assert "note" in data["operating_system"]
    assert data["machine"]["board"] is None
    # Not managed by the Supervisor on this host, so not asked.
    assert data["network"] is None
    assert data["network_storage"] is None
    assert "does not manage the network" in data["not_known"]["network"]


@pytest.mark.usefixtures("kernel")
async def test_unhealthy(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test the health points at the tool that explains it."""
    supervisor.system["supervisor"]["healthy"] = False
    supervisor.unhealthy = ["docker"]
    supervisor.issues = [
        issue("free_space", "0123456789abcdef0123456789abcdef", "system")
    ]

    result = await call(_NAME, hass_admin_user)

    health = result.data["health"]
    assert health["healthy"] is False
    assert health["unhealthy_reasons"] == ["docker"]
    assert health["issues"] == 1
    assert "spook__system_issues" in health["note"]


@pytest.mark.usefixtures("kernel")
async def test_supervisor_down(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test a Supervisor that does not answer is said so, the rest still read."""
    supervisor.down = True

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    assert data["health"] is None
    assert "did not answer: Supervisor is restarting" in data["not_known"]["health"]
    # The disk the config is on, when the Supervisor does not tell its own.
    assert data["disk"]["measured_at"] == hass.config.config_dir
    assert data["memory"]["used_percent"] == _MEMORY_PERCENT


@pytest.mark.usefixtures("kernel")
async def test_admins_only(hass_read_only_user: MockUser, call: CallTool) -> None:
    """Test a user who is not an administrator is refused."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error


def test_up_for_in_words(freezer: FrozenDateTimeFactory) -> None:
    """Test a machine that just booted reads as people say it."""
    freezer.move_to(_NOW)

    assert host_tools.uptime(_NOW)["up_for"] == "less than a minute"


async def test_uptime_words(freezer: FrozenDateTimeFactory) -> None:
    """Test one of a unit is not plural."""
    freezer.move_to(_NOW)
    booted = datetime(2026, 12, 4, 10, 59, tzinfo=UTC)

    assert host_tools.uptime(booted)["up_for"] == "1 day, 1 hour"


def _apps_info(**apps: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return apps the way Home Assistant's Supervisor integration keeps them."""
    return {
        slug: {
            "name": slug,
            "state": "started",
            "options": {},
            "uart": False,
            "usb": False,
            "full_access": False,
            "devices": [],
        }
        | info
        for slug, info in apps.items()
    }


@pytest.mark.usefixtures("kernel", "serial_ports", "supervisor")
async def test_an_app_that_picks_its_port_itself(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a port no one names, that a running app can reach, is no unused port.

    Like Z-Wave JS UI: it picks its port in its own settings, so its options
    name none, and Home Assistant attributes it nothing.
    """
    zha = MockConfigEntry(
        domain="zha",
        title="Zigbee",
        data={"device": {"path": _ZIGBEE_BY_ID}, "radio_type": "ezsp"},
    )
    zha.add_to_hass(hass)
    apps = _apps_info(
        a0d7b954_zwavejs2mqtt={"name": "Z-Wave JS UI", "uart": True, "usb": True},
        # Only USB devices: a port built into the board is out of reach.
        a0d7b954_usbonly={"name": "USB only", "usb": True},
        # Names its port in its options: Home Assistant counts that one.
        core_zwave_js={
            "name": "Z-Wave JS",
            "uart": True,
            "options": {"device": "/dev/ttyACM9"},
        },
        core_stopped={"name": "Stopped", "uart": True, "state": "stopped"},
        core_mapped={"name": "Mapped", "devices": [_ZWAVE_BY_ID]},
        core_nothing={"name": "Nothing"},
    )

    with patch("homeassistant.components.hassio.get_addons_info", return_value=apps):
        result = await call(_NAME, hass_admin_user)

    zwave, zigbee, builtin = result.data["serial_ports"]

    assert zwave["used_by"] is None
    assert "Z-Wave JS UI" in zwave["used_by_unknown"]
    assert "not known" in zwave["used_by_unknown"]
    assert zwave["may_be_used_by"] == [
        {
            "app": "core_mapped",
            "title": "Mapped",
            "active": True,
            "can_reach": [],
            "mapped": True,
        },
        {
            "app": "a0d7b954_zwavejs2mqtt",
            "title": "Z-Wave JS UI",
            "active": True,
            "can_reach": ["uart", "usb"],
            "mapped": False,
        },
        {
            "app": "a0d7b954_usbonly",
            "title": "USB only",
            "active": True,
            "can_reach": ["usb"],
            "mapped": False,
        },
    ]

    # A port an integration names keeps its users, and no maybe.
    assert zigbee["used_by"][0]["integration"] == "zha"
    assert "may_be_used_by" not in zigbee

    assert [app["app"] for app in builtin["may_be_used_by"]] == [
        "a0d7b954_zwavejs2mqtt"
    ]


@pytest.mark.usefixtures("kernel", "serial_ports", "supervisor")
async def test_apps_not_read_yet_is_not_unused(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test apps Home Assistant has not read yet make a free port unknown."""
    with patch(
        "homeassistant.components.hassio.get_addons_info",
        side_effect=HassioNotReadyError,
    ):
        result = await call(_NAME, hass_admin_user)

    for port in result.data["serial_ports"]:
        assert port["used_by"] is None
        assert "not read the apps yet" in port["used_by_unknown"]


@pytest.mark.usefixtures("kernel", "serial_ports", "supervisor")
async def test_no_app_can_reach_a_port(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a port no running app can reach stays without users."""
    apps = _apps_info(core_nothing={"name": "Nothing"})

    with patch("homeassistant.components.hassio.get_addons_info", return_value=apps):
        result = await call(_NAME, hass_admin_user)

    for port in result.data["serial_ports"]:
        assert port["used_by"] == []
        assert "used_by_unknown" not in port


@pytest.mark.usefixtures("kernel")
async def test_network_adapters(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test the adapters Home Assistant listens on, enabled and default first."""
    hass.config.components.add("network")
    adapters = [
        {
            "name": "vlan20",
            "index": 3,
            "enabled": False,
            "auto": False,
            "default": False,
            "ipv4": [{"address": "10.20.0.5", "network_prefix": 24}],
            "ipv6": [],
        },
        {
            "name": "end0",
            "index": 2,
            "enabled": True,
            "auto": True,
            "default": True,
            "ipv4": [{"address": "192.168.1.10", "network_prefix": 24}],
            "ipv6": [
                {
                    "address": "fe80::1",
                    "network_prefix": 64,
                    "flowinfo": 0,
                    "scope_id": 2,
                }
            ],
        },
    ]

    with patch(
        "homeassistant.components.network.async_get_adapters",
        AsyncMock(return_value=adapters),
    ):
        result = await call(_NAME, hass_admin_user)

    assert result.data["network_adapters"] == {
        "only_default_enabled": True,
        "adapters": [
            {
                "name": "end0",
                "enabled": True,
                "default": True,
                "auto": True,
                "ipv4": ["192.168.1.10/24"],
                "ipv6": ["fe80::1/64"],
            },
            {
                "name": "vlan20",
                "enabled": False,
                "default": False,
                "auto": False,
                "ipv4": ["10.20.0.5/24"],
                "ipv6": [],
            },
        ],
    }
    assert "network_adapters" not in result.data.get("not_known", {})


@pytest.mark.usefixtures("kernel")
async def test_network_adapters_not_known(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test adapters without the network integration are null, with why."""
    result = await call(_NAME, hass_admin_user)

    assert result.data["network_adapters"] is None
    assert "network integration" in result.data["not_known"]["network_adapters"]
