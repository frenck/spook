"""Tests for what a template hands its lookups only behind an `if`.

Automations and scripts as people wrote them, where the repairs reported an
area, a floor or a label that never reaches the lookup: an empty string a
variable falls back to (#3159), and a target whose key says which lookup its
value goes to (#3165). And the same ones with something in them that really
is gone, which has to stay reported.
"""

# pylint: disable=protected-access,wrong-import-order
# ruff: noqa: SLF001
from __future__ import annotations

import importlib
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import parse_yaml

from custom_components.spook.dashboards.extraction import (
    extract_markdown_areas_from_dashboard_node,
    extract_markdown_floors_from_dashboard_node,
    extract_markdown_labels_from_dashboard_node,
)
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.templates.reading import (
    device_ids_in_reading,
    entity_ids_in_reading,
    read_template,
    registry_lookups_in_reading,
)
import pytest

if TYPE_CHECKING:
    from jinja2 import nodes

    from homeassistant.core import HomeAssistant

_KINDS = ("area", "device", "entity", "floor", "label")

# The script of #3159, as it was reported.
_ROOM_OF_A_VOICE_COMMAND = """
alias: Work out the room for a voice command
fields:
  device:
    name: Device ID
    required: false
    selector:
      text: {}
  sentence:
    name: Sentence
    required: false
    selector:
      text: {}
mode: parallel
max: 10
sequence:
  - variables:
      dev: "{{ device | default('', true) }}"
      spoken: "{{ sentence | default('', true) | string | lower }}"
  - alias: "Room: spoken room first, otherwise the area of the device"
    variables:
      room: >-
        {% set a = area_id(dev) if dev else '' %}{{ 'living' if 'living room' in spoken
        else 'downstairs' if ('downstairs' in spoken or 'basement' in spoken)
        else ('living' if a == 'living_room_2' else 'downstairs' if a in ['downstairs', 'desk'] else '') }}
  - variables:
      result:
        name: "{{ {'living': 'Living Room', 'downstairs': 'Downstairs'}.get(room, '') }}"
        room: "{{ room }}"
  - stop: Room worked out
    response_variable: result
"""

# The way the blueprint of the second reporter in #3159 goes about it.
_AREA_NAME_IN_A_BLUEPRINT = """
alias: Repeating alert
triggers:
  - trigger: event
    event_type: alert
actions:
  - variables:
      _data: "{{ trigger.event.data }}"
      persist_entity_id: '{{ _data.get("entity_id", "") }}'
  - action: persistent_notification.create
    data:
      message: >-
        {% if persist_entity_id != '' %}{{ area_name(persist_entity_id) | default('') }}{% endif %}
"""

# The example without a blueprint from the same comment.
_AREA_NAME_OF_THE_TRIGGER = """
alias: Spook area test
triggers:
  - trigger: state
    entity_id: input_boolean.test
actions:
  - variables:
      entity_area_name: >
        {% if trigger.get('entity_id') %}{{ area_name(trigger.get('entity_id')) | default('') }}{% endif %}
  - action: persistent_notification.create
    data:
      message: "Area: {{ entity_area_name }}"
"""

# The blueprint of #3165, with its input filled in.
_LIGHTS_OF_A_TARGET = """
alias: Lights of a target
triggers:
  - trigger: homeassistant
    event: start
actions:
  - variables:
      target_in: {}
      target_entities: >
        {% set ns = namespace(e=[]) %}
        {% if target_in is mapping %}
          {% for key in ['entity_id', 'device_id', 'area_id', 'floor_id', 'label_id'] %}
            {% set v = target_in.get(key, []) %}
            {% set v = [v] if v is string else v %}
            {% for i in v %}
              {% if key == 'entity_id' %}{% set ns.e = ns.e + [i] %}
              {% elif key == 'device_id' %}{% set ns.e = ns.e + device_entities(i) %}
              {% elif key == 'area_id' %}{% set ns.e = ns.e + area_entities(i) %}
              {% elif key == 'label_id' %}{% set ns.e = ns.e + label_entities(i) %}
              {% elif key == 'floor_id' %}
                {% for a in floor_areas(i) %}{% set ns.e = ns.e + area_entities(a) %}{% endfor %}
              {% endif %}
            {% endfor %}
          {% endfor %}
        {% endif %}
        {{ ns.e | select('match', '^light\\\\.') | unique | list }}
  - action: system_log.write
    data:
      message: "{{ target_entities }}"
"""


@pytest.fixture(autouse=True)
async def garden(hass: HomeAssistant) -> None:
    """Build a house with one of each, all by another name."""
    ar.async_get(hass).async_create("Landscaping")
    fr.async_get(hass).async_create("Outside")
    lr.async_get(hass).async_create("Festive")
    hass.states.async_set("light.lantern", "on")
    hass.states.async_set("input_boolean.test", "on")


