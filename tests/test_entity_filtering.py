"""Tests for entity filtering helpers."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from pytest_homeassistant.common import MockConfigEntry, MockModule, mock_integration

from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
)

from custom_components.spook.entity_filtering import (
    async_drop_existing_action_names,
    async_filter_known_device_ids,
    async_filter_known_entity_ids,
    async_filter_known_services,
    async_find_services_in_sequence,
    async_get_all_device_ids,
)
from tests.device_registry_helpers import simulate_composite_split

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def test_find_services_skips_disabled_nested_steps() -> None:
    """Test disabled sequence branches do not report services."""
    sequence = [
        {
            "if": [{"condition": "template", "value_template": "{{ true }}"}],
            "then": [{"action": "notify.disabled_if_service"}],
            "enabled": False,
        },
        {
            "choose": [
                {
                    "conditions": [
                        {"condition": "template", "value_template": "{{ true }}"}
                    ],
                    "sequence": [{"action": "notify.disabled_choose_service"}],
                }
            ],
            "enabled": False,
        },
        {
            "parallel": [
                {"sequence": [{"action": "notify.disabled_parallel_service"}]}
            ],
            "enabled": False,
        },
        {
            "repeat": {
                "count": 1,
                "sequence": [{"action": "notify.disabled_repeat_service"}],
            },
            "enabled": False,
        },
        {"action": "light.turn_on"},
    ]

    assert async_find_services_in_sequence(sequence) == {"light.turn_on"}


def test_find_services_keeps_enabled_none_steps() -> None:
    """Test only explicitly disabled steps are skipped."""
    sequence = [{"action": "light.turn_on", "enabled": None}]

    assert async_find_services_in_sequence(sequence) == {"light.turn_on"}


async def test_templated_action_names_are_not_reported_unknown(
    hass: HomeAssistant,
) -> None:
    """Test templated action names never surface as unknown services.

    The service reference repairs walk validated script configs, where
    ``cv.SERVICE_SCHEMA`` turns a templated action name into a ``Template``
    object. The known-services filter drops non-string values, so templated
    names must never be reported as unknown.

    Note for future raw-config walkers: in raw (unvalidated) configs a
    templated action name is a plain string and needs an explicit
    ``is_template_string`` skip instead.
    """
    sequence = cv.SCRIPT_SCHEMA(
        [
            {"action": "{{ 'notify.' ~ who }}"},
            {"service": "{{ 'light.turn_' ~ toggle_state }}"},
            {"action": "notify.ghost"},
        ]
    )

    found = async_find_services_in_sequence(sequence)

    assert async_filter_known_services(hass, services=found) == {"notify.ghost"}


def test_actions_of_a_disabled_integration_are_not_unknown(
    hass: HomeAssistant,
) -> None:
    """Switched off on purpose is not gone.

    Disabling an integration takes its actions with it, and an automation
    calling one is not broken: it is waiting for the integration to come back.
    """
    MockConfigEntry(domain="webostv", disabled_by=ConfigEntryDisabler.USER).add_to_hass(
        hass
    )

    assert async_filter_known_services(
        hass, services={"webostv.button", "notify.ghost"}
    ) == {"notify.ghost"}


def test_one_enabled_entry_keeps_the_integration_counted(
    hass: HomeAssistant,
) -> None:
    """With another entry still on, a missing action is really missing."""
    MockConfigEntry(domain="webostv", disabled_by=ConfigEntryDisabler.USER).add_to_hass(
        hass
    )
    MockConfigEntry(domain="webostv").add_to_hass(hass)

    assert async_filter_known_services(hass, services={"webostv.button"}) == {
        "webostv.button"
    }


def test_an_integration_without_entries_is_not_disabled(
    hass: HomeAssistant,
) -> None:
    """No config entries at all is not a choice someone made."""
    assert async_filter_known_services(hass, services={"webostv.button"}) == {
        "webostv.button"
    }


@pytest.mark.parametrize(
    "state", [ConfigEntryState.SETUP_RETRY, ConfigEntryState.SETUP_IN_PROGRESS]
)
def test_actions_of_an_integration_that_is_retrying_are_not_unknown(
    hass: HomeAssistant, state: ConfigEntryState
) -> None:
    """Home Assistant tries again on its own, and the actions come back with it.

    The attempt itself counts too: an entry that keeps retrying goes from one
    to the other and back, and a look in the middle of an attempt must not
    say otherwise than the moments around it.
    """
    entry = MockConfigEntry(domain="webostv")
    entry.add_to_hass(hass)
    entry.mock_state(hass, state)

    assert async_filter_known_services(
        hass, services={"webostv.button", "notify.ghost"}
    ) == {"notify.ghost"}


@pytest.mark.parametrize(
    "state", [ConfigEntryState.SETUP_ERROR, ConfigEntryState.MIGRATION_ERROR]
)
def test_actions_of_an_integration_that_gave_up_are_unknown(
    hass: HomeAssistant, state: ConfigEntryState
) -> None:
    """A setup that failed for good does not come back on its own."""
    entry = MockConfigEntry(domain="webostv")
    entry.add_to_hass(hass)
    entry.mock_state(hass, state)

    assert async_filter_known_services(hass, services={"webostv.button"}) == {
        "webostv.button"
    }


def test_a_loaded_entry_beside_a_retrying_one_keeps_the_action_unknown(
    hass: HomeAssistant,
) -> None:
    """With one entry loaded, the actions are there: a missing one is a typo."""
    # One of its own, so unloading the loaded entry at the end has something
    # to unload it with.
    mock_integration(hass, MockModule("spooky_tv"))
    retrying = MockConfigEntry(domain="spooky_tv")
    retrying.add_to_hass(hass)
    retrying.mock_state(hass, ConfigEntryState.SETUP_RETRY)
    loaded = MockConfigEntry(domain="spooky_tv")
    loaded.add_to_hass(hass)
    loaded.mock_state(hass, ConfigEntryState.LOADED)
    hass.services.async_register("spooky_tv", "button", lambda _call: None)

    assert async_filter_known_services(
        hass, services={"spooky_tv.button", "spooky_tv.buttton"}
    ) == {"spooky_tv.buttton"}


def test_a_retrying_integration_hides_only_its_own_actions(
    hass: HomeAssistant,
) -> None:
    """An integration that is not installed is still reported beside it.

    In a blueprint the retrying one is left out as well, where it would have
    been reported otherwise for being installed but not loaded.
    """
    entry = MockConfigEntry(domain="webostv")
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.SETUP_RETRY)

    assert async_filter_known_services(
        hass, services={"webostv.button", "tibber.get_prices"}
    ) == {"tibber.get_prices"}
    assert (
        async_filter_known_services(
            hass, services={"webostv.button"}, made_from_blueprint=True
        )
        == set()
    )


def test_registered_device_ids_are_known(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test registered devices are known and made-up IDs are not."""
    entry = MockConfigEntry(domain="test", title="Test")
    entry.add_to_hass(hass)
    device = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", "device")},
    )

    assert device.id in async_get_all_device_ids(hass)
    assert async_filter_known_device_ids(
        hass,
        device_ids={device.id, "052b668647129b431b1f10448e96e8ec"},
    ) == {"052b668647129b431b1f10448e96e8ec"}


