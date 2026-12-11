"""Tests for the spook__esphome_device tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import sys
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr, entity_registry as er
import pytest
from tests.tool_helpers import SPOOK_CREDIT

from custom_components.spook.ectoplasms.esphome import builder

from .conftest import ADDON_SLUG, HOST, MAC, NAME

if TYPE_CHECKING:
    from pathlib import Path
    from collections.abc import Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__esphome_device"

_YAML = """\
esphome:
  name: kitchen-sensor
wifi:
  ssid: !secret wifi_ssid
  password: !secret wifi_password
  ap:
    password: "fallback-hotspot"
api:
  encryption:
    key: "c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0MTI="
"""

_BUILDER_ROW = {
    "name": NAME,
    "configuration": "kitchen.yaml",
    "address": "kitchen-sensor.local",
    "target_platform": "ESP32",
    "current_version": "2026.12.0",
    "deployed_version": "2026.11.2",
    "comment": None,
    "loaded_integrations": ["api", "sensor", "wifi"],
    "path": "/config/esphome/kitchen.yaml",
    "web_port": None,
}


@pytest.fixture
def kitchen_in_builder(dashboard: Callable[[Any], None]) -> None:
    """Put the Device Builder in place, with the kitchen sensor in it."""
    dashboard(SimpleNamespace(addon_slug=ADDON_SLUG, data={NAME: _BUILDER_ROW}))


@pytest.fixture
def esphome_folder(config_dir: Path) -> Path:
    """Return the esphome folder of a Home Assistant configuration of its own."""
    folder = config_dir / "esphome"
    folder.mkdir()
    return folder


type AddUpdate = Callable[..., str]


@pytest.fixture
def add_update(hass: HomeAssistant) -> AddUpdate:
    """Return what adds the firmware update entity ESPHome makes from the Device Builder."""

    def _add(
        entry: MockConfigEntry, device: dr.DeviceEntry, state: str, **attributes: Any
    ) -> str:
        entity = er.async_get(hass).async_get_or_create(
            "update",
            "esphome",
            MAC,
            config_entry=entry,
            device_id=device.id,
            suggested_object_id="kitchen_sensor_firmware",
        )
        hass.states.async_set(entity.entity_id, state, attributes)
        return entity.entity_id

    return _add


@pytest.fixture
def config_dir(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Return a Home Assistant configuration folder of its own, empty."""
    hass.config.config_dir = str(tmp_path)
    return tmp_path


@pytest.mark.usefixtures("kitchen_in_builder")
async def test_one_device_in_depth(
    add_update: AddUpdate,
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    esphome_folder: Path,
) -> None:
    """Version, update, the Device Builder's row and the YAML, secrets kept back."""
    entry, device = make_device(project_name="acme.kitchen", project_version="1.2")
    update_id = add_update(
        entry,
        device,
        "on",
        installed_version="2026.11.2",
        latest_version="2026.12.0",
        in_progress=False,
        release_url="https://esphome.io/changelog/",
    )
    (esphome_folder / "kitchen.yaml").write_text(_YAML)
    (esphome_folder / "secrets.yaml").write_text("wifi_password: hunter2\n")

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert not result.error
    data = result.data
    assert "spook__esphome_logs" in data.pop("next")
    configuration = data.pop("configuration")
    assert data == {
        "entry_id": entry.entry_id,
        "title": "Kitchen sensor",
        "device_id": device.id,
        "host": HOST,
        "available": True,
        "name": NAME,
        "friendly_name": "Kitchen sensor",
        "esphome_version": "2026.11.2",
        "compilation_time": "Dec  1 2026, 10:00:00",
        "project_name": "acme.kitchen",
        "project_version": "1.2",
        "manufacturer": "Espressif",
        "model": "esp32dev",
        "mac_address": MAC,
        "has_deep_sleep": False,
        "updates": [
            {
                "entity_id": update_id,
                "source": "device_builder",
                "update_available": True,
                "installed_version": "2026.11.2",
                "latest_version": "2026.12.0",
                "in_progress": False,
                "release_url": "https://esphome.io/changelog/",
            }
        ],
        "device_builder": {
            "configuration": "kitchen.yaml",
            "address": "kitchen-sensor.local",
            "target_platform": "ESP32",
            "builder_version": "2026.12.0",
            "deployed_version": "2026.11.2",
            "components": ["api", "sensor", "wifi"],
        },
        "credit": SPOOK_CREDIT,
    }

    assert configuration["path"] == str((esphome_folder / "kitchen.yaml").resolve())
    yaml = configuration["yaml"]
    # A reference says which secret, not what it is: kept.
    assert "password: !secret wifi_password" in yaml
    # Written right in the file: not.
    assert "fallback-hotspot" not in yaml
    assert "c2VjcmV0" not in yaml
    assert "hunter2" not in yaml
    assert "  name: kitchen-sensor" in yaml