async def _reported(
    hass: HomeAssistant, domain: str, config: dict[str, Any]
) -> dict[str, set[str]]:
    """Set up an automation or a script, and return what each repair reports."""
    setup = (
        {"automation": {"id": "guarded", **config}}
        if domain == "automation"
        else {"script": {"guarded": config}}
    )
    assert await async_setup_component(hass, domain, setup)
    await hass.async_block_till_done()
    [entity] = hass.data[domain].entities

    reported = {}
    for kind in _KINDS:
        module = importlib.import_module(
            f"custom_components.spook.ectoplasms.{domain}.repairs"
            f".unknown_{kind}_references"
        )
        repair = module.SpookRepair(hass)
        await repair._async_setup_inspection()
        if unknown := await repair._async_compute_unknown_references(entity):
            reported[kind] = set(unknown)
    return reported


async def test_an_empty_fallback_is_no_area(hass: HomeAssistant) -> None:
    """`area_id` is never handed the empty string its `if` keeps out (#3159)."""
    config = parse_yaml(_ROOM_OF_A_VOICE_COMMAND)

    assert await _reported(hass, "script", config) == {}


async def test_another_fallback_is_still_an_area(hass: HomeAssistant) -> None:
    """A fallback that names an area nobody has is reported as before."""
    config = parse_yaml(
        _ROOM_OF_A_VOICE_COMMAND.replace(
            "device | default('',", "device | default('Attic',"
        )
    )

    assert await _reported(hass, "script", config) == {"area": {"Attic"}}


@pytest.mark.parametrize(
    "written", [_AREA_NAME_IN_A_BLUEPRINT, _AREA_NAME_OF_THE_TRIGGER]
)
async def test_an_empty_entity_id_is_no_area(hass: HomeAssistant, written: str) -> None:
    """`area_name` behind a check for an empty string names no area (#3159)."""
    assert await _reported(hass, "automation", parse_yaml(written)) == {}


@pytest.mark.parametrize(
    "target",
    [
        {"area_id": "landscaping"},
        {"area_id": ["landscaping"]},
        {"entity_id": "light.lantern"},
        {"entity_id": ["light.lantern"], "floor_id": "outside"},
        {"label_id": "festive", "floor_id": ["outside"], "area_id": "landscaping"},
    ],
)
async def test_a_target_goes_to_the_lookup_of_its_key(
    hass: HomeAssistant, target: dict[str, Any]
) -> None:
    """What sits under one key of a target is nothing to the other lookups (#3165)."""
    config = parse_yaml(_LIGHTS_OF_A_TARGET)
    config["actions"][0]["variables"]["target_in"] = target

    assert await _reported(hass, "automation", config) == {}


@pytest.mark.parametrize(
    ("target", "reported"),
    [
        ({"area_id": "pond"}, {"area": {"pond"}}),
        ({"floor_id": ["outside", "cellar"]}, {"floor": {"cellar"}}),
        ({"label_id": "spooky", "area_id": "landscaping"}, {"label": {"spooky"}}),
        # An area's ID under the key of the floors is a floor nobody has.
        ({"floor_id": "landscaping"}, {"floor": {"landscaping"}}),
    ],
)
async def test_what_is_gone_from_a_target_is_still_reported(
    hass: HomeAssistant, target: dict[str, Any], reported: dict[str, set[str]]
) -> None:
    """One that is gone is reported by the repair of its own key, and only that one."""
    config = parse_yaml(_LIGHTS_OF_A_TARGET)
    config["actions"][0]["variables"]["target_in"] = target

    assert await _reported(hass, "automation", config) == reported


# A target written in the template itself: one of each.
_TARGET = (
    "{% set target = {'area_id': 'kitchen', 'floor_id': 'attic', 'label_id': 'xmas'} %}"
)


