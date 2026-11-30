"""The templates the new template reader is held to, and the old reader to compare.

Three sets: the construct matrix, the real-world corpus, and the hard cases
of the span spike (plan 5.2), which are about where a literal sits rather
than what it means.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cache
from typing import TYPE_CHECKING, Any

from custom_components.spook.reference_extraction import names_given_to_templates
from custom_components.spook.template_extraction import (
    ComparedState,
    async_extract_entities_from_template_string,
    extract_attribute_pairs_from_template,
    extract_device_ids_from_config,
    extract_not_entity_ids_from_template,
    extract_registry_lookups_from_config,
    extract_state_pairs_from_template,
    extract_trigger_ids_from_template,
    extract_user_ids_from_template,
)
from custom_components.spook.template_reading import (
    attribute_pairs_in_template,
    config_entry_ids_in_template,
    device_ids_in_template,
    entity_ids_in_template,
    integrations_in_template,
    lookups_in_template,
    not_entity_ids_in_template,
    registry_lookups_in_template,
    state_pairs_in_template,
    templates_in_configuration,
    trigger_ids_in_template,
    user_ids_in_template,
    values_given_to_templates,
)
from tests.corpus.cases import all_case_paths, load_case
from tests.template_construct_matrix import CONSTRUCTS

if TYPE_CHECKING:
    from collections.abc import Coroutine

    from tests.template_construct_matrix import Construct

_LONG_OR_CHAIN = " or ".join(f"is_state('light.room_{n}', 'on')" for n in range(2000))

# From the spike: each is about where a literal sits in the source.
HARD_CASES: dict[str, str] = {
    "adjacent, one space": "{{ 'light.' 'kitchen' }}",
    "adjacent, newline and tabs": "{{ 'light.'\n\t  \"kitchen\"\n }}",
    "adjacent, three, mixed quotes": "{{ states('light.' \"kit\" 'chen') }}",
    "adjacent, inside list and dict key": "{{ {'a' 'b': ['c'\n'd', 'e']} }}",
    "both quote styles": "{{ is_state(\"light.x\", 'on') }}",
    "escaped quote": '{{ \'it\\\'s\' ~ "say \\"hi\\"" }}',
    "escapes": "{{ 'a\\nb' ~ 'c\\\\d' ~ '\\t' }}",
    "unicode escapes": "{{ '\\u00e9\\U0001F47B\\x41\\N{GHOST}' }}",
    "whitespace control on output": "a   \n  {{- 'light.x' -}}   \n  b",
    "whitespace control on blocks": "x  \n {%- if is_state('light.x', 'on') -%}  \n y {%- endif -%}\n z",
    "whitespace control kept": "x \n {%+ if 'a' == 'a' +%} y {% endif %}",
    "comment with stripping": "a  {#- 'light.x' -#}  {{ 'light.y' }}",
    "raw block": "{% raw %}{{ states('light.fake') }}{% endraw %}{{ 'light.real' }}",
    "raw with stripping": "a  {%- raw -%}  {{ 'x' }}  {%- endraw -%}  {{ 'light.y' }}",
    "comment holding a literal": "{# states('light.x') #}{{ states('light.y') }}",
    "line statement text": "# for x in ['a']\n{{ 'b' }}\n## 'c'",
    "string inside a string": "{{ \"{{ states('light.x') }}\" }}",
    "same literal many times": "{{ 'light.x' if is_state('light.x', 'on') else 'light.x' }} {{ 'light.x' }}",
    "ternary with the lookup in the test": "{{ 'a' if states('a') else 'b' }}",
    "loop with a filter": "{% for x in ['a', 'b'] if x != 'c' %}{{ x ~ 'd' }}{% endfor %}",
    "filter block": "{% filter replace('a', 'b') %}{{ 'c' }}{% endfilter %}",
    "call block": "{% macro m(x) %}{{ caller('q') }}{% endmacro %}{% call(y='d') m('a') %}{{ y ~ 'b' }}{% endcall %}",
    "set block with a filter": "{% set v | replace('a', 'b') %}{{ 'c' }}{% endset %}{{ v }}",
    "macro defaults": "{% macro m(a='light.x', b=\"on\") %}{{ is_state(a, b) }}{% endmacro %}{{ m('light.y') }}",
    "keywords and spread arguments": "{{ f('a', *['b'], k='c', **{'d': 'e'}) }}",
    "slice with strings": "{{ x['a':'b'] }}",
    "test without parentheses": "{{ x is eq 'a' and y is sameas 'b' }}",
    "include, import, from": "{% from 'tools.jinja' import a %}{% include 'x' ignore missing %}{% import 'y' as z %}",
    "do and loop controls": "{% for x in ['a'] %}{% do l.append('b') %}{% if x == 'a' %}{% break %}{% endif %}{% endfor %}",
    "namespace and with": "{% set ns = namespace(a='x') %}{% set ns.a = 'y' %}{% with q = 'z' %}{{ q }}{% endwith %}",
    "windows line endings": "{% if is_state('light.x', 'on') %}\r\n  {{ 'light.y' }}\r\n{% endif %}\r\n",
    "line breaks inside a literal": "{{ 'a\r\nb' ~ 'c\rd' }}",
    "old mac line endings": "{{ 'a' }}\r{{ 'b' }}\r",
    "tabs": "\t{{\t'light.x'\t|\tdefault(\t'y'\t)\t}}",
    "outside the basic plane, and combining": "{{ '👻' ~ 'é' ~ 'light.́x' }} {{ states('light.y') }}",
    "a trailing newline": "{{ 'a' }}\n",
    "two trailing newlines": "{{ 'a' }}\n\n",
    "empty literals": "{{ '' ~ \"\" }}",
    "no string at all": "{{ 1 + 2.5 if true else none }}",
    "does not parse": "{{ states('light.x' }}",
    "does not lex": "{{ 'unterminated }}",
    "an escape that does not exist": "{{ '\\N{NO SUCH NAME}' }}",
    "a comment inside an expression": "{{ 'a' {# x #} 'b' }}",
    "2000 lookups joined by or": "{{ " + _LONG_OR_CHAIN + " }}",
}


@dataclass(frozen=True, slots=True)
class Template:
    """One template to read, and what the configuration around it says."""

    origin: str
    template: str
    shadowed: frozenset[str] = frozenset()
    # Whether what it writes out is a reference, where it sits.
    written_is_reference: bool = False
    given: tuple[tuple[str, tuple[Any, ...]], ...] = ()


def templates_of(origin: str, config: Any, shadowed: frozenset[str]) -> list[Template]:
    """Return the templates of a configuration, or of one template, to read."""
    if isinstance(config, str):
        return [Template(origin, config, shadowed)]

    shadowed |= names_given_to_templates(config)
    given = tuple(sorted(values_given_to_templates(config).items()))
    return [
        Template(f"{origin} #{number}", template, shadowed, written, given)
        for number, (template, written) in enumerate(templates_in_configuration(config))
    ]


def templates_of_construct(construct: Construct) -> list[Template]:
    """Return the templates of one matrix row, read as its key says."""
    templates = templates_of(construct.name, construct.template, construct.shadowed)
    if construct.key is None:
        return templates
    return [
        Template(
            each.origin, each.template, each.shadowed, construct.key == "entity_id"
        )
        for each in templates
    ]


@cache
def matrix_templates() -> tuple[Template, ...]:
    """Return every template of the construct matrix."""
    return tuple(
        template
        for construct in CONSTRUCTS
        for template in templates_of_construct(construct)
    )


@cache
def corpus_templates() -> tuple[Template, ...]:
    """Return every template of the real-world corpus."""
    found: list[Template] = []
    for path in all_case_paths(("automation", "script", "dashboard")):
        case = load_case(path)
        found.extend(templates_of(f"{case.kind}/{case.name}", case.config, frozenset()))
    return tuple(found)


def hard_case_templates() -> tuple[Template, ...]:
    """Return the hard cases of the span spike."""
    return tuple(Template(name, template) for name, template in HARD_CASES.items())


def _run_by_hand[T](coroutine: Coroutine[Any, Any, T]) -> T:
    """Return what a coroutine that never waits for anything returns."""
    try:
        coroutine.send(None)
    except StopIteration as done:
        return done.value

    coroutine.close()
    msg = "The old entity reader waited for something; run it on an event loop"
    raise AssertionError(msg)


def old_entity_ids(template: Template) -> frozenset[str]:
    """Return what today's entity reader finds in a template, no actions dropped."""
    return frozenset(
        _run_by_hand(
            async_extract_entities_from_template_string(
                None,  # type: ignore[arg-type]
                template.template,
                known_services=set(),
                shadowed=template.shadowed,
            )
        )
    )


