"""Tests for device references through the device functions in templates."""

# pylint: disable=wrong-import-order,protected-access
# ruff: noqa: SLF001
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.helpers import area_registry as ar
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry

from custom_components.spook.ectoplasms.automation.repairs.unknown_device_references import (
    SpookRepair as AutomationSpookRepair,
)
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_device_references import (
    SpookRepair as LovelaceSpookRepair,
)
from custom_components.spook.ectoplasms.script.repairs.unknown_device_references import (
    SpookRepair as ScriptSpookRepair,
)
from custom_components.spook.ectoplasms.template.repairs.unknown_device_references import (
    SpookRepair as TemplateSpookRepair,
)
import pytest

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr

# Written out as the registry would hand them over, a `uuid4().hex`. A
# placeholder like `ghost_device` is not shaped like a device ID and is
# skipped before it can be reported, which is the point of that check.
_KNOWN_DEVICE = "1d2fc0cc8c2d37b91a80aba97ed69adc"
_GHOST_DEVICE = "052b668647129b431b1f10448e96e8ec"

_RAW_CONFIG = {
    "actions": [
        {
            "action": "light.turn_on",
            "target": {"entity_id": f"{{{{ device_entities('{_GHOST_DEVICE}') }}}}"},
        },
    ],
}


@pytest.mark.parametrize(
    "repair_class",
    [
        pytest.param(AutomationSpookRepair, id="automation"),
        pytest.param(ScriptSpookRepair, id="script"),
    ],
)
async def test_template_device_entities_reference_is_detected(
    hass: HomeAssistant,
    repair_class: type,
) -> None:
    """Test a stale device_entities() device ID in a template is reported."""
    repair = repair_class(hass)
    repair._known_device_ids = {_KNOWN_DEVICE}

    entity = SimpleNamespace(raw_config=_RAW_CONFIG, referenced_devices=set())

    assert await repair._async_compute_unknown_references(entity) == {_GHOST_DEVICE}


async def _unknown_devices(
    hass: HomeAssistant,
    domain: str,
    template: str,
    extra: dict[str, Any] | None = None,
) -> set[str]:
    """Set up a real automation or script using a template, and ask the repair.

    Anything in `extra`, like variables, goes into its configuration as well.
    """
    sequence = [
        {
            "action": "persistent_notification.create",
            "data": {"message": template},
        }
    ]
    if domain == "automation":
        config = {
            "automation": {
                "id": "lookup",
                "alias": "lookup",
                "triggers": [{"trigger": "event", "event_type": "go"}],
                "actions": sequence,
                **(extra or {}),
            }
        }
    else:
        config = {"script": {"lookup": {"sequence": sequence, **(extra or {})}}}

    assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()

    repair_class = (
        AutomationSpookRepair if domain == "automation" else ScriptSpookRepair
    )
    repair = repair_class(hass)
    await repair._async_setup_inspection()
    return await repair._async_compute_unknown_references(
        hass.data[domain].get_entity(f"{domain}.lookup")
    )


@pytest.mark.parametrize("domain", ["automation", "script"])
@pytest.mark.parametrize(
    "template",
    [
        f"{{{{ device_attr('{_GHOST_DEVICE}', 'name_by_user') }}}}",
        f"{{{{ is_device_attr('{_GHOST_DEVICE}', 'manufacturer', 'IKEA') }}}}",
        f'{{{{ device_name("{_GHOST_DEVICE}") }}}}',
        f"{{{{ '{_GHOST_DEVICE}' | device_attr('model') }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_name }}}}",
        f"{{{{ '{_GHOST_DEVICE}' is is_device_attr('model', 'x') }}}}",
        f"{{{{ '{_GHOST_DEVICE}' is not is_device_attr('model', 'x') }}}}",
        f"{{{{ device_attr ( '{_GHOST_DEVICE}' , 'model') }}}}",
        # A name of the template's own hides the function, not the filter or
        # the test: Jinja keeps those in registries of their own.
        f"{{% set device_name = 1 %}}{{{{ '{_GHOST_DEVICE}' | device_name }}}}",
        (
            "{% macro is_device_attr(a, b, c) %}{% endmacro %}"
            f"{{{{ '{_GHOST_DEVICE}' is is_device_attr('model', 'x') }}}}"
        ),
        f"{{{{ device_entities('{_GHOST_DEVICE}') }}}}",
        f"{{{{ device_entities ( '{_GHOST_DEVICE}' ) | list }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_entities }}}}",
        # Empty parentheses on a filter hand it nothing more.
        f"{{{{ '{_GHOST_DEVICE}' | device_entities() }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_entities ( ) | list }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_name() }}}}",
        f"{{% set device_entities = 1 %}}{{{{ '{_GHOST_DEVICE}' | device_entities }}}}",
        # The text of `raw` is a template rendered further on, an MQTT
        # discovery `value_template` for one: what it looks up is a real,
        # indirect reference (matrix row `a_lookup_in_raw`).
        f"{{% raw %}}{{{{ device_attr('{_GHOST_DEVICE}', 'name') }}}}{{% endraw %}}",
        f"{{% raw %}}{{{{ device_entities('{_GHOST_DEVICE}') }}}}{{% endraw %}}",
    ],
)
async def test_device_lookup_with_a_device_id_is_detected(
    hass: HomeAssistant, domain: str, template: str
) -> None:
    """A removed device ID handed to a device lookup function is reported."""
    assert await _unknown_devices(hass, domain, template) == {_GHOST_DEVICE}


