"""Tests for Spook utility helpers."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from custom_components.spook.references import entity_filtering
from custom_components.spook.references.action_extraction import (
    async_unknown_entity_ids,
)
from custom_components.spook.references.entity_filtering import (
    KNOWN_TIME_DATE_ENTITY_IDS,
    async_get_all_entity_ids,
    split_comma_separated_entity_ids,
)
from custom_components.spook.templates.reading import (
    entity_ids_in_template,
    is_template_string,
    templates_in_configuration,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        floor_registry as fr,
        label_registry as lr,
    )


@pytest.mark.parametrize(
    "value",
    [
        "{{ states('light.kitchen') }}",
        "{% if true %}on{% endif %}",
        "prefix {{ x }} suffix",
        "{% set x = 1 %}{{ x }}",
        # A comment on its own is still a template, and Home Assistant will
        # take one as a shorthand condition. #1520.
        "{# just a comment #}",
        "{# leading comment #}{{ x }}",
    ],
)
def test_is_template_string_recognizes_jinja(value: str) -> None:
    """Test Jinja delimiters are recognized as templates."""
    assert is_template_string(value) is True


@pytest.mark.parametrize(
    "value",
    [
        "",
        "light.kitchen",
        "{{ unmatched",
        "{% unmatched",
        "{# unmatched",
        "{ not jinja }",
    ],
)
def test_is_template_string_rejects_plain_strings(value: str) -> None:
    """Test plain strings are not recognized as templates."""
    assert is_template_string(value) is False


@pytest.mark.parametrize("value", [None, 42, True, ["{{ x }}"], {"a": "{{ x }}"}])
def test_is_template_string_rejects_non_strings(value: Any) -> None:
    """Test non-string values are not recognized as templates."""
    assert is_template_string(value) is False


def test_split_single_entity_id_returns_one_element_list() -> None:
    """Test a bare entity ID round-trips as a single-item list."""
    assert split_comma_separated_entity_ids("light.kitchen") == ["light.kitchen"]


def test_split_comma_separated_entity_ids() -> None:
    """Test comma-separated entity IDs are split into separate entries."""
    assert split_comma_separated_entity_ids("light.kitchen,light.living_room") == [
        "light.kitchen",
        "light.living_room",
    ]


def test_split_strips_whitespace_around_entries() -> None:
    """Test whitespace around comma-separated entries is stripped."""
    assert split_comma_separated_entity_ids(" light.a ,  light.b , light.c ") == [
        "light.a",
        "light.b",
        "light.c",
    ]


def test_split_drops_empty_entries() -> None:
    """Test empty entries between commas are dropped."""
    assert split_comma_separated_entity_ids("light.a,,light.b, ,light.c") == [
        "light.a",
        "light.b",
        "light.c",
    ]


@pytest.mark.parametrize("value", ["", None, 42, ["light.kitchen"]])
def test_split_empty_or_non_string_returns_empty_list(value: Any) -> None:
    """Test empty strings and non-string values return an empty list."""
    assert split_comma_separated_entity_ids(value) == []


def _templates(config: Any) -> list[str]:
    """Return the templates of a configuration, without where they sit."""
    return [template for template, _ in templates_in_configuration(config)]


def test_extract_templates_from_plain_string_config() -> None:
    """Test a template string at the top level is collected."""
    assert _templates("{{ states('light.kitchen') }}") == [
        "{{ states('light.kitchen') }}",
    ]


def test_extract_templates_ignores_non_template_strings() -> None:
    """Test plain strings are not collected as templates."""
    assert _templates("light.kitchen") == []


def test_extract_templates_walks_nested_dict_and_list() -> None:
    """Test template strings in nested dictionaries and lists are collected."""
    config = {
        "alias": "Test",
        "trigger": [
            {"platform": "template", "value_template": "{{ states('sensor.a') }}"},
        ],
        "action": {
            "service": "notify.notify",
            "data": {"message": "{{ states('sensor.b') }}"},
        },
    }

    assert sorted(_templates(config)) == [
        "{{ states('sensor.a') }}",
        "{{ states('sensor.b') }}",
    ]


def test_extract_templates_walks_tuples() -> None:
    """Test tuples are walked like lists."""
    assert sorted(_templates(("{{ a }}", ("nested", "{{ b }}")))) == [
        "{{ a }}",
        "{{ b }}",
    ]


@pytest.mark.parametrize("config", [{}, [], None, 42, True])
def test_extract_templates_from_empty_or_scalar_config(config: Any) -> None:
    """Test empty containers and non-string scalars yield no templates."""
    assert _templates(config) == []


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("{{ states('light.kitchen') }}", {"light.kitchen"}),
        ("{{ state_attr('sensor.energy', 'unit') }}", {"sensor.energy"}),
        ("{{ is_state('switch.fan', 'on') }}", {"switch.fan"}),
        ("{{ is_state_attr('climate.hvac', 'mode', 'heat') }}", {"climate.hvac"}),
        ("{{ has_value('sensor.power') }}", {"sensor.power"}),
        ("{{ state_translated('binary_sensor.motion') }}", {"binary_sensor.motion"}),
        ("{{ device_id('light.kitchen') }}", {"light.kitchen"}),
        ("{{ device_name('switch.fan') }}", {"switch.fan"}),
        ("{{ device_attr('sensor.router', 'name') }}", {"sensor.router"}),
        (
            "{{ is_device_attr('sensor.router', 'manufacturer', 'x') }}",
            {"sensor.router"},
        ),
        ("{{ config_entry_id('sensor.power') }}", {"sensor.power"}),
        ("{{ area_id('sensor.hall') }}", {"sensor.hall"}),
        ("{{ area_name('sensor.hall') }}", {"sensor.hall"}),
        ("{{ floor_id('sensor.upstairs') }}", {"sensor.upstairs"}),
        ("{{ floor_name('sensor.upstairs') }}", {"sensor.upstairs"}),
        ("{{ is_hidden_entity('sensor.hidden') }}", {"sensor.hidden"}),
        ("{{ expand('group.lights') }}", {"group.lights"}),
        ("{{ distance('sensor.home') }}", {"sensor.home"}),
        ("{{ closest('sensor.a') }}", {"sensor.a"}),
        ("{{ states.binary_sensor.door.state }}", {"binary_sensor.door"}),
        (
            "{{ states.sensor.temperature.attributes.unit_of_measurement }}",
            {"sensor.temperature"},
        ),
        # Only written out, by a template whose output is text.
        ("{{ ['light.a', 'switch.b'] }}", set()),
        (
            "{{ expand('light.kitchen', 'switch.fan') }}",
            {"light.kitchen", "switch.fan"},
        ),
        (
            "{{ ['light.kitchen'] | select('is_state', 'on') | list }}",
            {"light.kitchen"},
        ),
        ("{{ 'light.' ~ room }}", set()),
        # Glued to more with `+`, worked out only when it renders.
        ("{{ states('sensor.room' + suffix) }}", set()),
        ("{{ states(prefix + 'sensor.room') }}", set()),
        # Literals right next to each other are one, and that one is looked up.
        ("{{ states('sensor.room' '_bedroom') }}", {"sensor.room_bedroom"}),
        ("{{ 'sensor.' 'pump' | states }}", {"sensor.pump"}),
        ("{{ 'sensor.pump' 'x' | states }}", {"sensor.pumpx"}),
        # A filter or a test binds tighter than `~` and `+`: it gets the
        # literal alone, and what comes out of it is what gets glued.
        ("{{ 10 + 'sensor.pump' | states | float }}", {"sensor.pump"}),
        ("{{ 'prefix' ~ 'sensor.pump' | states }}", {"sensor.pump"}),
        ("{{ 'prefix' ~ 'sensor.pump' is has_value }}", {"sensor.pump"}),
        ("{{ 'prefix' ~ 'sensor.pump' is not has_value }}", {"sensor.pump"}),
        ("{{ 'prefix' ~ ('sensor.pump') | states }}", {"sensor.pump"}),
        ("{{ 10 + 'Sensor.Pump' | states | float }}", {"sensor.pump"}),
        ("{{ 'prefix' ~ 'Sensor.Pump' | states }}", {"sensor.pump"}),
        # Also where the lexer drops whitespace in front of `{{-`.
        ("text   {{- 10 + 'sensor.pump' | states }}", {"sensor.pump"}),
        # Glued all the same: the join applies to the literal itself.
        ("{{ 'sensor.' ~ room }}", set()),
        ("{{ prefix + 'sensor.pump' }}", set()),
        ("{{ 'sensor.room' + suffix }}", set()),
        ("{{ ('sensor.' ~ room) | states }}", set()),
        ("{{ ('sensor.pump') ~ suffix }}", set()),
        ("{{ 'prefix' ~ 'sensor.pump'.lower() | states }}", set()),
        ("{{ 'prefix' ~ 'sensor.pump' in rooms }}", set()),
        # A `+` or `~` that follows no value joins nothing; not to be trusted.
        ("{{ + 'sensor.pump' | states }}", set()),
        # Each literal by itself: the same one twice, in either order.
        (
            "{{ prefix + 'sensor.pump' }}{{ 10 + 'sensor.pump' | states }}",
            {"sensor.pump"},
        ),
        (
            "{{ 10 + 'sensor.pump' | states }}{{ prefix + 'sensor.pump' }}",
            {"sensor.pump"},
        ),
        ("{{ prefix + 'sensor.pump' }}{{ 'prefix' ~ 'sensor.pump' }}", set()),
        # Nor in a template Jinja cannot parse, even where it lexes fine.
        ("{{ 10 + 'sensor.pump' | states nonsense }}", set()),
        ("{{ 'prefix' ~ 'sensor.pump' | states }}{% endif %}", set()),
        # A parse knows Home Assistant's own tags.
        (
            (
                "{% for x in y %}{% do z.append(x) %}{% break %}{% endfor %}"
                "{{ 10 + 'sensor.pump' | states }}"
            ),
            {"sensor.pump"},
        ),
        # The text of a `raw` block is a template rendered further on.
        ("{% raw %}{{ 10 + 'sensor.pump' | states }}{% endraw %}", {"sensor.pump"}),
        # Adding up two lookups is no gluing.
        (
            "{{ states('sensor.a') | float + states('sensor.b') | float }}",
            {"sensor.a", "sensor.b"},
        ),
        # Lists only written out look up nothing.
        ("{{ ['light.a'] + ['light.b'] }}", set()),
        # Any domain Home Assistant takes, not only the ones Spook knows.
        ("{{ states('unknown_domain.foo') }}", {"unknown_domain.foo"}),
        ("{{ states('light.') }}", set()),
        ("{{ 'light.turn_on' }}", set()),
        # A state lookup tries the entity ID in lower case too, so a mixed
        # case one names the lower case entity.
        ("{{ states('sensor.Pump_Interval') }}", {"sensor.pump_interval"}),
        ("{{ is_state('Light.Kitchen', 'on') }}", {"light.kitchen"}),
        ("{{ state_attr( 'Sensor.Pump' , 'x') }}", {"sensor.pump"}),
        ("{{ expand('Light.Kitchen') }}", {"light.kitchen"}),
        ("{{ states.sensor.Pump_Interval.state }}", {"sensor.pump_interval"}),
        ("{{ state_translated('Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ has_value('Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ is_state_attr('Light.Kitchen', 'mode', 'x') }}", {"light.kitchen"}),
        ("{{ closest('Sensor.Phone') }}", {"sensor.phone"}),
        # A registry lookup does not, Jinja's own names never ignore case, and
        # mixed case text is just text.
        ("{{ device_id('sensor.Pump_Interval') }}", set()),
        ("{{ distance('Sensor.Phone') }}", set()),
        ("{{ STATES('sensor.Pump') }}", set()),
        ("{{ States.sensor.Pump.state }}", set()),
        ("{{ 'Sensor.Status' }}", set()),
        # Nor a lookup written in a string, or in the text around expressions.
        ("{{ \"states('Sensor.Pump')\" }}", set()),
        ("text states('Sensor.Pump') {{ 1 }}", set()),
        # Nor the argument of a filter or a test, which is not the entity.
        ("{{ 'sensor.source' | state_attr('sensor.Label') }}", {"sensor.source"}),
        ("{{ 'sensor.source' is is_state('Sensor.Ready') }}", {"sensor.source"}),
        # Literals joined are one entity ID, in lower case too.
        ("{{ states('sensor.Pump' + '_interval') }}", {"sensor.pump_interval"}),
        ("{{ states('sensor.Pump' '_interval') }}", {"sensor.pump_interval"}),
        # Nor a call through something, with or without spaces.
        ("{{ obj . states('Sensor.Absent') }}", set()),
        # A `raw` block is read like a template, in any case as well.
        ("{% raw %}{{ states('Sensor.Example') }}{% endraw %}", {"sensor.example"}),
        # Nor a name that only ends in one, or one the template defines.
        ("{{ my_states('Sensor.Pump') }}", set()),
        ("{{ obj.states('Sensor.Pump') }}", set()),
        ("{{ x.states.sensor.Pump.state }}", set()),
        # Nor a dotted filter or test name, which Jinja reads whole.
        ("{{ 'x' | states.sensor.pump.state }}", set()),
        ("{{ 'x' |states.sensor.pump.attributes.unit }}", set()),
        ("{{ 'x' is states.sensor.pump.state }}", set()),
        ("{{ 'x' is not states.sensor.pump.state }}", set()),
        ("{{ x is defined and states.sensor.pump.state }}", {"sensor.pump"}),
        ("{{ states.sensor.pump.state | float }}", {"sensor.pump"}),
        (
            "{% macro states(x) %}{% endmacro %}{{ states('Sensor.Pump') }}",
            set(),
        ),
        # The same lookups as a filter, with the entity in front of it.
        ("{{ 'Sensor.Pump' | states }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | states(rounded=True) }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | state_attr('unit') }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | has_value }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | state_translated }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | state_attr_translated('mode') }}", {"sensor.pump"}),
        ("{{ state_attr_translated('Sensor.Pump', 'mode') }}", {"sensor.pump"}),
        (
            "{{ 'sensor.source' | state_attr_translated('Sensor.Label') }}",
            {"sensor.source"},
        ),
        ("{{ 'Group.Pumps' | expand }}", {"group.pumps"}),
        ("{{ ['light.one', 'Light.Two'] | expand }}", {"light.one", "light.two"}),
        ("{{ 'Group.Kids' | closest }}", {"group.kids"}),
        # And as a test, with the entity tested.
        ("{{ 'Sensor.Pump' is has_value }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' is is_state('on') }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' is not is_state('on') }}", {"sensor.pump"}),
        ("{{ 'Light.Kitchen' is is_state_attr('mode', 'x') }}", {"light.kitchen"}),
        # Only with the arguments the lookup takes: with others, Python stops
        # the call before it looks anything up.
        ("{{ 'Sensor.Pump' | state_attr }}", set()),
        ("{{ 'Sensor.Pump' | state_attr('unit', 'x') }}", set()),
        ("{{ 'Sensor.Pump' | state_attr(name='unit') }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | state_attr(entity_id='x') }}", set()),
        ("{{ 'Sensor.Pump' | has_value('extra') }}", set()),
        ("{{ 'Sensor.Pump' | state_translated('x') }}", set()),
        ("{{ 'Sensor.Pump' | state_attr_translated }}", set()),
        ("{{ 'Sensor.Pump' | states(with_unit=True) }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | states(True, True) }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | states(True, True, True) }}", set()),
        ("{{ 'Sensor.Pump' | states(round=True) }}", set()),
        ("{{ 'Sensor.Pump' | states(True, rounded=True) }}", set()),
        ("{{ 'Sensor.Pump' | state_attr(*names) }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' | state_attr(**names) }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' is is_state }}", set()),
        ("{{ 'Sensor.Pump' is is_state 'on' }}", {"sensor.pump"}),
        ("{{ 'Sensor.Pump' is is_state('on', 'off') }}", set()),
        ("{% if 'Sensor.Pump' is is_state and x %}{% endif %}", set()),
        ("{{ 'Sensor.Pump' is has_value('x') }}", set()),
        ("{{ 'Sensor.Pump' is has_value 'x' }}", set()),
        ("{{ 1 if 'Sensor.Pump' is has_value else 2 }}", {"sensor.pump"}),
        ("{{ 'Light.Kitchen' is is_state_attr('mode') }}", set()),
        ("{{ 'Light.Kitchen' is is_state_attr 'mode' }}", set()),
        (
            "{{ 'Light.Kitchen' is is_state_attr('mode', value='x') }}",
            {"light.kitchen"},
        ),
        ("{{ state_attr('Sensor.Pump') }}", set()),
        ("{{ is_state('Sensor.Pump') }}", set()),
        ("{{ has_value('Sensor.Pump', 'x') }}", set()),
        (
            "{{ states('Sensor.Pump', rounded=True, with_unit=True) }}",
            {"sensor.pump"},
        ),
        ("{{ states('Sensor.Pump', bad=True) }}", set()),
        ("{{ is_state('Sensor.Pump', state='on') }}", {"sensor.pump"}),
        # The entity by its keyword is looked up the same.
        ("{{ states(entity_id='Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ states(rounded=True, entity_id='Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ is_state(state='on', entity_id='Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ state_attr(entity_id='Sensor.Pump', name='x') }}", {"sensor.pump"}),
        ("{{ state_attr(entity_id='Sensor.Pump') }}", set()),
        ("{{ states(entity='Sensor.Pump') }}", set()),
        ("{{ states(*more, entity_id='Sensor.Pump') }}", {"sensor.pump"}),
        ("{{ states(entity_id='Sensor.' ~ pump) }}", set()),
        # A keyword given twice is a call Python cannot compile.
        ("{{ states('Sensor.Pump', rounded=True, rounded=False) }}", set()),
        ("{{ 'Sensor.Pump' | state_attr(name='a', name='b') }}", set()),
        ("{{ 'Light.Kitchen' is is_state_attr('mode', value=1, value=2) }}", set()),
        # Not where Home Assistant has no such filter or test.
        ("{{ 'Sensor.Pump' | is_state('on') }}", set()),
        ("{{ 'Sensor.Pump' is states }}", set()),
        ("{{ 'Sensor.Pump' is state_attr('unit') }}", set()),
        # Nor a filter or test by a dotted name, which is another one.
        ("{{ 'Sensor.Pump' | states.x }}", set()),
        ("{{ 'Sensor.Pump' is has_value.x }}", set()),
        # Nor a literal that a sign takes before the filter or test does.
        ("{{ -'Sensor.Pump' | states }}", set()),
        ("{{ -'Sensor.Pump' is has_value }}", set()),
        ("{{ 10 * -'Sensor.Pump' | states }}", set()),
        ("{{ not -'Sensor.Pump' is has_value }}", set()),
        # A minus between two values is no sign: the filter gets the literal.
        ("{{ 10 - 'Sensor.Pump' | states | float }}", {"sensor.pump"}),
        ("{{ total - 'Sensor.Pump' | states | float }}", {"sensor.pump"}),
        ("{{ (total) - 'Sensor.Pump' | states | float }}", {"sensor.pump"}),
        ("{{ [] + ['Light.One'] | expand }}", {"light.one"}),
        # Nor a list that is a subscript of what is in front of it.
        ("{{ pumps['Sensor.Pump'] | expand }}", set()),
        # A name the template defines hides no filter or test, Jinja keeps
        # those apart. Another case is another filter.
        ("{% set states = 1 %}{{ 'Sensor.Pump' | states }}", {"sensor.pump"}),
        (
            "{% macro has_value(x) %}{% endmacro %}{{ 'Sensor.Pump' is has_value }}",
            {"sensor.pump"},
        ),
        ("{{ 'Sensor.Pump' | STATES }}", set()),
        # `expand` looks up every argument, and the literals in a list.
        (
            "{{ expand('light.one', 'Switch.Fan') }}",
            {"light.one", "switch.fan"},
        ),
        ("{{ expand(['sensor.Pump']) }}", {"sensor.pump"}),
        (
            "{{ expand(['light.one', 'Light.Two'], 'Switch.Fan',) }}",
            {"light.one", "light.two", "switch.fan"},
        ),
        (
            "{{ 'light.one' | expand('Switch.Fan', ['Light.Two']) }}",
            {"light.one", "light.two", "switch.fan"},
        ),
        # But not a piece of an argument, or a list with more than literals.
        ("{{ expand('light.one', 'Switch.' ~ fan) }}", {"light.one"}),
        (
            "{{ expand('light.one', 'Switch.Fan' | replace('Fan', 'Pump')) }}",
            {"light.one"},
        ),
        ("{{ expand('light.one', pick('x', 'Switch.Fan')) }}", {"light.one"}),
        ("{{ expand([fan, 'Switch.Fan']) }}", {"switch.fan"}),
        # A mapping gives `expand` its keys, a nested list or tuple its items.
        ("{{ expand({'Switch.Fan': 1}) }}", {"switch.fan"}),
        ("{{ {'Group.Kids': 1} | expand }}", {"group.kids"}),
        ("{{ expand([['Light.One']]) }}", {"light.one"}),
        (
            "{{ expand([('Light.One',), {'Switch.Fan': none}], 'Group.Kids') }}",
            {"light.one", "switch.fan", "group.kids"},
        ),
        ("{{ [['Light.One'], []] | expand }}", {"light.one"}),
        ("{{ 'light.one' | expand({'Switch.Fan': 1}) }}", {"light.one", "switch.fan"}),
        ("{{ closest({'Group.Kids': 1}) }}", {"group.kids"}),
        ("{{ closest('zone.home', [['Group.Kids']]) }}", {"zone.home", "group.kids"}),
        ("{{ {'Group.Kids': 1} | closest('zone.home') }}", {"zone.home", "group.kids"}),
        # But not a mapping's values.
        ("{{ expand({'light.one': 'Switch.Fan'}) }}", {"light.one"}),
        ("{{ expand({'light.one': ['Switch.Fan']}) }}", {"light.one"}),
        # A level with more than literals in it still has those literals.
        ("{{ expand([['Light.One'], fan]) }}", {"light.one"}),
        ("{{ expand([[fan, 'Light.One']]) }}", {"light.one"}),
        ("{{ expand({'Switch.Fan': fan}) }}", {"switch.fan"}),
        ("{{ expand({fan: 1, 'Switch.Fan': 1}) }}", {"switch.fan"}),
        ("{{ expand({'Switch.Fan': -fan}) }}", {"switch.fan"}),
        ("{{ expand({'Switch.Fan': 1 - 2}) }}", {"switch.fan"}),
        ("{{ expand({'Switch.Fan': --1}) }}", {"switch.fan"}),
        # A key is any literal Python can hash, and a tuple key is looked
        # into. A signed number is a literal value too.
        ("{{ expand({('Switch.Fan'): 1}) }}", {"switch.fan"}),
        (
            "{{ expand({('Switch.Fan', 'Light.One'): 1}) }}",
            {"switch.fan", "light.one"},
        ),
        ("{{ expand({(('Switch.Fan',), 1): 1}) }}", {"switch.fan"}),
        (
            "{{ expand({'Switch.Fan': -1, 'Light.One': +1.5}) }}",
            {"switch.fan", "light.one"},
        ),
        ("{{ expand([-1, 'Switch.Fan']) }}", {"switch.fan"}),
        ("{{ expand({'Switch.Fan': {'a': 1}}) }}", {"switch.fan"}),
        ("{{ {'Switch.Fan': 1}['Switch.Fan'] | expand }}", set()),
        ("{{ {'Switch.Fan': 1} | states }}", set()),
        # Nor a call `expand` cannot take: it takes no keywords. Spread
        # ones may be none at all.
        ("{{ expand('Light.One', bad=True) }}", set()),
        ("{{ expand('Light.One', **options) }}", {"light.one"}),
        ("{{ 'Light.One' | expand(bad=True) }}", set()),
        (
            "{{ 'Light.One' | expand('Light.Two', **options) }}",
            {"light.one", "light.two"},
        ),
        # A `*` only adds positions, the literal is still looked up.
        ("{{ expand('Light.One', *more) }}", {"light.one"}),
        # `closest` looks up its point and its entities, not its coordinates.
        ("{{ closest('Zone.School', 'Group.Kids') }}", {"zone.school", "group.kids"}),
        ("{{ closest('zone.home', ['Group.Kids']) }}", {"zone.home", "group.kids"}),
        ("{{ closest(52, 4, 'Group.Kids') }}", {"group.kids"}),
        ("{{ closest('Sensor.Lat', 'Sensor.Lon', 'group.kids') }}", {"group.kids"}),
        ("{{ closest(['Zone.Home'], 'group.kids') }}", {"group.kids"}),
        ("{{ closest(*point, 'Group.Kids') }}", set()),
        ("{{ closest('Group.Kids', home=True) }}", set()),
        (
            "{{ 'Group.Kids' | closest('Zone.School') }}",
            {"zone.school", "group.kids"},
        ),
        ("{{ 'Group.Kids' | closest('Sensor.Lat', 'Sensor.Lon') }}", {"group.kids"}),
        # Behind three, `closest` takes the third for its entities.
        ("{{ 'Group.Kids' | closest(52, 4, 'Zone.Home') }}", {"zone.home"}),
        # A tuple goes through `expand` just like a list does.
        (
            "{{ expand(('light.one', 'Light.Two')) }}",
            {"light.one", "light.two"},
        ),
        ("{{ expand(('Light.One',)) }}", {"light.one"}),
        (
            "{{ ('light.one', 'Light.Two') | expand }}",
            {"light.one", "light.two"},
        ),
        (
            "{{ closest('zone.home', ('Group.Kids', 'Group.Pets')) }}",
            {"zone.home", "group.kids", "group.pets"},
        ),
        # Parentheses around one value without a comma only group it.
        ("{{ expand(('Light.One')) }}", {"light.one"}),
        ("{{ closest(('Zone.Home'), 'group.kids') }}", {"zone.home", "group.kids"}),
        ("{{ ('Sensor.Pump') | states }}", {"sensor.pump"}),
        ("{{ (('Sensor.Pump')) | states }}", {"sensor.pump"}),
        ("{{ ('Sensor.Pump') is has_value }}", {"sensor.pump"}),
        ("{% if ('Sensor.Pump') | has_value %}on{% endif %}", {"sensor.pump"}),
        # But a tuple is no entity, and a point is never a tuple.
        ("{{ ('Sensor.Pump',) | states }}", set()),
        ("{{ expand(('Light.One', light)) }}", {"light.one"}),
        ("{{ closest(('Zone.Home', 'x'), 'group.kids') }}", {"group.kids"}),
        # Nor a call's result, or a group a sign takes.
        ("{{ pick('Sensor.Pump') | states }}", set()),
        ("{{ pickers[0]('Sensor.Pump') | states }}", set()),
        ("{{ pumps[0]['Sensor.Pump'] | expand }}", set()),
        ("{{ -('Sensor.Pump') | states }}", set()),
        # Spread arguments may be none at all.
        ("{{ 'Group.Kids' | closest(*point) }}", {"group.kids"}),
        # `distance` takes a mixed case one for a coordinate, at any position.
        ("{{ distance('zone.home', 'Sensor.Phone') }}", {"zone.home"}),
        # A key looked up in a dictionary looks up nothing, like the entity IDs
        # of another Home Assistant in what a REST sensor handed over. #1971.
        (
            "{{ (state_attr('sensor.remote', 'data') or {}).get('update.lamp', {}) }}",
            {"sensor.remote"},
        ),
        ("{{ data.get('update.lamp') is not none }}", set()),
        # Unless it is looked up first, and what that gives is the key.
        ("{{ data.get('sensor.ghost' | states) }}", {"sensor.ghost"}),
        ("{{ data.get('sensor.ghost' is has_value) }}", {"sensor.ghost"}),
        # Tested with `in` something that holds entity IDs, it still counts.
        ("{{ 'light.ghost' in area_entities('kitchen') }}", {"light.ghost"}),
        # Not in a mapping nothing in sight gives.
        ("{{ 'update.lamp' in (data or {}) }}", set()),
    ],
)
def test_entity_ids_in_template(template: str, expected: set[str]) -> None:
    """Test entity IDs are read from supported template forms."""
    assert entity_ids_in_template(template) == expected


@pytest.mark.parametrize(
    ("template", "found"),
    [
        # Only working out the slice tells that nothing is left. The matrix
        # has this as not yet, `a_slice_into_expand`.
        ("{{ expand(['Switch.Fan'][1:]) }}", {"switch.fan"}),
        # A list cannot be a key: Jinja raises before `expand` runs. Nobody
        # writes this.
        ("{{ expand({['Switch.Fan']: 1}) }}", {"switch.fan"}),
        (
            "{{ expand({('Switch.Fan', ['Light.One']): 1}) }}",
            {"switch.fan", "light.one"},
        ),
    ],
)
def test_entity_ids_in_template_known_to_be_wrong(
    template: str, found: set[str]
) -> None:
    """Test what the reader finds where nothing is looked up, pinned so a change shows.

    Each finds what is no reference. The reader before this one found
    nothing in them.
    """
    assert entity_ids_in_template(template) == found


async def test_filter_template_entities_ignores_ignored_domains(
    hass: HomeAssistant,
) -> None:
    """Test ignored entity domains do not leak as unknown template entities."""
    unknown = await async_unknown_entity_ids(
        hass,
        {
            "{{ states('group.family') }}",
            "{{ states('device_tracker.phone') }}",
            "persistent_notification.update",
            "{{ states('light.missing') }}",
        },
        known_entity_ids=set(),
        known_services=set(),
    )

    assert unknown == {"light.missing"}


async def test_filter_template_entities_reports_missing_scenes(
    hass: HomeAssistant,
) -> None:
    """Test scenes are checked rather than ignored wholesale.

    Scenes used to sit in the ignored domains because `scene.create` builds
    them at runtime. Those are found by scanning configurations now, so a
    scene nothing creates is a genuinely missing one.
    """
    unknown = await async_unknown_entity_ids(
        hass,
        {"{{ states('scene.goodnight') }}"},
        known_entity_ids=set(),
        known_services=set(),
    )

    assert unknown == {"scene.goodnight"}


async def test_time_date_entities_are_known(
    hass: HomeAssistant,
) -> None:
    """Test Home Assistant time/date entities are treated as known."""
    expected_entity_ids = {
        "sensor.time",
        "sensor.date",
        "sensor.date_time",
        "sensor.date_time_utc",
        "sensor.date_time_iso",
        "sensor.time_date",
        "sensor.time_utc",
    }
    known_entity_ids = async_get_all_entity_ids(hass)

    assert expected_entity_ids == KNOWN_TIME_DATE_ENTITY_IDS
    assert (
        await async_unknown_entity_ids(
            hass,
            expected_entity_ids,
            known_entity_ids=known_entity_ids,
            known_services=set(),
        )
        == set()
    )


async def test_async_filter_known_floor_ids_defaults_to_floor_registry(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    label_registry: lr.LabelRegistry,
) -> None:
    """Test floor IDs are filtered against the floor registry by default."""
    floor = floor_registry.async_create("Upstairs")
    label = label_registry.async_create("Basement")

    assert entity_filtering.async_filter_known_floor_ids(
        hass,
        floor_ids={floor.floor_id, label.label_id, "ghost_floor"},
    ) == {label.label_id, "ghost_floor"}


async def test_entity_id_cache_lifecycle(hass: HomeAssistant) -> None:
    """Test the per-instance entity ID cache wiring.

    Setting up invalidation twice returns the same unsubscribe callable,
    a state addition invalidates the cache, and unsubscribing clears it.
    """
    unsub = entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass)
    assert entity_filtering.async_setup_all_entity_ids_cache_invalidation(hass) is unsub

    assert "light.new" not in async_get_all_entity_ids(hass)

    hass.states.async_set("light.new", "on")
    await hass.async_block_till_done()

    assert "light.new" in async_get_all_entity_ids(hass)

    unsub()
    cache = hass.data[entity_filtering.DATA_ALL_ENTITY_IDS_CACHE]
    assert cache.entity_ids is None
    assert cache.unsubscribe is None