def new_entity_ids(template: Template) -> frozenset[str]:
    """Return what the new entity reader finds in a template."""
    return entity_ids_in_template(
        template.template,
        template.shadowed,
        written_is_reference=template.written_is_reference,
        given=dict(template.given),
    )


def old_not_entity_ids(template: Template) -> frozenset[str]:
    """Return what today's reader finds looked up as an entity that is no entity ID."""
    return extract_not_entity_ids_from_template(template.template, template.shadowed)


def new_not_entity_ids(template: Template) -> frozenset[str]:
    """Return what the new reader finds looked up as an entity that is no entity ID."""
    return not_entity_ids_in_template(template.template, template.shadowed)


def state_as_written(state: str | ComparedState) -> str:
    """Return a state the way the matrix writes it: `on (one of "off", "on")`."""
    if isinstance(state, str):
        return state

    listed = ", ".join(f'"{each}"' for each in sorted(state.listed))
    how = "not one of" if state.negative else "one of"
    return f"{state.state} ({how} {listed})"


def old_attribute_pairs(template: Template) -> frozenset[tuple[str, str]]:
    """Return what today's attribute reader finds in a template."""
    return extract_attribute_pairs_from_template(template.template, template.shadowed)


def new_attribute_pairs(template: Template) -> frozenset[tuple[str, str]]:
    """Return what the new reader pairs with an attribute in a template."""
    return attribute_pairs_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def old_state_pairs(template: Template) -> frozenset[tuple[str, str]]:
    """Return what today's state reader finds in a template, as the matrix writes it."""
    return frozenset(
        (entity_id, state_as_written(state))
        for entity_id, state in extract_state_pairs_from_template(
            template.template, template.shadowed
        )
    )


