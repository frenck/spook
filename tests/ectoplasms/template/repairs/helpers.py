"""Template helpers and blueprints, the way the template repair tests set them up."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# The start of a blueprint picking one of two ways with a template in
# `enabled`, driven by an input. The way not picked never runs. Each test
# adds the steps it switches with `way`, under `actions:`.
PICK_BLUEPRINT_START = """
blueprint:
  name: Pick
  domain: template
  input:
    way:
      default: first
variables:
  way: !input way
triggers:
  - trigger: event
    event_type: spook_test
actions:
"""


def add_sensor_helper(
    hass: HomeAssistant, state: str, **options: Any
) -> MockConfigEntry:
    """Add a template sensor helper, the way the UI stores one."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted",
        options={
            "name": "Haunted",
            "template_type": "sensor",
            "state": state,
            **options,
        },
    )
    entry.add_to_hass(hass)
    return entry


def add_switch_helper(
    hass: HomeAssistant,
    turn_on: list[dict[str, Any]],
    *,
    value_template: str = "{{ true }}",
) -> MockConfigEntry:
    """Add a template switch helper with actions, the way the UI stores one."""
    entry = MockConfigEntry(
        domain="template",
        title="Haunted switch",
        options={
            "name": "Haunted switch",
            "template_type": "switch",
            "value_template": value_template,
            "turn_on": turn_on,
            "turn_off": [],
        },
    )
    entry.add_to_hass(hass)
    return entry