async def test_finding_the_device_reports_no_deprecation(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test finding the ESPHome entry of a device reads the registry as it is now."""
    _, device = make_device()

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert not result.error
    assert result.data["device_id"] == device.id
    assert "Detected that custom integration" not in caplog.text


async def test_the_list_of_every_device(
    add_update: AddUpdate,
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """Without a device ID: one short row per device, and whether it has an update."""
    entry, device = make_device()
    add_update(
        entry,
        device,
        "off",
        installed_version="2026.11.2",
        latest_version="2026.11.2",
    )

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    assert result.data == {
        "devices": [
            {
                "device_id": device.id,
                "title": "Kitchen sensor",
                "name": NAME,
                "host": HOST,
                "available": True,
                "esphome_version": "2026.11.2",
                "update_available": False,
            }
        ],
        "credit": SPOOK_CREDIT,
    }


async def test_an_update_nobody_can_tell_about_is_none(
    add_update: AddUpdate,
    call: CallTool,
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """An unavailable update entity, or none at all, is not "no update"."""
    entry, device = make_device()

    result = await call(_NAME, hass_admin_user)
    assert result.data["devices"][0]["update_available"] is None

    add_update(entry, device, "unavailable")
    result = await call(_NAME, hass_admin_user)
    assert result.data["devices"][0]["update_available"] is None

    # Off, but without a version to compare: Everything Presence One 1.2.5.
    entity_id = add_update(
        entry, device, "off", installed_version="", latest_version=""
    )
    result = await call(_NAME, hass_admin_user, device_id=device.id)
    assert result.data["updates"] == [
        {
            "entity_id": entity_id,
            "source": "device_builder",
            "update_available": None,
            "update_available_reason": (
                "The update entity knows no latest version, so it cannot tell."
            ),
        }
    ]

    # Disabled by ESPHome itself: said so, not a state of None.
    er.async_get(hass).async_update_entity(
        entity_id, disabled_by=er.RegistryEntryDisabler.INTEGRATION
    )
    result = await call(_NAME, hass_admin_user, device_id=device.id)
    assert result.data["updates"] == [
        {
            "entity_id": entity_id,
            "source": "device_builder",
            "update_available": None,
            "disabled_by": "integration",
        }
    ]


async def test_a_disabled_device_is_not_called_offline(
    call: CallTool,
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
) -> None:
    """A device put aside on purpose is said to be, not sent to check its Wi-Fi."""
    _, device = make_device(available=False)
    dr.async_get(hass).async_update_device(
        device.id, disabled_by=dr.DeviceEntryDisabler.USER
    )

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    assert result.data["disabled_by"] == "user"
    assert result.data["next"].startswith("The device is disabled in Home Assistant")

    # The list says so too.
    result = await call(_NAME, hass_admin_user)
    assert result.data["devices"][0]["disabled_by"] == "user"


async def test_without_a_device_builder(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    dashboard: Callable[[Any], None],
    esphome_folder: Path,
) -> None:
    """No Device Builder: the YAML is looked for by the device's own name."""
    _, device = make_device()
    dashboard(None)
    (esphome_folder / f"{NAME}.yaml").write_text("esphome:\n  name: kitchen\n")

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    data = result.data
    assert data["device_builder"] is None
    assert "does not know of an ESPHome Device Builder" in data["device_builder_reason"]
    assert data["configuration"]["yaml"] == "esphome:\n  name: kitchen"
    assert "configuration_reason" not in data


async def test_when_esphome_cannot_be_imported(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    monkeypatch: pytest.MonkeyPatch,
    esphome_folder: Path,
) -> None:
    """ESPHome's dashboard module failing to import is a reason, not a crash."""
    _ = esphome_folder

    def _no_dashboard(_hass: HomeAssistant) -> None:
        msg = "No module named 'aioesphomeapi'"
        raise ImportError(msg)

    monkeypatch.setitem(
        sys.modules,
        "homeassistant.components.esphome.dashboard",
        SimpleNamespace(async_get_dashboard=_no_dashboard),
    )
    _, device = make_device()

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    data = result.data
    assert data["device_builder"] is None
    assert "aioesphomeapi" in data["device_builder_reason"]
    assert data["configuration"] is None
    assert (
        "None of kitchen-sensor.yaml, kitchen-sensor.yml"
        in data["configuration_reason"]
    )


async def test_the_folder_is_not_there(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    dashboard: Callable[[Any], None],
    config_dir: Path,
) -> None:
    """Not where Home Assistant can read it: None, with where Spook looked."""
    _, device = make_device()
    dashboard(SimpleNamespace(addon_slug=ADDON_SLUG, data={NAME: _BUILDER_ROW}))

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    data = result.data
    assert data["configuration"] is None
    assert str(config_dir / "esphome") in data["configuration_reason"]
    assert f"/addon_configs/{ADDON_SLUG}" in data["configuration_reason"]


def test_secrets_and_links_out_are_never_read(tmp_path: Path) -> None:
    """secrets.yaml is not a device, and a link out of the folder is not followed."""
    folder = tmp_path / "esphome"
    folder.mkdir()
    (folder / "secrets.yaml").write_text("wifi_password: hunter2\n")
    outside = tmp_path / "elsewhere.yaml"
    outside.write_text("password: hunter2\n")
    (folder / "linked.yaml").symlink_to(outside)

    found, problem = builder.read_configuration([folder], ["secrets.yaml"])
    assert found is None
    assert problem is not None
    assert "no file name" in problem

    found, problem = builder.read_configuration([folder], ["../elsewhere.yaml"])
    assert found is None

    found, problem = builder.read_configuration([folder], ["linked.yaml"])
    assert found is None
    assert problem is not None
    assert "None of linked.yaml" in problem

    # A link to secrets.yaml, right in the folder.
    (folder / "bedroom.yaml").symlink_to(folder / "secrets.yaml")
    found, problem = builder.read_configuration([folder], ["bedroom.yaml"])
    assert found is None
    assert problem is not None
    assert "None of bedroom.yaml" in problem


def test_a_secret_is_kept_back_however_it_is_written() -> None:
    """A secret below its key, in a list, behind a comment or as a substitution."""
    yaml = builder.without_secrets(
        """\
substitutions:
  enc: "c2VjcmV0c2VjcmV0"
  name: bedroom
api:
  encryption:
    key: ${enc}
wifi:
  password: |-
    block-password

    still-block-password
  ssid: !secret wifi_ssid
  networks:
  - password: list-password
    ssid: attic
ota:
  - platform: esphome
    password: "comment-password" # was: !secret ota_password
"""
    )

    for secret in (
        "c2VjcmV0",
        "block-password",
        "list-password",
        "comment-password",
    ):
        assert secret not in yaml
    # What only refers to a secret says which, not what: kept.
    assert "    key: ${enc}" in yaml
    assert "  ssid: !secret wifi_ssid" in yaml
    # What comes after a secret below its key is read again.
    assert "  name: bedroom" in yaml
    assert "    ssid: attic" in yaml
    assert "  - platform: esphome" in yaml


def test_a_gpio_pin_is_no_secret() -> None:
    """Where a device is wired stays, a PIN code does not, whatever its key."""
    yaml = builder.without_secrets(
        """\
substitutions:
  uart_tx: "17"
  door_pin: "1234"
  access_pin: "19"
  login_value: ${access_pin}
  gate_code: "9876"
remote_transmitter:
  pin: GPIO3
uart:
  tx_pin: ${uart_tx}
  rx_pin: D4
status_led:
  pin:
    number: P0.13
lock:
  pin: ${gate_code}
mqtt:
  password: ${login_value}
ota:
  password: "42"
  api_key_pin: GPIO5
  pwd_pin: "18"
"""
    )

    assert "  pin: GPIO3" in yaml
    assert "  tx_pin: ${uart_tx}" in yaml
    assert "  rx_pin: D4" in yaml
    assert "    number: P0.13" in yaml
    # A secret that looks like a GPIO stays a secret.
    for secret in ("1234", "9876", "42", "GPIO5", "18"):
        assert secret not in yaml
    # Under substitutions, a value can end up anywhere: a pin is kept back
    # there, also when it looks like a GPIO.
    assert "  uart_tx: **REDACTED**" in yaml
    assert "  access_pin: **REDACTED**" in yaml


@pytest.mark.parametrize(
    "yaml",
    [
        '"substitutions":\n  access_pin: "19"\nmqtt:\n  password: ${access_pin}\n',
        '  substitutions:\n    access_pin: "19"\n  mqtt:\n    broker: hub\n',
        "substitutions: {}\nmqtt:\n  password: ${access_pin}\naccess_pin: 19\n",
        "packages:\n  door:\n    substitutions:\n      access_pin: '19'\n",
        "packages:\n  - substitutions:\n      access_pin: '19'\n",
        "packages:\n  door: !include\n    file: door.yaml\n    vars:\n      access_pin: 19\n",
    ],
    ids=[
        "quoted-section",
        "indented-root",
        "used-by-a-secret",
        "package",
        "package-in-a-list",
        "package-vars",
    ],
)
def test_a_pin_under_substitutions_is_found(yaml: str) -> None:
    """Under substitutions, however written, or put in a secret: kept back."""
    assert "19" not in builder.without_secrets(yaml)


def test_a_file_too_large_is_not_handed_over(tmp_path: Path) -> None:
    """A YAML larger than a model reads whole is told, not cut."""
    (tmp_path / "big.yaml").write_text("x" * (builder.MAX_CONFIGURATION_SIZE + 1))

    found, problem = builder.read_configuration([tmp_path], ["big.yaml"])

    assert found is None
    assert problem is not None
    assert "too large" in problem


async def test_an_entry_that_does_not_run(
    call: CallTool,
    hass_admin_user: MockUser,
    make_device: Callable[..., tuple[MockConfigEntry, dr.DeviceEntry]],
    dashboard: Callable[[Any], None],
    esphome_folder: Path,
) -> None:
    """Not loaded: available is not known, and why; the YAML by its entry's name."""
    _, device = make_device(state=ConfigEntryState.SETUP_RETRY)
    dashboard(None)
    (esphome_folder / f"{NAME}.yaml").write_text("esphome:\n  name: kitchen\n")

    result = await call(_NAME, hass_admin_user, device_id=device.id)

    data = result.data
    assert data["available"] is None
    assert "setup_retry" in data["unavailable_reason"]
    assert data["configuration"]["yaml"] == "esphome:\n  name: kitchen"
    assert "offline" in data["next"]
