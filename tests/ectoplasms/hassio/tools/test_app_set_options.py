"""Tests for the spook__app_set_options tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING

from aiohasupervisor import SupervisorError

from custom_components.spook.system.apps import MASK
import pytest
from tests.ectoplasms.hassio.conftest import humanized, installed_app, offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.hassio.conftest import CallTool, Supervisor

_NAME = "spook__app_set_options"


@pytest.fixture
def mosquitto(supervisor: Supervisor) -> Supervisor:
    """Install the Mosquitto broker, running, with a login and a password."""
    supervisor.installed["core_mosquitto"] = installed_app(
        "core_mosquitto",
        "Mosquitto broker",
        options={
            "logins": [{"username": "frenck", "password": "hunter2"}],
            "certfile": "fullchain.pem",
            "password": "s3cret",
            "debug": False,
        },
        schema=[
            {
                "name": "logins",
                "type": "schema",
                "optional": True,
                "multiple": True,
                "schema": [
                    {"name": "username", "required": True, "type": "string"},
                    {
                        "name": "password",
                        "required": True,
                        "type": "string",
                        "format": "password",
                    },
                ],
            },
            {"name": "certfile", "required": True, "type": "string"},
            {
                "name": "password",
                "required": True,
                "type": "string",
                "format": "password",
            },
            {"name": "debug", "required": True, "type": "boolean"},
        ],
    )
    return supervisor


@pytest.mark.usefixtures("supervisor")
def test_offered_with_the_supervisor(hass: HomeAssistant) -> None:
    """Test the tool is handed out once the Supervisor integration is loaded."""
    assert _NAME in offered(hass)


async def test_partial_change_keeps_the_rest(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test only the options given change, the others are sent as they were."""
    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", options={"debug": True}
    )

    assert not result.error
    assert result.data["saved"] is True
    assert result.data["options"] == {
        "debug": {"before": False, "after": True, "changed": True}
    }
    assert mosquitto.written == [
        (
            "set_addon_options",
            "core_mosquitto",
            {
                "options": {
                    "logins": [{"username": "frenck", "password": "hunter2"}],
                    "certfile": "fullchain.pem",
                    "password": "s3cret",
                    "debug": True,
                }
            },
        )
    ]


async def test_secrets_masked_before_and_after(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a changed secret is told as changed, never shown."""
    result = await call(
        _NAME,
        hass_admin_user,
        app="Mosquitto broker",
        options={
            "password": "n3w",
            "logins": [{"username": "frenck", "password": "hunter3"}],
        },
    )

    assert not result.error
    assert result.data["options"]["password"] == {
        "before": MASK,
        "after": MASK,
        "changed": True,
    }
    assert result.data["options"]["logins"]["after"] == [
        {"username": "frenck", "password": MASK}
    ]
    assert mosquitto.installed["core_mosquitto"].options["password"] == "n3w"  # noqa: S105
    for secret in ("s3cret", "n3w", "hunter2", "hunter3"):
        assert secret not in repr(result.data)


async def test_running_app_needs_a_restart(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a running app is said to need a restart, and stopped one is not."""
    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", options={"debug": True}
    )
    assert "hassio.app_restart" in result.data["restart_note"]
    assert "pwned_note" not in result.data

    mosquitto.installed["core_ssh"] = installed_app(
        "core_ssh",
        "Terminal & SSH",
        state="stopped",
        options={"debug": False},
        schema=[{"name": "debug", "required": True, "type": "boolean"}],
    )
    result = await call(_NAME, hass_admin_user, app="core_ssh", options={"debug": True})
    assert not result.error
    assert "restart_note" not in result.data


@pytest.mark.parametrize(
    "options",
    [
        {"password": MASK},
        {"logins": [{"username": "frenck", "password": MASK}]},
    ],
)
async def test_masked_secret_kept(
    hass_admin_user: MockUser,
    call: CallTool,
    mosquitto: Supervisor,
    options: dict[str, object],
) -> None:
    """Test a masked secret sent back keeps the secret that is there."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto", options=options)

    assert not result.error
    [(_, _, sent)] = mosquitto.written
    assert sent["options"]["password"] == "s3cret"  # noqa: S105
    assert sent["options"]["logins"] == [{"username": "frenck", "password": "hunter2"}]
    assert "s3cret" not in repr(result.data)
    assert "hunter2" not in repr(result.data)


async def test_add_a_login_keeps_the_first_password(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a second login is added without typing the first password again."""
    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={
            "logins": [
                {"username": "frenck", "password": MASK},
                {"username": "paulus", "password": "ha-rocks"},
            ]
        },
    )

    assert not result.error
    [(_, _, sent)] = mosquitto.written
    assert sent["options"]["logins"] == [
        {"username": "frenck", "password": "hunter2"},
        {"username": "paulus", "password": "ha-rocks"},
    ]
    assert result.data["options"]["logins"]["after"] == [
        {"username": "frenck", "password": MASK},
        {"username": "paulus", "password": MASK},
    ]
    assert "hunter2" not in repr(result.data)
    assert "ha-rocks" not in repr(result.data)


