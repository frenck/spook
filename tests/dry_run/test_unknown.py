"""Tests for the values a dry run does not have.

The spike the plan asked for first: an unknown value must never render as
if it were a plain one, inside Home Assistant's sandboxed templates. Every
use below either raises when it touches the value, or is caught by reading
the template first. A use that rendered quietly would be a wrong answer.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import TemplateError
from homeassistant.helpers.template import Template

from custom_components.spook.dry_run.reading import NotKnown, render
from custom_components.spook.dry_run.taint import Taint
from custom_components.spook.dry_run.unknown import (
    TriggerData,
    Unknown,
    UnknownRead,
    noticing_unknown_reads,
)
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Uses that touch the value, and raise: the first net.
TOUCHING = [
    "{{ trigger.to_state.state }}",
    "{{ trigger.to_state }}",
    "{{ trigger.to_state == 'on' }}",
    "{% if trigger.to_state %}y{% endif %}",
    "{{ trigger.to_state | default('x') }}",
    "{{ trigger.to_state | float(0) }}",
    "{{ trigger.to_state | int(0) }}",
    "{{ trigger.to_state | as_datetime(None) }}",
    "{{ trigger.to_state | length }}",
    "{{ trigger.to_state in ['a'] }}",
    "{{ trigger.to_state ~ 'x' }}",
    "{{ trigger.to_state.attributes.brightness | default(0) }}",
    "{{ iif(trigger.to_state, 1, 2) }}",
    "{{ states(trigger.to_state) }}",
    "{{ trigger.to_state | bool(false) }}",
    "{{ trigger.to_state | pprint }}",
    "{{ trigger.to_state | as_timestamp(0) }}",
    "{{ trigger.to_state | round(1, default=0) }}",
]

# Uses that only look at the type, and would render quietly without
# reading the template first: the second net.
ONLY_LOOKING = [
    "{{ trigger.to_state is none }}",
    "{{ trigger.to_state is not none }}",
    "{{ trigger.to_state is mapping }}",
    "{{ trigger.to_state is string }}",
    "{{ trigger.to_state is number }}",
    "{{ trigger.to_state | tojson }}",
    "{{ trigger.to_state | to_json }}",
    "{{ trigger.to_state | typeof }}",
    "{% set seen = trigger %}{{ seen.to_state is none }}",
    "{{ trigger.items() | list | tojson }}",
    "{{ trigger[key] is none }}",
    "{{ trigger | tojson }}",
]


def _trigger() -> dict[str, object]:
    """Return the variables of a run started by a state trigger, not given."""
    return {
        "trigger": TriggerData(id="0", idx="0", entity_id="light.kitchen"),
        "key": "to_state",
    }


@pytest.mark.parametrize("source", TOUCHING + ONLY_LOOKING)
async def test_a_template_that_uses_an_unknown_value_is_unknown(
    hass: HomeAssistant, source: str
) -> None:
    """Test no use of an unknown value renders as if it were known."""
    with pytest.raises(NotKnown, match=r"trigger"):
        render(Taint(), Template(source, hass), _trigger())


@pytest.mark.parametrize("source", TOUCHING)
async def test_a_use_that_touches_raises_also_unread(
    hass: HomeAssistant, source: str
) -> None:
    """Test the first net holds on its own, without reading the template.

    Rendered straight through Home Assistant's template, the way a condition
    checker renders it, the value raises and is noted as used.
    """
    variables = _trigger()
    variables["trigger"]["to_state"] = Unknown("trigger.to_state", "not given")

    with noticing_unknown_reads() as touched, pytest.raises(TemplateError) as caught:
        Template(source, hass).async_render(variables)
    assert touched
    assert isinstance(caught.value.__cause__, UnknownRead)


async def test_what_is_known_of_the_trigger_renders(hass: HomeAssistant) -> None:
    """Test a template that only reads what is known renders as in a run."""
    rendered = render(
        Taint(),
        Template("{{ trigger.id }} {{ trigger.entity_id }}", hass),
        _trigger(),
    )
    assert rendered == "0 light.kitchen"


async def test_asking_whether_it_is_there_is_known(hass: HomeAssistant) -> None:
    """Test `is defined` says yes: the trigger carries it, only not its content."""
    variables = _trigger()
    variables["trigger"]["to_state"] = Unknown("trigger.to_state", "not given")

    assert render(
        Taint(), Template("{{ trigger.to_state is defined }}", hass), variables
    )


async def test_asking_whether_a_key_nobody_gave_is_there_is_unknown(
    hass: HomeAssistant,
) -> None:
    """Test `is defined` of a key the trigger may not carry at all is unknown.

    A state trigger carries `from_state`, a time trigger does not, and the
    dry run does not know which keys a trigger of each kind carries.
    """
    with pytest.raises(NotKnown, match=r"trigger\.from_state"):
        render(
            Taint(), Template("{{ trigger.from_state is defined }}", hass), _trigger()
        )


async def test_no_trigger_at_all_is_unknown(hass: HomeAssistant) -> None:
    """Test reading the trigger of a run nobody said the trigger of is unknown."""
    variables = {"trigger": Unknown("trigger", "no trigger was given")}

    with pytest.raises(NotKnown, match="it reads trigger: no trigger was given"):
        render(Taint(), Template("{{ trigger.id == 'door' }}", hass), variables)


async def test_the_trigger_notes_what_was_asked_of_it(hass: HomeAssistant) -> None:
    """Test the keys a template asked for, and nobody gave, are noted."""
    variables = _trigger()
    with pytest.raises(NotKnown):
        render(Taint(), Template("{{ trigger.from_state.state }}", hass), variables)

    assert variables["trigger"].not_given == {"from_state"}


def test_an_unknown_value_equals_itself() -> None:
    """Test comparing an unknown value with itself is fine, and with others not.

    Home Assistant's trace holds the variables of a step to the ones before,
    and finds the same value there.
    """
    unknown = Unknown("context", "a run makes its own")

    # pylint: disable=comparison-with-itself,unnecessary-negation
    assert unknown == unknown  # noqa: PLR0124
    assert not unknown != unknown  # noqa: PLR0124, SIM202
    with pytest.raises(UnknownRead):
        _ = unknown == "context"
