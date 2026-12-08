"""Tests for the spook__app_uninstall tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from uuid import UUID

from aiohasupervisor.models import Discovery
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import SOURCE_HASSIO
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.discovery_flow import DiscoveryKey
from homeassistant.setup import async_setup_component

from custom_components.spook.usage import registry_removing
import pytest
from tests.ectoplasms.hassio.conftest import installed_app

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_uninstall"
_DISCOVERY = UUID("0123456789abcdef0123456789abcdef")
_UPDATE = "update.mosquitto_broker_update"
_TEMPERATURE = "sensor.kitchen_temperature"
_AUTOMATION = "automation.cold_kitchen"


@pytest.fixture
async def mosquitto(hass: HomeAssistant, supervisor: Supervisor) -> MockConfigEntry:
    """Install the Mosquitto broker, with MQTT set up from its discovery.

    The Supervisor integration keeps a device for the broker, with its
    update entity. MQTT has a kitchen sensor, and an automation reads it.
    Returns the MQTT entry.
    """
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto", "Mosquitto broker", version="6.5.0"
    )
    supervisor.discoveries = [
        Discovery(addon="core_mosquitto", service="mqtt", uuid=_DISCOVERY, config={}),
        Discovery(addon="other_app", service="mqtt", uuid=UUID(int=1), config={}),
    ]

    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    hassio_entry = MockConfigEntry(domain="hassio", title="Supervisor")
    hassio_entry.add_to_hass(hass)
    app_device = device_registry.async_get_or_create(
        config_entry_id=hassio_entry.entry_id,
        identifiers={("hassio", "core_mosquitto")},
        name="Mosquitto broker",
    )
    entity_registry.async_get_or_create(
        "update",
        "hassio",
        "core_mosquitto_update",
        suggested_object_id="mosquitto_broker_update",
        config_entry=hassio_entry,
        device_id=app_device.id,
    )

    mqtt_entry = MockConfigEntry(
        domain="mqtt",
        title="Mosquitto broker",
        source=SOURCE_HASSIO,
        discovery_keys={
            "hassio": (DiscoveryKey(domain="hassio", key=_DISCOVERY.hex, version=1),)
        },
    )
    mqtt_entry.add_to_hass(hass)
    kitchen = device_registry.async_get_or_create(
        config_entry_id=mqtt_entry.entry_id,
        identifiers={("mqtt", "kitchen")},
        name="Kitchen sensor",
    )
    entity_registry.async_get_or_create(
        "sensor",
        "mqtt",
        "kitchen_temperature",
        suggested_object_id="kitchen_temperature",
        config_entry=mqtt_entry,
        device_id=kitchen.id,
    )

    # Set up from another app's discovery: not this one's business.
    MockConfigEntry(
        domain="mqtt",
        title="Other broker",
        source=SOURCE_HASSIO,
        discovery_keys={
            "hassio": (DiscoveryKey(domain="hassio", key=UUID(int=1).hex, version=1),)
        },
    ).add_to_hass(hass)

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                {
                    "id": "cold",
                    "alias": "Cold kitchen",
                    "triggers": [
                        {
                            "trigger": "numeric_state",
                            "entity_id": _TEMPERATURE,
                            "below": 15,
                        }
                    ],
                    "actions": [],
                }
            ]
        },
    )

    # No dashboards: the usage finding reads them, and wants them there.
    hass.data["lovelace"] = SimpleNamespace(dashboards={})
    await hass.async_block_till_done()
    return mqtt_entry


async def test_the_preview_uninstalls_nothing(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
    mosquitto: MockConfigEntry,
) -> None:
    """Test without confirm the app, what goes and what uses it are listed."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert not result.error
    data = result.data
    assert data["action"] == "nothing_uninstalled"
    assert data["app"] == {
        "slug": "core_mosquitto",
        "name": "Mosquitto broker",
        "version": "6.5.0",
        "state": "started",
        "running": True,
    }
    assert data["remove_config"] is False
    assert "/data" in data["data"]
    assert "spook__create_backup" in data["data"]
    assert data["config_folder"].startswith("Kept")

    assert data["app_device"]["name"] == "Mosquitto broker"
    assert data["app_device"]["entities"] == 1
    assert data["discovered_config_entries"] == [
        {
            "entry_id": mosquitto.entry_id,
            "integration": "mqtt",
            "title": "Mosquitto broker",
            "devices": 1,
            "entities": 1,
            "removed_with_the_app": False,
        }
    ]
    assert {device["name"] for device in data["devices"]} == {
        "Mosquitto broker",
        "Kitchen sensor",
    }
    assert data["entities"] == [_TEMPERATURE, _UPDATE]
    assert [(usage["id"], usage["uses"]) for usage in data["used_by"]] == [
        (_AUTOMATION, _TEMPERATURE)
    ]
    assert data["confirm"]
    assert not supervisor.uninstalled


async def test_entry_removed_with_the_app(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    mosquitto: MockConfigEntry,
) -> None:
    """Test an entry that keeps the discovery's ID is said to go with the app.

    Home Assistant removes that one itself, when the discovery goes.
    """
    hass.config_entries.async_update_entry(mosquitto, unique_id=_DISCOVERY.hex)

    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.data["discovered_config_entries"][0]["removed_with_the_app"]