async def test_reordered_login_refused(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a mask at a place that now holds another login is refused.

    Taken by its place, it would hand the password of one login to another.
    """
    mosquitto.installed["core_mosquitto"] = replace(
        mosquitto.installed["core_mosquitto"],
        options={
            **mosquitto.installed["core_mosquitto"].options,
            "logins": [
                {"username": "frenck", "password": "hunter2"},
                {"username": "paulus", "password": "ha-rocks"},
            ],
        },
    )

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={
            "logins": [
                {"username": "paulus", "password": MASK},
                {"username": "frenck", "password": MASK},
            ]
        },
    )

    assert result.error
    assert "logins[0] holds the mask, but is not the item" in result.data["error"]
    assert mosquitto.written == []


async def test_dropped_secret_refused(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a secret left out of a list item is refused, not cleared."""
    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={"logins": [{"username": "frenck"}]},
    )

    assert result.error
    assert "logins[0].password is left out" in result.data["error"]
    # The schema requires it: clearing it is no way out.
    assert "Send the mask '**********' to keep it." in result.data["error"]
    assert "empty string" not in result.data["error"]
    assert mosquitto.written == []


async def test_dropped_optional_secret_may_be_cleared(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an optional secret left out of a group says how to clear it."""
    supervisor.installed["local_thing"] = installed_app(
        "local_thing",
        "Thing",
        options={"mqtt": {"server": "mqtt://broker", "password": "hunter2"}},
        schema=[
            {
                "name": "mqtt",
                "type": "schema",
                "optional": True,
                "schema": [
                    {"name": "server", "required": True, "type": "string"},
                    {
                        "name": "password",
                        "optional": True,
                        "type": "string",
                        "format": "password",
                    },
                ],
            }
        ],
    )

    result = await call(
        _NAME,
        hass_admin_user,
        app="local_thing",
        options={"mqtt": {"server": "mqtt://other"}},
    )
    assert result.error
    assert "mqtt.password is left out" in result.data["error"]
    assert "or an empty string to clear it" in result.data["error"]
    assert supervisor.written == []

    result = await call(
        _NAME,
        hass_admin_user,
        app="local_thing",
        options={"mqtt": {"server": "mqtt://other", "password": MASK}},
    )
    assert not result.error
    assert supervisor.installed["local_thing"].options["mqtt"] == {
        "server": "mqtt://other",
        "password": "hunter2",
    }


async def test_mask_without_a_secret_refused(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a mask where no secret is set now is refused: there is nothing to keep."""
    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={
            "logins": [
                {"username": "frenck", "password": MASK},
                {"username": "paulus", "password": MASK},
            ]
        },
    )

    assert result.error
    assert "logins[1] holds the mask" in result.data["error"]
    assert mosquitto.written == []


async def test_invalid_refused_with_the_reason(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test options the Supervisor does not take are refused with its reason.

    Its reason quotes every option it checked, raw: none of the secrets in
    them reaches the answer.
    """
    mosquitto.invalid["core_mosquitto"] = "expected boolean for dictionary value"

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={"debug": "maybe", "password": "n3w-s3cret"},
    )

    assert result.error
    assert "expected boolean for dictionary value" in result.data["error"]
    for secret in ("s3cret", "n3w-s3cret", "hunter2"):
        assert secret not in repr(result.data)
    assert "Got" not in result.data["error"]
    assert mosquitto.written == []


@pytest.mark.parametrize(
    ("options", "path"),
    [
        ({"colour": "blue"}, "colour"),
        (
            {"logins": [{"username": "a", "password": "b", "role": "x"}]},
            "logins[0].role",
        ),
    ],
)
async def test_unknown_option_refused(
    hass_admin_user: MockUser,
    call: CallTool,
    mosquitto: Supervisor,
    options: dict[str, object],
    path: str,
) -> None:
    """Test an option the app does not have is refused, not dropped."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto", options=options)

    assert result.error
    assert path in result.data["error"]
    assert mosquitto.written == []


