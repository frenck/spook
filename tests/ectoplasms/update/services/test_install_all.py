"""Tests for the update.install_all action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.core import State
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    label_registry as lr,
)
import pytest

from custom_components.spook.ectoplasms.update.services import install_all

from .conftest import HOME_ASSISTANT_ITSELF, add_home_assistant_itself, async_call

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

    from tests.ectoplasms.update.conftest import MockUpdateEntity

EVERY_UPDATE = [
    "update.app",
    "update.busy",
    "update.current",
    "update.firmware",
    "update.gone",
    "update.home_assistant_core_update",
    "update.notify_only",
    "update.skipped",
]


def _installs(house: dict[str, MockUpdateEntity]) -> dict[str, list[Any]]:
    """Return what each update was asked to install, for those asked."""
    return {
        object_id: entity.installs
        for object_id, entity in house.items()
        if entity.installs
    }


def _skipped(response: ServiceResponse) -> dict[str, str]:
    """Return why each update was skipped, by entity ID."""
    assert response is not None
    return {row["entity_id"]: row["reason"] for row in response["skipped"]}  # type: ignore[index,union-attr]


async def test_installs_only_what_has_an_update(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Up to date, skipped, busy, unavailable and tell-only are left alone.

    The rest is installed, through Home Assistant's own install, as the one
    who called: the new version is written with the caller's context.
    """
    response = await async_call(
        hass, "install_all", hass_admin_user, entity_id=EVERY_UPDATE
    )

    assert response == {
        "installed": [
            {
                "entity_id": "update.app",
                "from_version": "2.0.0",
                "to_version": "2.1.0",
                "backup": False,
            },
            {
                "entity_id": "update.firmware",
                "from_version": "1.0.0",
                "to_version": "1.1.0",
                "backup": False,
            },
            {
                "entity_id": "update.home_assistant_core_update",
                "from_version": "1.0.0",
                "to_version": "1.0.1",
                "backup": False,
            },
        ],
        "failed": [],
        "skipped": [
            {"entity_id": "update.busy", "reason": "in_progress"},
            {"entity_id": "update.current", "reason": "up_to_date"},
            {"entity_id": "update.gone", "reason": "unavailable"},
            {"entity_id": "update.notify_only", "reason": "cannot_install"},
            {"entity_id": "update.skipped", "reason": "skipped_version"},
        ],
    }
    assert _installs(house) == {
        "app": [(None, False)],
        "firmware": [(None, False)],
        "home_assistant_core_update": [(None, False)],
    }

    firmware = hass.states.get("update.firmware")
    assert firmware is not None
    assert firmware.state == "off"
    assert firmware.attributes["installed_version"] == "1.1.0"
    assert firmware.context.user_id == hass_admin_user.id