@pytest.mark.parametrize(
    ("template", "areas", "floors", "labels"),
    [
        # The key and the value of one item, the `else` taking what is left.
        (
            (
                f"{_TARGET}{{% for key, value in target.items() %}}"
                "{% if key == 'area_id' %}{{ area_entities(value) }}"
                "{% elif 'floor_id' == key %}{{ floor_areas(value) }}"
                "{% else %}{{ label_entities(value) }}{% endif %}{% endfor %}"
            ),
            {"kitchen"},
            {"attic"},
            {"xmas"},
        ),
        # Turned around, and one of several.
        (
            (
                f"{_TARGET}{{% for key in target %}}"
                "{% if not key != 'area_id' %}{{ area_entities(target[key]) }}{% endif %}"
                "{% if key in ['floor_id', 'floors'] %}{{ floor_areas(target[key]) }}{% endif %}"
                "{% if key not in ('area_id', 'floor_id') %}"
                "{{ label_entities(target.get(key)) }}{% endif %}{% endfor %}"
            ),
            {"kitchen"},
            {"attic"},
            {"xmas"},
        ),
        # A ternary, `and` with `or`, and the `if` of the loop itself.
        (
            (
                f"{_TARGET}{{% for key in target %}}"
                "{{ area_entities(target[key]) if key == 'area_id' else none }}"
                "{{ key == 'floor_id' and floor_areas(target[key]) }}{% endfor %}"
                "{% for key in target if key == 'label_id' %}"
                "{{ label_entities(target[key]) }}{% endfor %}"
            ),
            {"kitchen"},
            {"attic"},
            {"xmas"},
        ),
        # Kept by the branch it was in, for a lookup after the loop.
        (
            (
                f"{_TARGET}{{% set ns = namespace(areas=[], floors=[]) %}}"
                "{% for key in target %}{% set ids = [target[key]] %}"
                "{% if key == 'area_id' %}{% set ns.areas = ns.areas + ids %}"
                "{% elif key == 'floor_id' %}{% set ns.floors = ns.floors + ids %}"
                "{% endif %}{% endfor %}"
                "{% for area in ns.areas %}{{ area_entities(area) }}{% endfor %}"
                "{% for floor in ns.floors %}{{ floor_areas(floor) }}{% endfor %}"
            ),
            {"kitchen"},
            {"attic"},
            set(),
        ),
        # A value an earlier turn of the loop kept: this key is not its key.
        (
            (
                f"{_TARGET}{{% set ns = namespace(last='hallway') %}}"
                "{% for key in target %}{% set ns.last = target[key] %}"
                "{% if key == 'area_id' %}{{ area_entities(ns.last) }}{% endif %}{% endfor %}"
            ),
            {"kitchen", "attic", "xmas"},
            set(),
            set(),
        ),
        # One name, read in two branches: each has its own key. And a value
        # picked by a ternary.
        (
            (
                f"{_TARGET}{{% for key in target %}}{{% set value = target[key] %}}"
                "{% set floor = target[key] if key == 'floor_id' else none %}"
                "{% if key == 'area_id' %}{{ area_entities(value) }}"
                "{% elif key == 'label_id' %}{{ area_entities(value) }}{% endif %}"
                "{{ floor_areas(floor) }}{% endfor %}"
            ),
            {"kitchen", "xmas"},
            {"attic"},
            set(),
        ),
        # An `and` inside an `or`, where the value is one of its sides.
        (
            (
                f"{_TARGET}{{% for key in target %}}"
                "{{ area_entities((key == 'area_id' and target[key]) or []) }}"
                "{{ floor_areas((key != 'floor_id' or target[key]) or wanted) }}"
                "{% endfor %}"
            ),
            {"kitchen"},
            {"attic"},
            set(),
        ),
        # A key worked out when it renders may be the one the branch is for.
        (
            (
                "{% for key, value in {kind: 'attic', 'floor_id': 'cellar'}.items() %}"
                "{% if key == 'area_id' %}{{ area_entities(value) }}"
                "{% else %}{{ floor_areas(value) }}{% endif %}{% endfor %}"
            ),
            {"attic"},
            {"attic", "cellar"},
            set(),
        ),
        # Nothing that says which key it is: any of them, as before.
        (
            (
                f"{_TARGET}{{% for key in target %}}"
                "{% if key == 'area_id' or wanted %}{{ area_entities(target[key]) }}{% endif %}"
                "{% if wanted %}{{ floor_areas(target[key]) }}{% endif %}{% endfor %}"
            ),
            {"kitchen", "attic", "xmas"},
            {"kitchen", "attic", "xmas"},
            set(),
        ),
        # Given another value in the branch, it is another key.
        (
            (
                f"{_TARGET}{{% for key in target %}}{{% if key == 'area_id' %}}"
                "{% set key = wanted %}{{ area_entities(target[key]) }}{% endif %}{% endfor %}"
            ),
            {"kitchen", "attic", "xmas"},
            set(),
            set(),
        ),
        # Empty text names nothing, however it gets there.
        (
            (
                "{% set area = wanted | default('', true) %}{{ area_entities(area) }}"
                "{{ floor_areas(' ') }}{{ '' | label_entities }}"
            ),
            set(),
            set(),
            set(),
        ),
    ],
)
def test_a_branch_says_which_key_a_value_is_under(
    template: str, areas: set[str], floors: set[str], labels: set[str]
) -> None:
    """A value only reaches the lookup in the branch of its own key."""
    reading = read_template(template)

    assert reading.unread is None
    assert registry_lookups_in_reading(reading, "areas") == areas
    assert registry_lookups_in_reading(reading, "floors") == floors
    assert registry_lookups_in_reading(reading, "labels") == labels