@pytest.mark.parametrize("domain", ["automation", "script"])
@pytest.mark.parametrize(
    "template",
    [
        # An entity ID is an entity reference, not a device.
        "{{ device_attr('light.kitchen', 'name') }}",
        "{{ 'light.kitchen' | device_name }}",
        # Not shaped like a registry ID, so the lookup turns it into nothing.
        "{{ device_attr('Kitchen lamp', 'name') }}",
        "{{ is_device_attr('052B668647129B431B1F10448E96E8EC', 'model', 'x') }}",
        # A device that exists is fine.
        "{{ device_attr('KNOWN', 'name') }}",
        # Some other function that happens to end in the same name.
        f"{{{{ my_device_attr('{_GHOST_DEVICE}', 'name') }}}}",
        # Text around the expressions, or inside a string, is never called.
        f"device_attr('{_GHOST_DEVICE}', 'name') {{{{ 1 }}}}",
        f"{{{{ \"device_attr('{_GHOST_DEVICE}', 'name')\" }}}}",
        # A method of something else, spaces or not.
        f"{{{{ this . device_attr('{_GHOST_DEVICE}', 'name') }}}}",
        # A macro of the template's own, by the same name.
        (
            "{% macro device_attr(lookup, attr) %}{{ lookup }}{% endmacro %}"
            f"{{{{ device_attr('{_GHOST_DEVICE}', 'name') }}}}"
        ),
        # Only a piece of what is looked up.
        f"{{{{ device_attr('{_GHOST_DEVICE}' ~ '_x', 'name') }}}}",
        f"{{{{ 'x' '{_GHOST_DEVICE}' | device_name }}}}",
        # The same traps for `device_entities`.
        f"{{{{ my_device_entities('{_GHOST_DEVICE}') }}}}",
        f"{{{{ DEVICE_ENTITIES('{_GHOST_DEVICE}') }}}}",
        f"device_entities('{_GHOST_DEVICE}') {{{{ 1 }}}}",
        f"{{{{ \"device_entities('{_GHOST_DEVICE}')\" }}}}",
        f"{{{{ this.device_entities('{_GHOST_DEVICE}') }}}}",
        f"{{{{ this . device_entities('{_GHOST_DEVICE}') }}}}",
        (
            "{% macro device_entities(device) %}{{ device }}{% endmacro %}"
            f"{{{{ device_entities('{_GHOST_DEVICE}') }}}}"
        ),
        (
            "{% set device_entities = namespace() %}"
            f"{{{{ device_entities('{_GHOST_DEVICE}') }}}}"
        ),
        f"{{{{ device_entities('{_GHOST_DEVICE}' ~ '_x') }}}}",
        f"{{{{ 'x' '{_GHOST_DEVICE}' | device_entities }}}}",
        # It takes the device and nothing more, so these fail.
        f"{{{{ device_entities('{_GHOST_DEVICE}', 'x') }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_entities('x') }}}}",
    ],
)
async def test_device_lookup_without_an_unknown_device_id_is_not_read(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    domain: str,
    template: str,
) -> None:
    """Only a device ID that is not in the registry is reported."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    known = device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "lamp")}
    )

    assert (
        await _unknown_devices(hass, domain, template.replace("KNOWN", known.id))
        == set()
    )


# Each place a configuration gives its templates a name, as the domain it
# goes with and what goes into its configuration.
_GIVEN_NAMES = pytest.mark.parametrize(
    ("domain", "extra"),
    [
        (
            "automation",
            {
                "variables": {
                    "device_name": 1,
                    "is_device_attr": 1,
                    "device_entities": 1,
                }
            },
        ),
        (
            "script",
            {
                "variables": {
                    "device_name": 1,
                    "is_device_attr": 1,
                    "device_entities": 1,
                }
            },
        ),
        (
            "script",
            {
                "fields": {
                    "device_name": {},
                    "is_device_attr": {},
                    "device_entities": {},
                }
            },
        ),
    ],
    ids=["automation variables", "script variables", "script fields"],
)


@_GIVEN_NAMES
async def test_device_lookup_called_by_a_name_the_configuration_gives_is_not_read(
    hass: HomeAssistant, domain: str, extra: dict[str, Any]
) -> None:
    """A call by a name the configuration took over is not Home Assistant's."""
    template = (
        f"{{{{ device_name('{_GHOST_DEVICE}') }}}}"
        f"{{{{ is_device_attr('{_GHOST_DEVICE}', 'model', 'x') }}}}"
        f"{{{{ device_entities('{_GHOST_DEVICE}') }}}}"
    )

    assert await _unknown_devices(hass, domain, template, extra) == set()