def test_composite_device_ids_are_known(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
) -> None:
    """Test pre-split device IDs are not reported as unknown.

    Home Assistant Core 2026.8 split devices spanning multiple config entries
    into one device per entry. The pre-split ID is gone from the registry, but
    still resolves, so automations targeting it keep working.
    """
    entry = MockConfigEntry(domain="test", title="Test")
    entry.add_to_hass(hass)
    split = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", "split-device")},
    )
    simulate_composite_split(device_registry, split, "pre-split-id")

    assert "pre-split-id" in async_get_all_device_ids(hass)
    assert async_filter_known_device_ids(hass, device_ids={"pre-split-id"}) == set()


async def test_action_names_are_not_unknown_entities(hass: HomeAssistant) -> None:
    """Test a name belonging to an existing action is not a missing entity.

    A legacy notify group registers `notify.my_phone` as an action and no
    entity at all, so a reference to it is not dangling. Reporting it sends
    someone looking for an entity that was never meant to exist.
    """
    hass.services.async_register("notify", "my_phone", lambda _call: None)

    unknown = async_filter_known_entity_ids(
        hass,
        {"notify.my_phone", "light.removed"},
        known_entity_ids=set(),
    )

    assert unknown == {"light.removed"}


async def test_action_names_are_only_looked_up_when_needed(
    hass: HomeAssistant,
) -> None:
    """Test nothing is looked up when every reference is known.

    Almost every inspection finds nothing wrong, and that case should not pay
    for the action lookup at all.
    """
    hass.states.async_set("light.kept", "on")

    assert (
        async_filter_known_entity_ids(
            hass,
            {"light.kept"},
            known_entity_ids={"light.kept"},
        )
        == set()
    )


async def test_a_malformed_candidate_does_not_abort_the_check(
    hass: HomeAssistant,
) -> None:
    """Test a name without a domain is handled rather than raised on.

    An exception here would take down the whole inspection, and not every
    caller has already validated the shape of what it collected.
    """
    assert async_filter_known_entity_ids(
        hass,
        {"light.removed"},
        known_entity_ids=set(),
    ) == {"light.removed"}

    assert async_drop_existing_action_names(hass, {"nodomain"}) == {"nodomain"}


def test_a_blueprint_calling_an_integration_that_is_not_there(
    hass: HomeAssistant,
) -> None:
    """In a blueprint, an action of an integration that is not loaded is left out.

    A blueprint for several integrations calls each in a branch of its own,
    and whoever uses it cannot edit the branches for what they do not have.
    Written by hand, the same action is reported: there it can be fixed.
    #2068, #2019.
    """
    services = {"telegram_bot.send_photo", "tibber.get_prices"}

    assert async_filter_known_services(hass, services=services) == services
    assert (
        async_filter_known_services(hass, services=services, made_from_blueprint=True)
        == set()
    )


def test_a_blueprint_calling_what_a_loaded_integration_does_not_have(
    hass: HomeAssistant,
) -> None:
    """In a blueprint, a missing action of a loaded integration is still reported.

    That one breaks when its branch runs, whoever wrote it. Loaded, or with
    actions all the same: some come from a platform of another integration.
    """
    hass.config.components.add("light")
    hass.services.async_register("notify", "phone", lambda _call: None)

    assert async_filter_known_services(
        hass,
        services={"light.turn_onn", "notify.ghost", "telegram_bot.send_photo"},
        made_from_blueprint=True,
    ) == {"light.turn_onn", "notify.ghost"}