def test_a_branch_says_which_entity_and_device_is_looked_up() -> None:
    """The readers of entities and devices go by the key as well."""
    reading = read_template(
        "{% for key in target %}"
        "{% if key == 'entity_id' %}{{ states(target[key]) }}"
        "{% elif key == 'device_id' %}{{ device_entities(target[key]) }}"
        "{% else %}{{ area_entities(target[key]) }}{% endif %}{% endfor %}"
    )
    given = {
        "target": (
            {"entity_id": "light.gone", "device_id": "gone", "area_id": "attic"},
        )
    }

    assert entity_ids_in_reading(reading, given=given) == {"light.gone"}
    assert device_ids_in_reading(reading, given=given) == {"gone"}
    assert registry_lookups_in_reading(reading, "areas", given=given) == {"attic"}


@pytest.mark.parametrize("ifs", [12, 30])
@pytest.mark.parametrize("given", ["'light.gone'", "target[key]"])
def test_many_branches_do_not_take_the_budget(ifs: int, given: str) -> None:
    """A name given again in every branch is not followed once per way there."""
    branches = "".join(
        f"{{% if key == 'k{index}' %}}{{% set lamp = lamp %}}"
        "{% else %}{% set lamp = lamp %}{% endif %}"
        for index in range(ifs)
    )
    reading = read_template(
        "{% set target = {'entity_id': 'light.gone'} %}"
        f"{{% set lamp = {given} %}}{branches}{{{{ states(lamp) }}}}{{{{ target[key] }}}}"
    )

    assert reading.unread is None
    assert entity_ids_in_reading(reading) == {"light.gone"}


def test_a_long_test_is_not_gone_through_for_each_of_its_parts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """What a chain of `and` says is read from a few of its parts, not from all."""
    parts = 1000
    compared = 0
    name_compared = template_reading._name_compared

    def _counted(node: nodes.Node) -> object:
        nonlocal compared
        compared += 1
        return name_compared(node)

    monkeypatch.setattr(template_reading, "_name_compared", _counted)
    chain = " and ".join(f"a{index}" for index in range(parts))

    assert read_template(f"{{{{ {chain} }}}}{{{{ target[key] }}}}").unread is None
    assert compared < parts * 100


def _long_chain(branches: int, last: str) -> str:
    """Return a loop with an `if` of so many branches, and then `last`."""
    middle = "".join(f"{{% elif key == 'k{index}' %}}" for index in range(branches))
    return (
        "{% set target = {'area_id': 'kitchen', 'floor_id': 'attic'} %}"
        f"{{% for key in target %}}{{% if key == 'label_id' %}}{middle}{last}"
        "{% endif %}{% endfor %}"
    )


def test_a_long_chain_of_elifs_does_not_keep_every_test_before(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each `elif` runs where those before do not hold, but that is told only so far."""
    most_told = 0
    told_at = template_reading._Reader._told_at

    def _measured(
        reader: template_reading._Reader, env: template_reading._Env | None
    ) -> tuple[template_reading._Told, ...]:
        nonlocal most_told
        most_told = max(most_told, len(env.told) if env is not None else 0)
        return told_at(reader, env)

    monkeypatch.setattr(template_reading._Reader, "_told_at", _measured)
    template = _long_chain(1000, "{% else %}{{ area_entities(target[key]) }}")

    assert read_template(template).unread is None
    assert 0 < most_told <= template_reading._TOLD_AT_MOST


def test_a_branch_far_down_still_goes_by_its_own_key() -> None:
    """What its own test says is told, however many `elif`s come before it."""
    template = _long_chain(
        1000, "{% elif key == 'area_id' %}{{ area_entities(target[key]) }}"
    )

    assert registry_lookups_in_reading(read_template(template), "areas") == {"kitchen"}


def test_a_markdown_card_goes_by_the_branches_too() -> None:
    """A dashboard reads its templates the same way."""
    card = {
        "type": "markdown",
        "content": (
            f"{_TARGET}{{% for key in target %}}"
            "{% if key == 'area_id' %}{{ area_entities(target[key]) }}"
            "{% elif key == 'floor_id' %}{{ floor_areas(target[key]) }}{% endif %}"
            "{% endfor %}{{ area_entities(area | default('')) }}"
        ),
    }

    assert extract_markdown_areas_from_dashboard_node(card) == {"kitchen"}
    assert extract_markdown_floors_from_dashboard_node(card) == {"attic"}
    assert extract_markdown_labels_from_dashboard_node(card) == set()