@_GIVEN_NAMES
@pytest.mark.parametrize(
    "template",
    [
        f"{{{{ '{_GHOST_DEVICE}' | device_name }}}}",
        f"{{{{ '{_GHOST_DEVICE}' is is_device_attr('model', 'x') }}}}",
        f"{{{{ '{_GHOST_DEVICE}' | device_entities }}}}",
    ],
)
async def test_device_lookup_filter_or_test_the_configuration_names_is_read(
    hass: HomeAssistant, domain: str, extra: dict[str, Any], template: str
) -> None:
    """A name the configuration gives hides no filter or test.

    Its names are values handed to the template, and Jinja keeps filters
    and tests in registries of their own.
    """
    assert await _unknown_devices(hass, domain, template, extra) == {_GHOST_DEVICE}


# Areas made before Home Assistant named them after themselves have a
# `uuid4().hex` for an ID, the very shape of a device ID. #3260.
_OLD_AREA = "eedfe82c786c265b8dcf4e5c9a8bd625"

# The part of the blueprint of #3260 that matters: the area it is handed
# goes to `area_name`, which tries an area ID before anything else.
_AREA_BLUEPRINT = """
blueprint:
  name: Area Occupancy Automation
  domain: automation
  input:
    area:
      name: Area
      selector:
        area: {}
variables:
  selected_area: !input area
triggers:
  - trigger: event
    event_type: go
conditions:
  - condition: template
    value_template: |-
      {{ area_name(selected_area) in ['Dachboden'] }}
actions:
  - action: persistent_notification.create
    data:
      message: "{{ labels(selected_area) }}"
"""


async def _unknown_devices_on_the_blueprint(
    hass: HomeAssistant, tmp_path: Path, area: str
) -> set[str]:
    """Set up an automation on the area blueprint, and ask the repair."""
    hass.config.config_dir = str(tmp_path)
    blueprint = tmp_path / "blueprints" / "automation" / "mhetzi" / "presence.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(_AREA_BLUEPRINT, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "attic",
                "alias": "attic",
                "use_blueprint": {
                    "path": "mhetzi/presence.yaml",
                    "input": {"area": area},
                },
            }
        },
    )
    await hass.async_block_till_done()

    repair = AutomationSpookRepair(hass)
    await repair._async_setup_inspection()
    return await repair._async_compute_unknown_references(
        hass.data["automation"].get_entity("automation.attic")
    )


async def test_an_area_id_shaped_like_a_device_id_is_no_device(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Test an old area's ID handed to `area_name` or `labels` is the area.

    Both try the area before the device. #3260.
    """
    area_registry = ar.async_get(hass)
    with patch.object(area_registry, "_generate_id", return_value=_OLD_AREA):
        area_registry.async_create("Dachboden")

    assert await _unknown_devices_on_the_blueprint(hass, tmp_path, _OLD_AREA) == set()


async def test_a_device_id_that_no_area_has_is_still_a_device(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Test a value no area and no device has is still reported as a device."""
    assert await _unknown_devices_on_the_blueprint(hass, tmp_path, _GHOST_DEVICE) == {
        _GHOST_DEVICE
    }


@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_an_area_id_handed_to_a_device_lookup_is_still_reported(
    hass: HomeAssistant, domain: str
) -> None:
    """Test an area's ID where only a device ID goes is still reported.

    `device_attr` never tries an area, so the area does not save it.
    """
    area_registry = ar.async_get(hass)
    with patch.object(area_registry, "_generate_id", return_value=_OLD_AREA):
        area_registry.async_create("Dachboden")

    template = f"{{{{ area_name('{_OLD_AREA}') }}}}{{{{ device_attr('{_OLD_AREA}', 'name') }}}}"
    assert await _unknown_devices(hass, domain, template) == {_OLD_AREA}


@pytest.mark.parametrize(
    "repair_class",
    [
        pytest.param(AutomationSpookRepair, id="automation"),
        pytest.param(ScriptSpookRepair, id="script"),
        pytest.param(TemplateSpookRepair, id="template"),
        pytest.param(LovelaceSpookRepair, id="lovelace"),
    ],
)
def test_an_area_coming_or_going_is_worth_a_look(repair_class: type) -> None:
    """Test the device repairs look again when an area comes or goes.

    An old area's ID handed to `area_name` turns into an unknown device once
    the area is removed.
    """
    assert ar.EVENT_AREA_REGISTRY_UPDATED in repair_class.inspect_events
