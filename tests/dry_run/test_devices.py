"""Tests for what checking a draft would make Home Assistant install."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from homeassistant import requirements
from homeassistant.components.automation.config import async_validate_config_item
from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run.devices import NotLoaded, async_not_loaded

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

DEVICE: dict[str, Any] = {"device_id": "abc", "domain": "hue", "type": "x"}
TRIGGER = {"trigger": "device", **DEVICE}
CONDITION = {"condition": "device", **DEVICE}


@pytest.fixture(autouse=True)
def _installs(hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> None:
    """Let Home Assistant think it may install what is missing."""
    monkeypatch.setattr(hass.config, "skip_pip", False)


async def _steps(hass: HomeAssistant, kind: str, config: dict[str, Any]) -> list[str]:
    """Return the steps that are of a device not in use."""
    found = await async_not_loaded(hass, kind, config)
    assert len(found) <= 1
    return found[0].steps if found else []


async def test_every_place_a_device_can_be(hass: HomeAssistant) -> None:
    """Test all of them, however they are written, by their path in a trace."""
    config = {
        "trigger": [
            {"trigger": "state", "entity_id": "light.hall"},
            {"triggers": [TRIGGER, TRIGGER]},
        ],
        "condition": {"or": [CONDITION]},
        "action": [
            DEVICE,
            {
                "if": CONDITION,
                "then": [DEVICE],
                "else": [{"sequence": [DEVICE]}],
            },
            {
                "choose": [{"conditions": [CONDITION], "sequence": DEVICE}],
                "default": [DEVICE],
            },
            {"parallel": [DEVICE, {"sequence": [DEVICE]}]},
            {"repeat": {"while": [CONDITION], "sequence": [DEVICE]}},
            {"wait_for_trigger": [TRIGGER]},
        ],
    }

    assert await _steps(hass, "automation", config) == [
        "trigger/1",
        "trigger/2",
        "condition/0/conditions/0",
        "action/0",
        "action/1/if/condition/0",
        "action/1/then/0",
        "action/1/else/0/sequence/0",
        "action/2/default/0",
        "action/2/choose/0/conditions/0",
        "action/2/choose/0/sequence/0",
        "action/3/parallel/0/sequence/0",
        "action/3/parallel/1/sequence/0",
        "action/4/repeat/sequence/0",
        "action/4/repeat/while/0",
        "action/5/wait_for_trigger/0",
    ]
    assert await _steps(hass, "script", {"sequence": DEVICE}) == ["sequence/0"]


async def test_what_there_is_nothing_to_install_for(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an integration in use, one that is not there, and no device at all."""
    config = {"triggers": [TRIGGER], "actions": []}
    (found,) = await async_not_loaded(hass, "automation", config)
    assert found == NotLoaded("hue", "Philips Hue", ["trigger/0"])

    # Set up, or asked for before: Home Assistant has all it requires.
    assert await async_setup_component(hass, "light", {})
    in_use = {"triggers": [{**TRIGGER, "domain": "light"}], "actions": []}
    assert await async_not_loaded(hass, "automation", in_use) == []

    gone = {"triggers": [{**TRIGGER, "domain": "not_an_integration"}], "actions": []}
    assert await async_not_loaded(hass, "automation", gone) == []

    # Home Assistant told not to install anything does not.
    monkeypatch.setattr(hass.config, "skip_pip", True)
    assert await async_not_loaded(hass, "automation", config) == []


@pytest.mark.parametrize(
    "config",
    [
        {},
        {"triggers": "x", "actions": 5, "conditions": [None, "{{ x }}"]},
        {"actions": [{"choose": "x", "repeat": 1, "parallel": {}, "if": None}]},
        {"triggers": [{**TRIGGER, "domain": 5}]},
        {"use_blueprint": {"path": "gone.yaml"}},
    ],
)
async def test_a_draft_that_is_wrong_in_any_way(
    hass: HomeAssistant, config: dict[str, Any]
) -> None:
    """Test it only looks, and leaves what is wrong to the check."""
    assert await async_not_loaded(hass, "automation", config) == []


async def test_a_device_in_a_blueprint(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Test the blueprint is read, with the inputs filled in."""
    monkeypatch.setattr(hass.config, "config_dir", str(tmp_path))
    blueprint = tmp_path / "blueprints/automation/spook/device.yaml"

    def _write() -> None:
        blueprint.parent.mkdir(parents=True)
        blueprint.write_text(
            "blueprint:\n  name: Device\n  domain: automation\n"
            "  input:\n    device:\n"
            "triggers:\n  - trigger: device\n    device_id: !input device\n"
            "    domain: hue\n    type: x\nactions: []\n"
        )

    await hass.async_add_executor_job(_write)

    config = {
        "use_blueprint": {"path": "spook/device.yaml", "input": {"device": "abc"}}
    }
    assert await _steps(hass, "automation", config) == ["trigger/0"]


async def test_home_assistant_installs_what_this_asks_about(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test Home Assistant still does what the module says it does.

    It is not ours to know: when it no longer installs anything here, or
    remembers what it has another way, this says so.
    """
    installed: list[str] = []

    async def _would_install(
        _self: Any, name: str, _requirements: list[str], *_rest: Any
    ) -> None:
        installed.append(name)

    monkeypatch.setattr(
        requirements.RequirementsManager, "async_process_requirements", _would_install
    )
    config = {"triggers": [TRIGGER], "actions": []}
    assert await _steps(hass, "automation", config) == ["trigger/0"]

    with pytest.raises(Exception, match=r".*"):
        await async_validate_config_item(hass, "x", dict(config))
    assert "hue" in installed

    # And from then on it has it.
    assert await _steps(hass, "automation", config) == []