def new_state_pairs(template: Template) -> frozenset[tuple[str, str]]:
    """Return what the new reader pairs with a state in a template, as the matrix writes it."""
    return frozenset(
        (entity_id, state_as_written(state))
        for entity_id, state in state_pairs_in_template(
            template.template, template.shadowed, given=dict(template.given)
        )
    )


def old_device_ids(template: Template) -> frozenset[str]:
    """Return what today's device reader finds in a template.

    It takes a configuration, and a template on its own is one.
    """
    return frozenset(
        extract_device_ids_from_config(template.template, template.shadowed)
    )


def new_device_ids(template: Template) -> frozenset[str]:
    """Return the device IDs the new reader finds in a template."""
    return device_ids_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def old_registry_lookups(template: Template, kind: str) -> frozenset[str]:
    """Return what today's area, floor or label reader finds in a template."""
    return frozenset(
        extract_registry_lookups_from_config(template.template, kind, template.shadowed)
    )


def new_registry_lookups(template: Template, kind: str) -> frozenset[str]:
    """Return what the new reader finds handed to the area, floor or label lookups."""
    return registry_lookups_in_template(
        template.template, kind, template.shadowed, given=dict(template.given)
    )


def new_lookups(template: Template) -> frozenset[tuple[str, str]]:
    """Return what the new reader finds handed to a registry lookup, with its kinds."""
    return lookups_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def new_config_entry_ids(template: Template) -> frozenset[str]:
    """Return the config entry IDs the new reader finds in a template."""
    return config_entry_ids_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def new_integrations(template: Template) -> frozenset[str]:
    """Return what the new reader finds handed to `integration_entities`."""
    return integrations_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def old_trigger_ids(template: Template) -> frozenset[str]:
    """Return what today's trigger ID reader finds in a template.

    It takes no names of the configuration's: a `trigger` given a value
    there is still the run's.
    """
    return extract_trigger_ids_from_template(template.template)


def new_trigger_ids(template: Template) -> frozenset[str]:
    """Return what the new reader finds `trigger.id` held against in a template."""
    return trigger_ids_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )


def old_user_ids(template: Template) -> frozenset[str]:
    """Return what today's user ID reader finds in a template."""
    return extract_user_ids_from_template(template.template, template.shadowed)


def new_user_ids(template: Template) -> frozenset[str]:
    """Return what the new reader finds the ID of a user held against in a template."""
    return user_ids_in_template(
        template.template, template.shadowed, given=dict(template.given)
    )