async def test_no_schema_refused(
    hass_admin_user: MockUser, call: CallTool, supervisor: Supervisor
) -> None:
    """Test an app without a schema is refused: the Supervisor saves nothing."""
    supervisor.installed["local_thing"] = installed_app(
        "local_thing", "Thing", schema=None, options={"a": 1}
    )

    result = await call(_NAME, hass_admin_user, app="local_thing", options={"a": 2})

    assert result.error
    assert "does not describe its options" in result.data["error"]
    assert supervisor.written == []


@pytest.mark.parametrize(
    ("pwned", "said"), [(True, "leaked passwords"), (None, "could not check")]
)
async def test_pwned_said(
    hass_admin_user: MockUser,
    call: CallTool,
    mosquitto: Supervisor,
    pwned: bool | None,  # noqa: FBT001
    said: str,
) -> None:
    """Test a leaked password is saved, as on the app's page, and said."""
    mosquitto.pwned["core_mosquitto"] = pwned

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", options={"password": "123456"}
    )

    assert not result.error
    assert said in result.data["pwned_note"]
    assert mosquitto.installed["core_mosquitto"].options["password"] == "123456"  # noqa: S105


async def test_changed_while_checking_is_not_overwritten(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test options someone saved during the check are not overwritten."""

    def _someone_saves() -> None:
        mosquitto.installed["core_mosquitto"] = installed_app(
            "core_mosquitto",
            "Mosquitto broker",
            options={"certfile": "other.pem"},
            schema=mosquitto.installed["core_mosquitto"].schema,
        )

    mosquitto.while_validating = _someone_saves

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", options={"debug": True}
    )

    assert result.error
    assert "changed while" in result.data["error"]
    assert mosquitto.written == []


@pytest.mark.usefixtures("mosquitto")
async def test_empty_options_refused(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test asking to change nothing is said, not saved."""
    result = await call(_NAME, hass_admin_user, app="core_mosquitto", options={})

    assert result.error
    assert "Nothing to change" in result.data["error"]


@pytest.mark.usefixtures("mosquitto")
async def test_unknown_app(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test an app nothing goes by is an error, with what is close."""
    result = await call(_NAME, hass_admin_user, app="mosquito", options={"debug": True})

    assert result.error
    assert result.data["did_you_mean"] == [
        {"slug": "core_mosquitto", "name": "Mosquitto broker"}
    ]


async def test_not_for_non_administrators(
    hass_read_only_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a user who is not an administrator changes nothing."""
    result = await call(
        _NAME, hass_read_only_user, app="core_mosquitto", options={"debug": True}
    )

    assert result.error
    assert "administrators" in result.data["error"]
    assert mosquitto.written == []


async def test_no_user_changes_nothing(call: CallTool, mosquitto: Supervisor) -> None:
    """Test a request without a user changes nothing."""
    result = await call(_NAME, None, app="core_mosquitto", options={"debug": True})

    assert result.error
    assert mosquitto.written == []


async def test_supervisor_failure_surfaces(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a save the Supervisor fails is an error, not a success."""
    mosquitto.failing_writes["set_addon_options"] = SupervisorError("Disk full")

    result = await call(
        _NAME, hass_admin_user, app="core_mosquitto", options={"debug": True}
    )

    assert result.error
    assert "could not set the app's options: Disk full" in result.data["error"]


async def test_failing_write_leaks_no_secret(
    hass_admin_user: MockUser, call: CallTool, mosquitto: Supervisor
) -> None:
    """Test a save the Supervisor refuses, quoting the options, shows no secret."""
    options = {
        **mosquitto.installed["core_mosquitto"].options,
        "password": "n3w-s3cret",
    }
    mosquitto.failing_writes["set_addon_options"] = SupervisorError(
        "App core_mosquitto has invalid options: "
        + humanized("Missing option 'keyfile' in root", options)
    )

    result = await call(
        _NAME,
        hass_admin_user,
        app="core_mosquitto",
        options={"password": "n3w-s3cret"},
    )

    assert result.error
    assert "Missing option 'keyfile' in root" in result.data["error"]
    for secret in ("s3cret", "n3w-s3cret", "hunter2"):
        assert secret not in repr(result.data)
