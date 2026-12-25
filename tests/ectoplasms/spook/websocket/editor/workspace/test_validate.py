"""Validation of managed documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import probatio
import pytest

from homeassistant import requirements

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    CREATE_AUTOMATION,
    CREATE_SCRIPT,
    VALIDATE,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.mark.parametrize(
    ("kind", "config"),
    [
        ("automation", CREATE_AUTOMATION["config"]),
        ("script", CREATE_SCRIPT["config"]),
        ("dashboard", {"views": [{"cards": [{"type": "custom:untouched"}]}]}),
    ],
)
async def test_validate(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    kind: str,
    config: dict[str, Any],
) -> None:
    """Checking a draft does not require opening or saving any stored document."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    module = (
        "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.validate"
    )
    lint = [
        {
            "message": "Review this field.",
            "path": ["alias"],
            "severity": "info",
            "code": "alias",
        }
    ]
    with (
        patch(f"{module}.editor_lint", return_value=lint) as check,
        patch.object(config_writing, "async_current") as read,
    ):
        result = await ask(client, {**VALIDATE, "kind": kind, "config": config})
    assert result["result"] == {"issues": lint, "truncated": False}
    read.assert_not_called()
    check.assert_called_once_with(hass, kind, config)


@pytest.mark.parametrize(
    ("kind", "config", "paths"),
    [
        (
            "automation",
            {
                "trigger": [{"platform": "state", "entity_id": "x"}],
                "action": [{"delay": "bad"}],
            },
            [["trigger", 0, "entity_id"], ["action", 0, "delay"]],
        ),
        ("script", {"sequence": [{"delay": "bad"}]}, [["sequence", 0, "delay"]]),
        ("dashboard", {"views": {}}, [["views"]]),
        ("script", {"id": "other", "sequence": []}, [["id"]]),
        (
            "scene",
            {"name": "Movie night", "entities": {"light.desk": None}},
            [["entities"]],
        ),
    ],
)
async def test_validation_errors(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    kind: str,
    config: dict[str, Any],
    paths: list[list[Any]],
) -> None:
    """Report each error on the keys submitted, including legacy automation keys."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    result = (await ask(client, {**VALIDATE, "kind": kind, "config": config}))["result"]
    assert not result["truncated"]
    assert sorted(issue["path"] for issue in result["issues"]) == sorted(paths)
    for issue in result["issues"]:
        assert issue["code"] == "invalid_config"
        assert issue["severity"] == "error"
        assert issue["message"]


async def test_validation_limits(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Do not echo a secret value or send an unbounded response."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    module = (
        "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.validate"
    )
    secret = probatio.Invalid("private value", path=["field"])
    secret.secret = True
    with (
        patch(
            f"{module}.async_check_config",
            side_effect=probatio.MultipleInvalid([secret, probatio.Invalid("x" * 600)]),
        ),
        patch(f"{module}._MAX_ISSUES", 1),
    ):
        result = (await ask(client, VALIDATE))["result"]
    assert result["truncated"]
    assert len(result["issues"]) == 1
    assert "private value" not in str(result)


@pytest.mark.parametrize("minutes", [[0, 30], None])
async def test_validator_that_crashes(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, minutes: Any
) -> None:
    """A value a validator of Home Assistant trips over is a problem to show."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    config = {
        "alias": "Hallway",
        "triggers": [{"trigger": "time_pattern", "minutes": minutes}],
        "actions": [],
    }
    result = (await ask(client, {**VALIDATE, "config": config}))["result"]
    assert [issue["code"] for issue in result["issues"]] == ["invalid_config"]
    assert "could not check" in result["issues"][0]["message"]


@pytest.mark.parametrize(
    ("alias", "codes"),
    [("Good night", []), ("Reload", ["invalid_config"])],
)
async def test_new_script(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    alias: str,
    codes: list[str],
) -> None:
    """A new script has no ID yet, and is checked under the one it would get."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    request = {
        "type": VALIDATE["type"],
        "kind": "script",
        "config": {**CREATE_SCRIPT["config"], "alias": alias},
    }
    result = (await ask(client, request))["result"]
    assert [issue["code"] for issue in result["issues"]] == codes


DEVICE = {"device_id": "abc", "domain": "hue", "type": "x"}


@pytest.mark.parametrize(
    ("kind", "config"),
    [
        (
            "automation",
            {"triggers": [{"trigger": "device", **DEVICE}], "actions": []},
        ),
        ("script", {"sequence": [DEVICE]}),
    ],
)
async def test_nothing_is_installed_unasked(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    config: dict[str, Any],
) -> None:
    """A device of an integration that is not in use waits for a yes to that one."""
    installed: list[str] = []

    async def would_install(
        _self: Any, name: str, _requirements: list[str], *_rest: Any
    ) -> None:
        installed.append(name)

    monkeypatch.setattr(hass.config, "skip_pip", False)
    monkeypatch.setattr(
        requirements.RequirementsManager, "async_process_requirements", would_install
    )
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    request = {**VALIDATE, "kind": kind, "config": config}

    needed = {"not_loaded": [{"domain": "hue", "name": "Philips Hue"}]}
    assert (await ask(client, request))["result"] == needed

    # A yes to another integration says nothing about this one.
    answer = await ask(client, {**request, "check_devices": ["zha"]})
    assert answer["result"] == needed
    assert not installed

    answer = await ask(client, {**request, "check_devices": ["hue"]})
    assert answer["result"]["issues"]
    assert "hue" in installed

    # From then on Home Assistant has it, and there is nothing to ask.
    assert "issues" in (await ask(client, request))["result"]


async def test_nothing_to_install(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A home that installs nothing by itself checks every draft."""
    monkeypatch.setattr(hass.config, "skip_pip", True)
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    config = {"triggers": [{"trigger": "device", **DEVICE}], "actions": []}
    answer = await ask(client, {**VALIDATE, "config": config})
    assert answer["result"]["issues"]
