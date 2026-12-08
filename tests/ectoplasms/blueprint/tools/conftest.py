"""A house with blueprints, and automations and scripts made from them.

The configuration folder the way Home Assistant makes one: the editor's
files included from `configuration.yaml`, and one automation written by
hand in a package. Home Assistant loads it all and reloads it from there,
so every save is read back by Home Assistant itself.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

from homeassistant.config import async_hass_config_yaml
from homeassistant.core import Context
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.const import DOMAIN
import pytest

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

MOTION_LIGHT_PATH = "frenck/motion_light.yaml"
IMPORTED_PATH = "someone/imported.yaml"
UNUSED_PATH = "frenck/unused.yaml"
IMPORTED_FROM = "https://example.com/blueprints/imported.yaml"

MOTION_LIGHT = """\
blueprint:
  name: Motion light
  author: Frenck
  domain: automation
  input:
    motion_entity:
      name: Motion sensor
    light_target:
      name: Light
    wait_time:
      name: Wait time
      default: 120
triggers:
  - trigger: state
    entity_id: !input motion_entity
    to: "on"
actions:
  - action: light.turn_on
    target:
      entity_id: !input light_target
  - delay:
      seconds: !input wait_time
  - action: light.turn_off
    target:
      entity_id: !input light_target
mode: restart
"""

IMPORTED = f"""\
blueprint:
  name: Imported notification
  domain: script
  source_url: {IMPORTED_FROM}
  input:
    message:
      name: Message
sequence:
  - action: persistent_notification.create
    data:
      message: !input message
"""

UNUSED = MOTION_LIGHT.replace("name: Motion light", "name: Unused light")

_CONFIGURATION = """
homeassistant:
  packages:
    hallway: !include hallway.yaml
automation: !include automations.yaml
script: !include scripts.yaml
"""

# Made from the blueprint too, but written by hand.
_HALLWAY = f"""
automation:
  - id: hand_written_motion
    alias: Hand-written motion light
    use_blueprint:
      path: {MOTION_LIGHT_PATH}
      input:
        motion_entity: binary_sensor.attic
        light_target: light.attic
"""

_AUTOMATIONS = f"""
- id: "1700000000000"
  alias: Kitchen motion light
  description: Lights the kitchen when someone walks in.
  use_blueprint:
    path: {MOTION_LIGHT_PATH}
    input:
      motion_entity: binary_sensor.kitchen
      light_target: light.kitchen
- id: "1700000000001"
  alias: Plain automation
  triggers:
    - trigger: state
      entity_id: binary_sensor.kitchen
  actions:
    - action: light.turn_on
      target:
        entity_id: light.kitchen
"""

_SCRIPTS = f"""
notify_me:
  alias: Notify me
  use_blueprint:
    path: {IMPORTED_PATH}
    input:
      message: Boo
"""


def blueprint_file(hass: HomeAssistant, domain: str, path: str) -> Path:
    """Return the file of a blueprint in the configuration folder."""
    return Path(hass.config.path("blueprints", domain, path))


def write_blueprint(hass: HomeAssistant, domain: str, path: str, text: str) -> None:
    """Put a blueprint in the blueprint folder, the way a person adds one."""
    file = blueprint_file(hass, domain, path)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def editor_file(hass: HomeAssistant, name: str) -> Any:
    """Return what one of the editor's files holds now."""
    return load_yaml(hass.config.path(name))


def _write_house(hass: HomeAssistant) -> None:
    """Write the configuration folder, blueprints and all."""
    for name, contents in {
        "configuration.yaml": _CONFIGURATION,
        "hallway.yaml": _HALLWAY,
        "automations.yaml": _AUTOMATIONS,
        "scripts.yaml": _SCRIPTS,
    }.items():
        Path(hass.config.path(name)).write_text(contents, encoding="utf-8")

    write_blueprint(hass, "automation", MOTION_LIGHT_PATH, MOTION_LIGHT)
    write_blueprint(hass, "automation", UNUSED_PATH, UNUSED)
    write_blueprint(hass, "script", IMPORTED_PATH, IMPORTED)


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant) -> None:
    """Write the configuration folder, load it, and find Spook's tools."""
    _write_house(hass)

    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script"):
        assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()

    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)


async def call(
    hass: HomeAssistant, name: str, user: MockUser | None, **tool_args: Any
) -> ToolResult:
    """Call one of Spook's tools the way Home Assistant would."""
    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == name
    )
    result = await tool.async_call(
        hass,
        ToolInput(tool_name=name, tool_args=tool_args),
        LLMContext(
            platform="test",
            context=None if user is None else Context(user_id=user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )
    await hass.async_block_till_done()
    return result
