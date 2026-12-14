"""Tests for the name of a file in the data of an action.

`doorbell.jpg` is shaped like an entity ID, and was reported as an entity
nobody has (#3161). Where an action takes the name of a file, it is one.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.util.yaml import parse_yaml

from custom_components.spook.ectoplasms.automation.repairs.unknown_entity_references import (
    extract_entities_from_automation_config,
)
from custom_components.spook.templates.reading import entity_ids_in_template
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# The action of #3161, as it was reported.
_EMAIL = """
action: smtp.send_message
data:
  attachments: >-
    {{ [{'content_id': 'fish_tank_sump_warning',
         'filename': 'fish_tank_sump_warning.jpg',
         'media_source': {
           'media_content_id': 'media-source://camera/camera.example_webcam',
           'media_content_type': 'image/jpeg'}}]
       if snapshot_available else [] }}
"""


async def _named(hass: HomeAssistant, *actions: dict[str, Any]) -> set[str]:
    """Return the entities an automation with these actions names."""
    return await extract_entities_from_automation_config(
        hass, {"actions": list(actions)}
    )


async def test_an_attachment_is_no_entity(hass: HomeAssistant) -> None:
    """The name of an attachment, in a list a template builds (#3161)."""
    assert await _named(hass, parse_yaml(_EMAIL)) == set()


@pytest.mark.parametrize(
    "data",
    [
        {"filename": "camera.jpg"},
        {"filename": ["camera.jpg", "light.png"]},
        {"filename": "{{ 'doorbell.jpg' if rang else 'camera.jpg' }}"},
    ],
)
async def test_the_name_of_a_file_is_no_entity(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Written out, or by a template."""
    assert await _named(hass, {"action": "smtp.send_message", "data": data}) == set()


def test_a_file_a_variable_holds_is_no_entity() -> None:
    """A mapping a variable holds is read like one written in the template."""
    attached = {"filename": "camera.jpg", "camera": "camera.gone"}

    assert entity_ids_in_template(
        "{{ attached }}", written_is_reference=True, given={"attached": (attached,)}
    ) == {"camera.gone"}


@pytest.mark.parametrize(
    "data",
    [
        # Next to the name of a file, and looked up to make one.
        {"attachments": "{{ [{'filename': 'camera.jpg', 'camera': 'camera.gone'}] }}"},
        {"filename": "{{ states('camera.gone') }}.jpg"},
        {"filename": ["camera.jpg", "{{ states('camera.gone') }}"]},
        {"attachments": "{{ [{'filename': states('camera.gone')}] }}"},
        # What the key is called says it, not what the value ends with.
        {"camera": "camera.gone", "filename": "camera.jpg"},
    ],
)
async def test_an_entity_next_to_a_file_is_still_found(
    hass: HomeAssistant, data: dict[str, Any]
) -> None:
    """Only the name of the file is left out."""
    assert await _named(hass, {"action": "smtp.send_message", "data": data}) == {
        "camera.gone"
    }


async def test_an_entity_named_like_a_file_is_still_found(hass: HomeAssistant) -> None:
    """Under any other key, it is an entity whatever it ends with."""
    action = {
        "action": "script.print",
        "data": {
            "content_id": "light.gone",
            "first": "sensor.pdf",
            "second": "{{ 'camera.jpg' }}",
        },
    }

    assert await _named(hass, action) == {"light.gone", "sensor.pdf", "camera.jpg"}


@pytest.mark.parametrize("data_key", ["data", "data_template"])
@pytest.mark.parametrize(
    ("filename", "named"),
    [
        ("camera.jpg", set()),
        (["camera.jpg", "light.png"], set()),
        ("{{ 'doorbell.jpg' if rang else 'camera.jpg' }}", set()),
        ("{{ states('camera.gone') }}.jpg", {"camera.gone"}),
        (["camera.jpg", "{{ states('camera.gone') }}"], {"camera.gone"}),
    ],
)
async def test_a_file_handed_to_a_script_is_no_entity(
    hass: HomeAssistant, data_key: str, filename: Any, named: set[str]
) -> None:
    """`script.turn_on` hands on the same fields, one level deeper."""
    action = {
        "action": "script.turn_on",
        "target": {"entity_id": "script.print"},
        data_key: {"variables": {"filename": filename, "light": "light.gone"}},
    }

    assert await _named(hass, action) == {"script.print", "light.gone"} | named
