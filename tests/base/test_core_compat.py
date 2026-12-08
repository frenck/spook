"""Tests for the Home Assistant Core compatibility helpers."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.service import (
    async_get_cached_service_description,
    async_set_service_schema,
)
from homeassistant import loader
from homeassistant.core import ServiceCall
from homeassistant.helpers import target as target_helpers
from homeassistant.loader import async_get_integration

from custom_components.spook.base import core_compat
from custom_components.spook.base.core_compat import (
    async_clear_custom_components_cache,
    async_extract_excluded_entity_ids,
    async_get_child_device_ids,
    async_get_child_devices_for_parent,
    async_get_device_entries,
    async_get_raw_blueprint_inputs,
    async_set_raw_blueprint_inputs,
    async_is_child_device,
    async_is_issue_hidden,
    async_update_any_device,
    load_service_descriptions,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, label_registry as lr


class MockDeviceContainerView:
    """Mock of the container view Core 2026.9 and later hand out.

    It iterates as device entries, while every mapping access on it is
    deprecated. This one refuses those instead of warning, so a helper that
    still reaches for one fails the test.
    """

    def __init__(self, devices: list[Any]) -> None:
        """Initialize the view."""
        self._devices = devices

    def __iter__(self) -> Iterator[Any]:
        """Iterate over the device entries."""
        return iter(self._devices)

    def __getattr__(self, name: str) -> Any:
        """Refuse the deprecated mapping access."""
        message = f"Deprecated `device_registry.devices.{name}` access"
        raise AssertionError(message)


def test_device_entries_are_read_by_iterating() -> None:
    """Test devices are read the way Core 2026.9 and later want them read."""
    device = SimpleNamespace(id="a-device")
    device_registry = SimpleNamespace(devices=MockDeviceContainerView([device]))

    assert async_get_device_entries(device_registry) == [device]


def test_device_entries_are_read_from_a_mapping(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test devices are read as entries, not as IDs.

    Core 2026.8 still hands out the container itself, which iterates over
    device IDs instead of over device entries.
    """
    entry = MockConfigEntry(domain="test", title="Test")
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", "device")},
    )

    assert async_get_device_entries(device_registry) == [device]


def test_child_device_ids_are_returned() -> None:
    """Test child devices are picked up on Core 2026.9 and later."""
    device_registry = SimpleNamespace(
        child_devices=[SimpleNamespace(id="a-child-device")]
    )

    assert async_get_child_device_ids(device_registry) == {"a-child-device"}


