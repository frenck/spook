"""Tests for what a template in the data of an action writes out.

`image_1.png` is shaped like an entity ID, and was reported as an entity
nobody has when a template picked it (#3238). Written out plainly it never
was: a plain value has to be under a domain of entities. A template that
writes it out is held to that same rule. What a template looks up is not.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.util.yaml import parse_yaml

from custom_components.spook.ectoplasms.automation.repairs.unknown_entity_references import (
    extract_entities_from_automation_config,
)
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# The action of #3238, as it was reported.
_RANDOM_IMAGE = """
action: input_text.set_value
target:
  entity_id: input_text.example_image
data:
  value: >
    {{ ["image_1.png", "image_2.png"] | random }}
"""


async def _named(hass: HomeAssistant, *actions: dict[str, Any]) -> set[str]:
    """Return the entities an automation with these actions names."""
    return await extract_entities_from_automation_config(
        hass, {"actions": list(actions)}
    )


async def test_a_picked_file_is_no_entity(hass: HomeAssistant) -> None:
    """The names of files, in a list a template picks from (#3238)."""
    assert await _named(hass, parse_yaml(_RANDOM_IMAGE)) == {"input_text.example_image"}


@pytest.mark.parametrize(
    "value",
    [
        "image_1.png",
        "{{ 'image_1.png' }}",
        "{{ 'image_1.png' if day else 'image_2.png' }}",
        "{{ pictures | random }}",
    ],
)
async def test_written_out_under_no_entity_domain(
    hass: HomeAssistant, value: str
) -> None:
    """Plainly or by a template, the same text names the same nothing."""
    pictures = {"variables": {"pictures": ["image_1.png", "image_2.png"]}}
    action = {"action": "input_text.set_value", "data": {"value": value}}

    assert await _named(hass, pictures, action) == set()


@pytest.mark.parametrize(
    ("value", "named"),
    [
        # Written out under a domain of entities, it is one, as it is plainly.
        ("{{ 'light.gone' }}", {"light.gone"}),
        ("{{ ['light.gone', 'image_1.png'] | random }}", {"light.gone"}),
        # Looked up, it is an entity whatever its domain is.
        ("{{ states('custom.gone') }}", {"custom.gone"}),
        ("{{ state_attr('custom.gone', 'picture') }}", {"custom.gone"}),
    ],
)
async def test_an_entity_is_still_found(
    hass: HomeAssistant, value: str, named: set[str]
) -> None:
    """Only what is written out under no domain of entities is left out."""
    action = {"action": "input_text.set_value", "data": {"value": value}}

    assert await _named(hass, action) == named