@pytest.mark.usefixtures("mosquitto")
async def test_confirm_uninstalls_with_remove_config(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test the token of the list uninstalls, the way remove_config asks."""
    listed = await call(
        _NAME, hass_admin_user, app="core_mosquitto", remove_config=True
    )
    assert listed.data["config_folder"].startswith("Deleted")

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        remove_config=True,
        confirm=listed.data["confirm"],
    )

    assert not result.error
    assert result.data["action"] == "uninstalled"
    [(slug, options)] = supervisor.uninstalled
    assert slug == "core_mosquitto"
    assert options is not None
    assert options.remove_config is True
    assert "Spook did not remove them" in result.data["next"]
    assert "spook__remove_config_entry" in result.data["next"]


async def _refused(call: CallTool, user: MockUser, token: str, **args: Any) -> str:
    """Confirm with a token, and return why it was refused."""
    result = await call(_NAME, user, app="core_mosquitto", confirm=token, **args)
    assert result.error
    return result.data["error"]


async def test_a_new_entity_refuses_the_token(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
    mosquitto: MockConfigEntry,
) -> None:
    """Test an entity that joined since the list was shown stops the uninstall."""
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto")
    er.async_get(hass).async_get_or_create(
        "sensor", "mqtt", "kitchen_humidity", config_entry=mosquitto
    )

    error = await _refused(call, hass_admin_user, listed.data["confirm"])

    assert "Nothing was uninstalled" in error
    assert not supervisor.uninstalled


@pytest.mark.usefixtures("mosquitto")
async def test_a_state_change_refuses_the_token(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test an app that stopped since the list was shown is not uninstalled."""
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto")
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto", "Mosquitto broker", version="6.5.0", state="stopped"
    )

    error = await _refused(call, hass_admin_user, listed.data["confirm"])

    assert error.startswith("The app, or what uses it, is not what the list")
    assert not supervisor.uninstalled

    # The state is what refused it: back as it was, the same token works.
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto", "Mosquitto broker", version="6.5.0"
    )
    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", confirm=listed.data["confirm"]
    )
    assert not result.error
    assert [slug for slug, _ in supervisor.uninstalled] == ["core_mosquitto"]


@pytest.mark.usefixtures("mosquitto")
async def test_another_remove_config_refuses_the_token(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test a confirm that deletes more than the list said is refused."""
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto")

    error = await _refused(
        call, hass_admin_user, listed.data["confirm"], remove_config=True
    )

    assert error.startswith("The app, or what uses it, is not what the list")
    assert not supervisor.uninstalled

    # remove_config is what refused it: as listed, the same token works.
    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        remove_config=False,
        confirm=listed.data["confirm"],
    )
    assert not result.error
    [(_, options)] = supervisor.uninstalled
    assert options is not None
    assert options.remove_config is False


@pytest.mark.usefixtures("mosquitto")
async def test_joined_while_looking(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entity that joins while Spook looks stops the uninstall.

    It joins after the first look, so the token matches what was looked
    at, and only the last look before the uninstall sees it.
    """
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto")
    mosquitto = hass.config_entries.async_entries("mqtt")[0]
    look = registry_removing.async_used_by

    async def _looking(*args: Any, **kwargs: Any) -> Any:
        er.async_get(hass).async_get_or_create(
            "sensor", "mqtt", "kitchen_pressure", config_entry=mosquitto
        )
        return await look(*args, **kwargs)

    monkeypatch.setattr(registry_removing, "async_used_by", _looking)

    error = await _refused(call, hass_admin_user, listed.data["confirm"])

    assert "while Spook looked" in error
    assert not supervisor.uninstalled


@pytest.mark.usefixtures("mosquitto")
async def test_entry_joined_while_looking(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an entry set up from the app while Spook looks stops the uninstall.

    It has no device and no entity, so only the entries compared from
    before the scan see it.
    """
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto")
    look = registry_removing.async_used_by

    async def _looking(*args: Any, **kwargs: Any) -> Any:
        MockConfigEntry(
            domain="mqtt",
            title="Second broker connection",
            source=SOURCE_HASSIO,
            discovery_keys={
                "hassio": (
                    DiscoveryKey(domain="hassio", key=_DISCOVERY.hex, version=1),
                )
            },
        ).add_to_hass(hass)
        return await look(*args, **kwargs)

    monkeypatch.setattr(registry_removing, "async_used_by", _looking)

    error = await _refused(call, hass_admin_user, listed.data["confirm"])

    assert "while Spook looked" in error
    assert not supervisor.uninstalled


@pytest.mark.usefixtures("mosquitto")
async def test_a_cut_list_gets_no_token(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test a list cut at the limit has no token, and confirming it is refused."""
    listed = await call(_NAME, hass_admin_user, app="core_mosquitto", limit=1)

    assert "confirm" not in listed.data
    assert "limit of at least 2" in listed.data["next"]

    error = await _refused(call, hass_admin_user, "anything", limit=1)
    assert error.startswith("Nothing was uninstalled.")
    assert not supervisor.uninstalled


@pytest.mark.usefixtures("mosquitto")
async def test_not_for_a_non_admin(
    hass_read_only_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test somebody who is not an administrator uninstalls nothing."""
    result = await call(_NAME, hass_read_only_user, app="core_mosquitto")

    assert result.error
    assert not supervisor.uninstalled


@pytest.mark.usefixtures("mosquitto")
async def test_unknown_app(
    hass_admin_user: MockUser,
    call: CallTool,
) -> None:
    """Test an app that is not installed is said to be not there."""
    result = await call(_NAME, hass_admin_user, app="core_ssh")

    assert result.error
    assert "No app installed goes by 'core_ssh'" in result.data["error"]


@pytest.mark.usefixtures("mosquitto")
async def test_supervisor_failure_surfaces(
    hass_admin_user: MockUser,
    call: CallTool,
    supervisor: Supervisor,
) -> None:
    """Test a Supervisor that does not answer is said to, not passed off as done."""
    supervisor.down = True

    result = await call(_NAME, hass_admin_user, app="core_mosquitto")

    assert result.error
    assert "could not uninstall the app" in result.data["error"]