def test_child_device_ids_without_child_devices(
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test a registry without child devices yields none.

    Core 2026.8 has no child devices at all.
    """
    assert async_get_child_device_ids(device_registry) == set()


class MockUpdateRegistry:
    """Mock of the device registry, recording how a device was updated.

    Core 2026.9 and later have a separate update method for child devices, and
    refuse a child device ID in the regular one.
    """

    def __init__(self, device: Any) -> None:
        """Initialize the registry with the one device it knows."""
        self._device = device
        self.updates: list[tuple[str, str, dict[str, Any]]] = []

    def async_get(self, device_id: str) -> Any:
        """Return the device, if it is the one this registry knows."""
        return self._device if device_id == self._device.id else None

    def async_update_device(self, device_id: str, **changes: Any) -> None:
        """Record an update of a device."""
        self.updates.append(("device", device_id, changes))

    def async_update_child_device(self, device_id: str, **changes: Any) -> None:
        """Record an update of a child device."""
        self.updates.append(("child_device", device_id, changes))


def test_a_device_is_a_child_device_when_it_has_a_parent() -> None:
    """Test child devices are told apart from devices and from nothing."""
    assert async_is_child_device(SimpleNamespace(parent_device_id="a-device")) is True
    assert async_is_child_device(SimpleNamespace(via_device_id="a-device")) is False
    assert async_is_child_device(None) is False


def test_a_child_device_is_updated_as_a_child_device() -> None:
    """Test a child device is updated through the method Core wants for it."""
    device_registry = MockUpdateRegistry(
        SimpleNamespace(id="a-child-device", parent_device_id="a-device")
    )

    async_update_any_device(device_registry, "a-child-device", area_id="an-area")

    assert device_registry.updates == [
        ("child_device", "a-child-device", {"area_id": "an-area"})
    ]


def test_a_device_is_updated_as_a_device() -> None:
    """Test anything that is not a child device takes the regular method."""
    device_registry = MockUpdateRegistry(
        SimpleNamespace(id="a-device", via_device_id=None)
    )

    async_update_any_device(device_registry, "a-device", area_id="an-area")

    assert device_registry.updates == [("device", "a-device", {"area_id": "an-area"})]


def test_child_devices_are_looked_up_by_parent() -> None:
    """Test only the child devices of the parent asked for come back."""
    child_device = SimpleNamespace(id="a-child-device", parent_device_id="a-device")
    device_registry = SimpleNamespace(
        child_devices=[
            child_device,
            SimpleNamespace(
                id="another-child-device", parent_device_id="another-device"
            ),
        ]
    )

    assert async_get_child_devices_for_parent(device_registry, "a-device") == [
        child_device
    ]


def test_an_unknown_device_is_left_to_the_registry(
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test an unknown device ID is not quietly swallowed."""
    with pytest.raises(KeyError):
        async_update_any_device(device_registry, "not-a-device", area_id=None)


def test_a_registered_device_is_updated(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test a device in the registry is updated for real."""
    entry = MockConfigEntry(domain="test", title="Test")
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", "device")},
    )

    # Home Assistant 2026.12 refuses a label that is not in the registry.
    label_id = label_registry.async_create("A label").label_id

    async_update_any_device(device_registry, device.id, labels={label_id})

    assert device_registry.async_get(device.id).labels == {label_id}


async def test_every_target_survives_being_registered(
    hass: HomeAssistant,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test Core keeps the target of every action Spook describes in code.

    From Core 2026.10 the target is validated again when it is registered,
    and one it does not take is dropped with a warning. The action's entity
    picker then offers every entity there is, with no hint which can do it.
    """
    integration = await async_get_integration(hass, "spook")
    descriptions = await hass.async_add_executor_job(
        load_service_descriptions, integration
    )
    targeted = {
        key: description
        for key, description in descriptions.items()
        if description and "target" in description
    }
    assert targeted

    for key, description in targeted.items():
        # The domain does not matter to Core here, the action has to exist.
        hass.services.async_register("probe", key, lambda _call: None)
        async_set_service_schema(hass, "probe", key, description)

        cached = async_get_cached_service_description(hass, "probe", key)
        assert cached is not None
        assert "target" in cached, key

    assert "Invalid target" not in caplog.text


async def test_cover_position_keeps_its_feature_filter(hass: HomeAssistant) -> None:
    """Test the target is not only kept, but kept meaning what it meant."""
    integration = await async_get_integration(hass, "spook")
    descriptions = await hass.async_add_executor_job(
        load_service_descriptions, integration
    )
    hass.services.async_register("cover", "increase_position", lambda _call: None)
    async_set_service_schema(
        hass, "cover", "increase_position", descriptions["cover_increase_position"]
    )

    cached = async_get_cached_service_description(hass, "cover", "increase_position")
    assert cached is not None
    assert cached["target"] == {
        "entity": [{"domain": ["cover"], "supported_features": [4]}]
    }


async def test_before_2026_10_targets_are_handed_over_as_loaded(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test older Cores get the targets the way their own loader made them.

    Those do not validate a target registered in code, and serve it as it
    was given. Written, its features would reach the frontend as text.
    """
    monkeypatch.setattr(core_compat, "MAJOR_VERSION", 2026)
    monkeypatch.setattr(core_compat, "MINOR_VERSION", 9)
    integration = await async_get_integration(hass, "spook")
    descriptions = await hass.async_add_executor_job(
        load_service_descriptions, integration
    )

    assert descriptions["cover_increase_position"]["target"] == {
        "entity": [{"domain": ["cover"], "supported_features": [4]}]
    }


async def test_a_description_missing_from_the_file_keeps_its_loaded_target(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test a mismatch between the two reads does not stop Spook setting up.

    Both read the same file and agree. Should they ever not, failing here
    would take every one of Spook's actions down with it.
    """
    monkeypatch.setattr(core_compat, "load_yaml_dict", lambda _path: {})
    integration = await async_get_integration(hass, "spook")
    descriptions = await hass.async_add_executor_job(
        load_service_descriptions, integration
    )

    assert descriptions["cover_increase_position"]["target"] == {
        "entity": [{"domain": ["cover"], "supported_features": [4]}]
    }


async def test_custom_components_cache_cleared_by_core_when_it_can(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test Core's own helper does the clearing once Core has one.

    Core 2026.11 added it. Going through it keeps working should Core ever
    change what it keeps the list in.
    """
    cleared: list[HomeAssistant] = []
    monkeypatch.setattr(
        loader,
        "async_clear_custom_components_cache",
        cleared.append,
        raising=False,
    )
    await loader.async_get_custom_components(hass)

    async_clear_custom_components_cache(hass)

    assert cleared == [hass]
    assert loader.DATA_CUSTOM_COMPONENTS in hass.data


async def test_custom_components_cache_cleared_before_core_could(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the list is dropped by hand on Core 2026.10 and older."""
    monkeypatch.delattr(loader, "async_clear_custom_components_cache", raising=False)
    await loader.async_get_custom_components(hass)

    async_clear_custom_components_cache(hass)

    assert loader.DATA_CUSTOM_COMPONENTS not in hass.data


def _issue_of(hass: HomeAssistant, entry: MockConfigEntry) -> ir.IssueEntry:
    """Raise an issue that belongs to the config entry, and return it."""
    ir.async_create_issue(
        hass,
        entry.domain,
        "bridge_gone",
        config_entry_id=entry.entry_id,
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="bridge_gone",
    )
    issue = ir.async_get(hass).async_get_issue(entry.domain, "bridge_gone")
    assert issue is not None
    return issue


async def test_issue_hidden_the_way_core_hides_it(hass: HomeAssistant) -> None:
    """Test the issue of a disabled config entry is hidden on Core 2026.11."""
    entry = MockConfigEntry(domain="hue", disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)

    assert async_is_issue_hidden(ir.async_get(hass), _issue_of(hass, entry))


async def test_issue_never_hidden_before_core_could(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test nothing is hidden on Core 2026.10 and older, which hid nothing."""
    monkeypatch.delattr(ir.IssueRegistry, "async_is_hidden", raising=False)
    entry = MockConfigEntry(domain="hue", disabled_by=ConfigEntryDisabler.USER)
    entry.add_to_hass(hass)

    assert not async_is_issue_hidden(ir.async_get(hass), _issue_of(hass, entry))


async def test_excluded_entity_ids_come_from_core(hass: HomeAssistant) -> None:
    """Test the exclude block is resolved by Core's own target helper."""
    call = ServiceCall(
        hass,
        "light",
        "set_brightness",
        {"entity_id": "all", "exclude": {"entity_id": ["light.dim"]}},
    )

    assert async_extract_excluded_entity_ids(call) == {"light.dim"}


async def test_nothing_is_excluded_before_core_could(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test nothing is excluded on Core 2026.10 and older."""
    monkeypatch.delattr(
        target_helpers, "async_extract_excluded_entity_ids", raising=False
    )
    call = ServiceCall(
        hass,
        "light",
        "set_brightness",
        {"entity_id": "all", "exclude": {"entity_id": ["light.dim"]}},
    )

    assert async_extract_excluded_entity_ids(call) == set()


_INPUTS = {"use_blueprint": {"path": "motion.yaml", "input": {"light": "light.hall"}}}


def test_blueprint_inputs_read_where_core_made_them_public() -> None:
    """Test Core 2026.12 and later hand the inputs over in the open."""
    entity = SimpleNamespace(raw_blueprint_inputs=_INPUTS)

    assert async_get_raw_blueprint_inputs(entity) is _INPUTS


def test_blueprint_inputs_none_in_the_open_is_the_answer() -> None:
    """Test an entity not made from a blueprint is not read any further."""
    entity = SimpleNamespace(raw_blueprint_inputs=None, _blueprint_inputs=_INPUTS)

    assert async_get_raw_blueprint_inputs(entity) is None


@pytest.mark.parametrize("private_name", ["_blueprint_inputs", "_raw_blueprint_inputs"])
def test_blueprint_inputs_read_before_core_made_them_public(
    private_name: str,
) -> None:
    """Test Core 2026.11 and older, which kept them under two private names.

    One for an automation or script that loaded, one for one that did not.
    """
    entity = SimpleNamespace(**{private_name: _INPUTS})

    assert async_get_raw_blueprint_inputs(entity) is _INPUTS


@pytest.mark.parametrize(
    "name", ["raw_blueprint_inputs", "_blueprint_inputs", "_raw_blueprint_inputs"]
)
def test_blueprint_inputs_set_where_they_are_read(name: str) -> None:
    """Test the inputs are set under the name this Core keeps them, and read back.

    Set under the public name on Core 2026.11, nothing would read them.
    """
    entity = SimpleNamespace(**{name: None})

    assert async_set_raw_blueprint_inputs(entity, _INPUTS)

    assert vars(entity) == {name: _INPUTS}
    assert async_get_raw_blueprint_inputs(entity) is _INPUTS


def test_blueprint_inputs_not_set_on_what_has_none() -> None:
    """Test an entity with none of the names is left as it is."""
    entity = SimpleNamespace()

    assert not async_set_raw_blueprint_inputs(entity, _INPUTS)
    assert vars(entity) == {}


def test_blueprint_inputs_nowhere_to_be_found() -> None:
    """Test an entity with none of them reads as not knowing."""
    assert async_get_raw_blueprint_inputs(SimpleNamespace()) is None
