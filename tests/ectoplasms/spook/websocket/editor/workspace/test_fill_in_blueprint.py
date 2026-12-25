"""An automation or script of a blueprint, written out in full."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.auth.const import GROUP_ID_READ_ONLY

from custom_components.spook.ectoplasms.spook.editor.blueprints import BlueprintError
from custom_components.spook.ectoplasms.spook.websocket.editor.workspace import (
    fill_in_blueprint,
)
from tests.ectoplasms.spook.websocket.editor.requests import (
    CHECK,
    FILL_IN_BLUEPRINT,
    ask,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

MOTION = """blueprint:
  name: Motion
  domain: automation
  input:
    lamps:
      default: [light.hall, light.stairs]
    more:
      name: More
      input:
        wait:
          default: 30
        who:
          name: Who
mode: restart
max: 4
variables:
  seconds: !input wait
  days: {0: monday}
  since: 2026-01-01
triggers:
  - trigger: state
    entity_id: !input lamps
conditions:
  - "{{ seconds > 10 and who == 'x' }}"
actions:
  - delay:
      seconds: !input wait
  - action: notify.send
    data:
      message: !input who
"""
SCRIPT = """blueprint:
  name: Hello
  domain: script
  input:
    text:
sequence:
  - action: notify.send
    data:
      message: !input text
"""


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    editor_home: ConfigEntry,
) -> MockHAClientWebSocket:
    """Connect an editor to a home with a blueprint of each kind."""
    _ = editor_home

    def write() -> None:
        folder = Path(hass.config.path("blueprints"))
        for path, text in (
            ("automation/motion.yaml", MOTION),
            ("script/hello.yaml", SCRIPT),
        ):
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            (folder / path).write_text(text, encoding="utf-8")

    await hass.async_add_executor_job(write)
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


async def _fill_in(
    client: MockHAClientWebSocket,
    path: str,
    inputs: dict[str, Any],
    kind: str = "automation",
    **more: Any,
) -> dict[str, Any]:
    """Ask for the whole of one that uses a blueprint."""
    config = {"use_blueprint": {"path": path, "input": inputs}, **more}
    return await ask(client, {**FILL_IN_BLUEPRINT, "kind": kind, "config": config})


async def test_filled_in(client: MockHAClientWebSocket) -> None:
    """Defaults, inputs in a section, and what the automation sets itself."""
    result = await _fill_in(
        client, "motion.yaml", {"who": "me"}, alias="Hall", mode="single"
    )

    config = result["result"]["config"]
    assert "blueprint" not in config
    assert "use_blueprint" not in config
    assert config["alias"] == "Hall"
    # Its own goes over that of the blueprint, and the rest comes along.
    assert config["mode"] == "single"
    assert config["max"] == 4  # noqa: PLR2004
    assert config["triggers"][0]["entity_id"] == ["light.hall", "light.stairs"]
    assert config["variables"]["seconds"] == 30  # noqa: PLR2004
    assert config["actions"][0] == {"delay": {"seconds": 30}}
    assert config["actions"][1]["data"] == {"message": "me"}


async def test_what_a_save_does_not_keep(client: MockHAClientWebSocket) -> None:
    """A key that is a number and a date become text, and that is said."""
    result = await _fill_in(client, "motion.yaml", {"who": "me"})

    assert result["result"]["not_kept"] == ["variables.days.0", "variables.since"]


async def test_script(client: MockHAClientWebSocket) -> None:
    """One of a script, with an input that is empty on purpose."""
    result = await _fill_in(client, "hello.yaml", {"text": None}, "script")

    assert result["result"] == {
        "config": {"sequence": [{"action": "notify.send", "data": {"message": None}}]},
        "not_kept": [],
    }


@pytest.mark.parametrize(
    ("path", "inputs"),
    [
        ("gone.yaml", {}),
        # Without a value for an input that has no default.
        ("motion.yaml", {}),
        ("../secrets.yaml", {}),
    ],
)
async def test_cannot(
    client: MockHAClientWebSocket, path: str, inputs: dict[str, Any]
) -> None:
    """Home Assistant says what is wrong, and nothing is half filled in."""
    result = await _fill_in(client, path, inputs)

    assert list(result["result"]) == ["problem"]
    assert result["result"]["problem"]


async def test_as_the_home_runs_it(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """A file that is gone or changed since is not what the home runs."""
    before = await _fill_in(client, "motion.yaml", {"who": "me"})
    path = Path(hass.config.path("blueprints/automation/motion.yaml"))
    await hass.async_add_executor_job(path.unlink)

    after = await _fill_in(client, "motion.yaml", {"who": "me"})

    assert after["result"] == before["result"]


async def test_rights_lost_meanwhile(
    client: MockHAClientWebSocket, hass_admin_user: User
) -> None:
    """What is wrong with a blueprint is for administrators too."""

    async def fail(hass: HomeAssistant, *_: Any) -> None:
        await hass.auth.async_update_user(
            hass_admin_user, group_ids=[GROUP_ID_READ_ONLY]
        )
        raise BlueprintError

    with patch.object(fill_in_blueprint, "async_fill_in", fail):
        result = await _fill_in(client, "motion.yaml", {})

    assert result["error"]["code"] == "unauthorized"


async def test_unsaved(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    """One that is only text yet is filled in the same way, and not saved."""
    saved = await _fill_in(client, "motion.yaml", {"who": "me"})

    result = await ask(
        client,
        {
            **FILL_IN_BLUEPRINT,
            "config": {"use_blueprint": {"path": "new.yaml", "input": {"who": "me"}}},
            "blueprint": MOTION,
        },
    )

    assert result["result"] == saved["result"]
    file = Path(hass.config.path("blueprints/automation/new.yaml"))
    assert not await hass.async_add_executor_job(file.exists)


@pytest.mark.parametrize(
    ("text", "problem"),
    [
        # Nobody reads a file of the home this way.
        (MOTION + "extra: !include secrets.yaml\n", "!include"),
        (MOTION + "extra: !secret password\n", "!secret"),
        (MOTION + "extra: !<!include> secrets.yaml\n", "!include"),
        (MOTION + "extra: !!python/name:os.system\n", "python"),
        (MOTION + "extra: !input gone\n", "gone"),
        (SCRIPT, "script"),
        ("- one\n- two\n", "not a blueprint"),
        ("one: [two\n", "expected"),
    ],
)
async def test_unsaved_cannot(
    client: MockHAClientWebSocket, text: str, problem: str
) -> None:
    """What is wrong with the text is an answer, like for one in the home."""
    result = await ask(
        client,
        {
            **FILL_IN_BLUEPRINT,
            "config": {"use_blueprint": {"path": "new.yaml", "input": {"who": "me"}}},
            "blueprint": text,
        },
    )

    assert list(result["result"]) == ["problem"]
    assert problem in result["result"]["problem"]


async def test_unsaved_without_its_inputs(client: MockHAClientWebSocket) -> None:
    """The automation can be wrong as well, and that is no crash."""
    for use in ({"path": "new.yaml", "input": {}}, {"input": {"who": "me"}}):
        result = await ask(
            client,
            {
                **FILL_IN_BLUEPRINT,
                "config": {"use_blueprint": use},
                "blueprint": MOTION,
            },
        )

        assert list(result["result"]) == ["problem"]
        assert result["result"]["problem"]