async def test_one_at_a_time_in_order(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sorted by entity ID, each done before the next one starts."""
    journal: list[str] = []

    for object_id in ("app", "firmware", "home_assistant_core_update"):
        entity = house[object_id]
        install = entity.async_install

        async def _install(
            version: str | None,
            backup: bool,  # noqa: FBT001
            *,
            object_id: str = object_id,
            install: Any = install,
        ) -> None:
            journal.append(f"start {object_id}")
            await install(version, backup)
            journal.append(f"done {object_id}")

        monkeypatch.setattr(entity, "async_install", _install)

    # Named in the reverse order, still worked through sorted.
    await async_call(
        hass,
        "install_all",
        hass_admin_user,
        entity_id=list(reversed(EVERY_UPDATE)),
    )

    assert journal == [
        "start app",
        "done app",
        "start firmware",
        "done firmware",
        "start home_assistant_core_update",
        "done home_assistant_core_update",
    ]


@pytest.mark.parametrize(
    "failure", [HomeAssistantError("The download failed"), ValueError("Bad JSON")]
)
async def test_one_failing_does_not_stop_the_rest(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
    failure: Exception,
) -> None:
    """The one after the failure is installed, and the failure is told."""
    house["app"].install_error = failure

    response = await async_call(
        hass,
        "install_all",
        hass_admin_user,
        entity_id=["update.app", "update.firmware"],
    )

    assert response is not None
    assert response["failed"] == [{"entity_id": "update.app", "error": str(failure)}]
    assert [row["entity_id"] for row in response["installed"]] == [  # type: ignore[index,union-attr]
        "update.firmware"
    ]
    assert house["firmware"].installs == [(None, False)]


async def test_a_bug_in_the_integration_is_logged(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """An error Home Assistant does not expect goes to the log, as a bug."""
    house["app"].install_error = ValueError("Bad JSON")
    house["firmware"].install_error = HomeAssistantError("The download failed")

    with caplog.at_level(logging.ERROR):
        await async_call(
            hass,
            "install_all",
            hass_admin_user,
            entity_id=["update.app", "update.firmware"],
        )

    assert "Installing the update of update.app failed" in caplog.text
    assert "update.firmware" not in caplog.text


async def test_failures_raise_without_the_response(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Nobody reads a response, so a failure is raised, after all the others."""
    house["app"].install_error = HomeAssistantError("The download failed")

    with pytest.raises(HomeAssistantError) as raised:
        await async_call(
            hass,
            "install_all",
            hass_admin_user,
            return_response=False,
            entity_id=EVERY_UPDATE,
        )

    assert raised.value.translation_key == "update_install_all_failed"
    assert raised.value.translation_placeholders == {
        "failures": "update.app (The download failed)"
    }
    assert "update.app (The download failed)" in str(raised.value)
    assert house["firmware"].installs == [(None, False)]
    assert house["home_assistant_core_update"].installs == [(None, False)]


async def test_no_failures_without_the_response(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Without a failure, nothing is raised, and skipped ones are no failure."""
    response = await async_call(
        hass,
        "install_all",
        hass_admin_user,
        return_response=False,
        entity_id=EVERY_UPDATE,
    )

    assert response is None
    assert house["firmware"].installs == [(None, False)]


async def test_backup_only_where_supported(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """A backup first where the update can, without one where it cannot.

    Home Assistant's own install would refuse the one that cannot.
    """
    response = await async_call(
        hass,
        "install_all",
        hass_admin_user,
        entity_id=["update.app", "update.firmware"],
        backup=True,
    )

    assert response is not None
    assert response["failed"] == []
    assert {
        row["entity_id"]: row["backup"]
        for row in response["installed"]  # type: ignore[union-attr]
    } == {"update.app": False, "update.firmware": True}
    assert house["app"].installs == [(None, False)]
    assert house["firmware"].installs == [(None, True)]


async def test_home_assistant_itself_is_left_out(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Home Assistant, its operating system and Supervisor restart halfway.

    Told apart by what the Supervisor integration made, not by an entity ID
    anybody could have renamed. One that is only called like it installs.
    """
    add_home_assistant_itself(hass)

    response = await async_call(
        hass,
        "install_all",
        hass_admin_user,
        entity_id=[*HOME_ASSISTANT_ITSELF, "update.home_assistant_core_update"],
    )

    assert _skipped(response) == dict.fromkeys(HOME_ASSISTANT_ITSELF, "home_assistant")
    assert house["home_assistant_core_update"].installs == [(None, False)]


async def test_an_update_without_its_versions_is_left_alone(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Without an installed or a latest version, there is nothing to compare."""
    _ = house
    hass.states.async_set("update.mystery", "unknown", {"supported_features": 1})

    response = await async_call(
        hass, "install_all", hass_admin_user, entity_id="update.mystery"
    )

    assert response == {
        "installed": [],
        "failed": [],
        "skipped": [{"entity_id": "update.mystery", "reason": "unknown"}],
    }


def test_an_app_of_the_supervisor_is_installed(hass: HomeAssistant) -> None:
    """Only Home Assistant itself is left out, not everything of the Supervisor."""
    registry = er.async_get(hass)
    registry.async_get_or_create(
        "update", "hassio", "core_mosquitto_version_latest", suggested_object_id="mqtt"
    )
    state = State(
        "update.mqtt",
        "on",
        {
            "installed_version": "1.0.0",
            "latest_version": "2.0.0",
            "supported_features": 1,
        },
    )

    assert install_all._reason_to_skip(registry, state) is None  # noqa: SLF001  # pylint: disable=protected-access


async def test_a_state_without_its_entity_is_left_alone(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Restored after a restart, before its integration is back.

    Home Assistant's own install passes over it without a word, so it would
    have been told as installed.
    """
    _ = house
    hass.states.async_set(
        "update.restored",
        "on",
        {
            "installed_version": "1.0.0",
            "latest_version": "2.0.0",
            "supported_features": 1,
        },
    )

    response = await async_call(
        hass, "install_all", hass_admin_user, entity_id="update.restored"
    )

    assert response == {
        "installed": [],
        "failed": [],
        "skipped": [{"entity_id": "update.restored", "reason": "unavailable"}],
    }


async def test_an_entity_gone_before_its_state_says_so_is_left_alone(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Unavailable, with its state still from before.

    Home Assistant's own install passes over an unavailable entity without
    a word, so it would have been told as installed.
    """
    # pylint: disable-next=protected-access
    house["firmware"]._attr_available = False  # noqa: SLF001

    response = await async_call(
        hass, "install_all", hass_admin_user, entity_id="update.firmware"
    )

    assert response == {
        "installed": [],
        "failed": [],
        "skipped": [{"entity_id": "update.firmware", "reason": "unavailable"}],
    }
    assert _installs(house) == {}


async def test_everything(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """All is every update entity there is, Home Assistant itself still left out."""
    add_home_assistant_itself(hass)

    response = await async_call(hass, "install_all", hass_admin_user, entity_id="all")

    assert response is not None
    assert [row["entity_id"] for row in response["installed"]] == [  # type: ignore[index,union-attr]
        "update.app",
        "update.firmware",
        "update.home_assistant_core_update",
    ]
    assert _skipped(response) == {
        "update.busy": "in_progress",
        "update.current": "up_to_date",
        "update.gone": "unavailable",
        "update.notify_only": "cannot_install",
        "update.renamed_core": "home_assistant",
        "update.renamed_os": "home_assistant",
        "update.renamed_supervisor": "home_assistant",
        "update.skipped": "skipped_version",
    }
    assert set(_installs(house)) == {"app", "firmware", "home_assistant_core_update"}


async def test_an_area_brings_its_updates_along(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """An update entity is a configuration entity, and still found in its area.

    Through the device it updates, and labeled on its own.
    """
    garage = ar.async_get(hass).async_create("Garage")
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "thing")}
    )
    dr.async_get(hass).async_update_device(device.id, area_id=garage.id)
    entities = er.async_get(hass)
    entities.async_update_entity("update.firmware", device_id=device.id)
    firmware_entry = entities.async_get("update.firmware")
    assert firmware_entry is not None
    assert firmware_entry.entity_category is not None

    nightly = lr.async_get(hass).async_create("Nightly")
    entities.async_update_entity("update.app", labels={nightly.label_id})

    response = await async_call(
        hass,
        "install_all",
        hass_admin_user,
        area_id=garage.id,
        label_id=nightly.label_id,
    )

    assert response is not None
    assert [row["entity_id"] for row in response["installed"]] == [  # type: ignore[index,union-attr]
        "update.app",
        "update.firmware",
    ]
    assert set(_installs(house)) == {"app", "firmware"}


async def test_left_out_stays_out(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """What the call leaves out is not installed, also with all."""
    await async_call(
        hass,
        "install_all",
        hass_admin_user,
        entity_id="all",
        exclude={"entity_id": ["update.firmware"]},
    )

    assert set(_installs(house)) == {"app", "home_assistant_core_update"}


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    "target",
    [
        {"entity_id": "light.kitchen"},
        {"entity_id": "update.does_not_exist"},
        {"area_id": "nowhere"},
    ],
)
async def test_no_update_entities(
    hass: HomeAssistant, hass_admin_user: MockUser, target: dict[str, str]
) -> None:
    """A target without a single update entity is refused."""
    hass.states.async_set("light.kitchen", "on")

    with pytest.raises(ServiceValidationError) as raised:
        await async_call(hass, "install_all", hass_admin_user, **target)

    assert raised.value.translation_key == "update_no_update_entities"


async def test_for_administrators_only(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    house: dict[str, MockUpdateEntity],
) -> None:
    """Somebody who is no administrator is refused, and nothing is installed.

    Also with control of the update in their rights: Home Assistant's own
    install is for administrators only too.
    """
    hass_read_only_user.mock_policy(
        {"entities": {"entity_ids": {"update.firmware": True}}}
    )

    with pytest.raises(Unauthorized):
        await async_call(
            hass, "install_all", hass_read_only_user, entity_id="update.firmware"
        )

    assert _installs(house) == {}
