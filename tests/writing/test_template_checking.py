"""Tests for what Spook says about the templates in Home Assistant's code editor.

Each finding is held to the place it is marked: the text under it is what
the person wrote, so a place found wrong shows up as the wrong text.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
import json
from pathlib import Path
import threading
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest
from pytest_homeassistant.common import MockConfigEntry
import yaml

from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.helpers import area_registry as ar
from homeassistant.setup import async_setup_component

from custom_components.spook.base import configuration_cache
from custom_components.spook.references.entity_renames import (
    async_setup_entity_renames,
)
from custom_components.spook.templates import reading
from custom_components.spook.templates.never_true import never_true_templates
from custom_components.spook.templates.reading import (
    TemplateReading,
    read_template,
    state_pairs_in_reading,
)
from custom_components.spook.writing import template_checking
from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.writing.template_checking import (
    Context,
    Placed,
    async_check_text,
)
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_device_references import (
    async_unknown_dashboard_device_ids,
)
from tests.device_registry_helpers import OLD_DEVICE_ID, split_device

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import (
        device_registry as dr,
        entity_registry as er,
        floor_registry as fr,
        label_registry as lr,
    )


async def _marked(
    hass: HomeAssistant,
    text: str,
    mode: str = "jinja2",
    context: Context | None = None,
) -> list[tuple[str, str]]:
    """Return each finding as its key and the text it marks."""
    found = await async_check_text(hass, text, mode, context or Context())  # type: ignore[arg-type]
    return [(placed.key, text[placed.start : placed.end]) for placed in found]


async def _found(
    hass: HomeAssistant, text: str, mode: str = "jinja2", context: Context | None = None
) -> list[Placed]:
    """Return what is found in a text."""
    return await async_check_text(hass, text, mode, context or Context())  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def house(hass: HomeAssistant) -> None:
    """Give the house a lamp, so not everything is unknown."""
    hass.states.async_set("light.kitchen", "on", {"brightness": 255})
    hass.services.async_register("light", "turn_on", lambda _call: None)


async def test_marks_an_unknown_entity_where_it_is_written(hass: HomeAssistant) -> None:
    """Test the entity ID is marked, without its quotes, and the known one not."""
    text = "{{ states('light.gone') }} {{ states('light.kitchen') }}"

    assert await _marked(hass, text) == [("unknown_entity", "light.gone")]


async def test_marks_an_entity_spelled_out_as_names(hass: HomeAssistant) -> None:
    """Test `states.light.gone` marks the domain and the object ID."""
    text = "{{ states.light.gone.state }}"

    assert await _marked(hass, text) == [("unknown_entity", "light.gone")]


async def test_names_the_entity_as_placeholder(hass: HomeAssistant) -> None:
    """Test the message gets the entity ID it is about."""
    [placed] = await _found(hass, "{{ is_state('light.gone', 'on') }}")

    assert placed.kind == "unknown_entity"
    assert placed.severity == "warning"
    assert placed.placeholders == {"entity_id": "light.gone"}
    assert placed.as_dict()["from"] == placed.start


@pytest.fixture(name="renamed")
async def fixture_renamed(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Rename `light.hallway` to `light.hall`, with Spook there to see it."""
    freezer.move_to("2026-12-01 12:00:00+00:00")
    await async_setup_entity_renames(hass)
    entity_id = entity_registry.async_get_or_create(
        "light", "hue", "hallway", suggested_object_id="hallway"
    ).entity_id
    entity_registry.async_update_entity(entity_id, new_entity_id="light.hall")
    await hass.async_block_till_done()


@pytest.mark.usefixtures("renamed")
@pytest.mark.parametrize(
    ("text", "mode", "context"),
    [
        ("{{ states('light.hallway') }}", "jinja2", Context()),
        ("{{ states.light.hallway.state }}", "jinja2", Context()),
        (
            "triggers:\n  - trigger: state\n    entity_id: light.hallway\n",
            "yaml",
            Context(kind="automation"),
        ),
        ("type: tile\nentity: 'light.hallway'\n", "yaml", Context(kind="dashboard")),
    ],
    ids=["template", "spelled out", "automation", "dashboard"],
)
async def test_says_what_spook_saw_an_entity_renamed_to(
    hass: HomeAssistant, text: str, mode: str, context: Context
) -> None:
    """Test an old entity ID says what it was renamed to, and marks only the ID.

    What the editor's Replace button takes: the old ID where it is written,
    the new one in `renamed_to`.
    """
    [placed] = await _found(hass, text, mode, context)

    assert text[placed.start : placed.end] == "light.hallway"
    assert placed.key == "unknown_entity_renamed_to"
    assert placed.placeholders == {
        "entity_id": "light.hallway",
        "renamed_to": "light.hall",
        "renamed_on": "2026-12-01",
    }


async def test_a_rename_beats_an_older_deletion_under_the_same_id(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test a rename is said, also when an entity under that ID was deleted once.

    The registry keeps its record of deleting the first `light.hallway`,
    also once another entity took the ID and was renamed away from it.
    """
    freezer.move_to("2026-12-01 12:00:00+00:00")
    await async_setup_entity_renames(hass)
    first = entity_registry.async_get_or_create(
        "light", "hue", "first", suggested_object_id="hallway"
    ).entity_id
    entity_registry.async_remove(first)
    second = entity_registry.async_get_or_create(
        "light", "hue", "second", suggested_object_id="hallway"
    ).entity_id
    assert second == "light.hallway"
    entity_registry.async_update_entity(second, new_entity_id="light.hall")
    await hass.async_block_till_done()

    [placed] = await _found(hass, "{{ states('light.hallway') }}")

    assert placed.key == "unknown_entity_renamed_to"
    assert placed.placeholders["renamed_to"] == "light.hall"


@pytest.mark.usefixtures("renamed")
async def test_a_rename_beats_a_guess(hass: HomeAssistant) -> None:
    """Test a rename Spook saw is said, not a name that looks like it.

    `light.hallway_lamp` is close enough to `light.hallway` for a guess.
    """
    hass.states.async_set("light.hallway_lamp", "on")

    [placed] = await _found(hass, "{{ states('light.hallway') }}")

    assert placed.key == "unknown_entity_renamed_to"
    assert "did_you_mean" not in placed.placeholders


@pytest.mark.usefixtures("renamed")
async def test_a_rename_to_an_entity_gone_since_is_not_said(
    hass: HomeAssistant, entity_registry: er.EntityRegistry
) -> None:
    """Test a rename whose entity is gone since points nowhere."""
    entity_registry.async_remove("light.hall")
    await hass.async_block_till_done()

    [placed] = await _found(hass, "{{ states('light.hallway') }}")

    assert placed.key != "unknown_entity_renamed_to"
    assert "renamed_to" not in placed.placeholders


async def test_marks_an_unknown_function_at_each_call(hass: HomeAssistant) -> None:
    """Test a function Home Assistant does not have is marked where it is called."""
    text = "{{ state('light.kitchen') }} {{ x.state('y') }}"

    found = await _found(hass, text)

    assert [(placed.key, text[placed.start : placed.end]) for placed in found] == [
        ("unknown_function", "state")
    ]
    assert found[0].severity == "error"
    assert found[0].placeholders == {"name": "state"}


async def test_a_variable_the_page_gives_is_no_unknown_function(
    hass: HomeAssistant,
) -> None:
    """Test a name the page hands the template is the page's, not a typo."""
    context = Context(variables=frozenset({"helper"}))

    assert not await _marked(hass, "{{ helper(1) }}", context=context)


async def test_marks_a_state_used_as_a_number_with_its_operator(
    hass: HomeAssistant,
) -> None:
    """Test the lookup, the operator and the number are marked together."""
    text = "{{ states('light.kitchen') > 20 }}"

    assert await _marked(hass, text) == [
        ("state_used_as_number", "states('light.kitchen') > 20")
    ]


async def test_marks_a_state_compared_with_a_number(hass: HomeAssistant) -> None:
    """Test a state held equal to a number is marked, with how it reads."""
    text = "{{ 5 == states.light.kitchen.state }}"

    [placed] = await _found(hass, text)

    assert placed.key == "state_compared_with_number"
    assert text[placed.start : placed.end] == "5 == states.light.kitchen.state"
    assert placed.placeholders == {"comparison": "5 == states.light.kitchen.state"}


async def test_more_than_one_lookup_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test a template with more than one lookup of a state is marked as a whole.

    The reader does not say which lookup it found: a mark on one could be
    the wrong one.
    """
    text = (
        "{{ is_state('light.kitchen', 'on') }} {{ is_state('light.kitchen', 5) }}"
        " {{ states('light.kitchen') == 'on' }} {{ states('light.kitchen') == 5 }}"
    )

    assert await _marked(hass, text) == [
        ("state_compared_with_number", text),
        ("state_compared_with_number", text),
    ]


async def test_one_lookup_is_marked_next_to_other_mentions(hass: HomeAssistant) -> None:
    """Test the entity ID written elsewhere, not to look up its state, is no lookup."""
    text = (
        "{{ state_attr('light.kitchen', 'brightness') }}"
        " {{ trigger.entity_id == 'light.kitchen' }}"
        " {{ states('light.kitchen') == 5 }}"
    )

    assert await _marked(hass, text) == [
        ("state_compared_with_number", "states('light.kitchen') == 5")
    ]


async def test_marks_a_state_in_a_list_of_numbers(hass: HomeAssistant) -> None:
    """Test a list after `in` is marked along with the lookup."""
    text = "{{ states('light.kitchen') in [1, 2] }}"

    assert await _marked(hass, text) == [
        ("state_compared_with_number", "states('light.kitchen') in [1, 2]")
    ]


async def test_marks_is_state_handed_a_number_whole(hass: HomeAssistant) -> None:
    """Test `is_state` holds the state itself, so all of the call is marked."""
    text = "{{ is_state('light.kitchen', 5) }}"

    assert await _marked(hass, text) == [
        ("state_compared_with_number", "is_state('light.kitchen', 5)")
    ]


async def test_marks_an_unknown_area(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """Test an area nothing has is marked, and one that is there not."""
    area_registry.async_create("Attic")
    text = "{{ area_entities('Attic') }} {{ area_entities('Cellar') }}"

    assert await _marked(hass, text) == [("unknown_area", "Cellar")]


async def test_marks_an_attribute_that_differs_in_case(hass: HomeAssistant) -> None:
    """Test an attribute is marked where it is written, also spelled out as a name."""
    text = (
        "{{ state_attr('light.kitchen', 'Brightness') }}"
        " {{ states.light.kitchen.attributes.Brightness }}"
    )

    found = await _found(hass, text)

    assert [(placed.key, text[placed.start : placed.end]) for placed in found] == [
        ("unknown_attribute_suggestion", "Brightness"),
        ("unknown_attribute_suggestion", "Brightness"),
    ]
    assert found[1].start > found[0].end
    assert found[0].placeholders == {
        "entity_id": "light.kitchen",
        "attribute": "Brightness",
        "suggestion": "brightness",
    }


async def test_marks_unknown_floors_and_labels(hass: HomeAssistant) -> None:
    """Test a floor and a label nothing has are marked."""
    text = "{{ floor_areas('Moon') }} {{ label_entities('Shiny') }}"

    assert await _marked(hass, text) == [
        ("unknown_floor", "Moon"),
        ("unknown_label", "Shiny"),
    ]


async def test_marks_an_unknown_device(hass: HomeAssistant) -> None:
    """Test a device ID nothing has is marked."""
    device_id = "0123456789abcdef0123456789abcdef"
    text = f"{{{{ device_entities('{device_id}') }}}}"

    assert await _marked(hass, text) == [("unknown_device", device_id)]


async def test_an_old_area_handed_to_area_name_is_not_marked(
    hass: HomeAssistant,
) -> None:
    """Test an area's ID shaped like a device ID is the area for `area_name`.

    Areas made before Home Assistant named areas after themselves have a
    `uuid4().hex` for an ID. `device_attr` never tries an area. #3260.
    """
    old_area = "eedfe82c786c265b8dcf4e5c9a8bd625"
    area_registry = ar.async_get(hass)
    with patch.object(area_registry, "_generate_id", return_value=old_area):
        area_registry.async_create("Dachboden")

    assert await _marked(hass, f"{{{{ area_name('{old_area}') }}}}") == []
    assert await _marked(hass, f"{{{{ labels('{old_area}') }}}}") == []
    assert await _marked(hass, f"{{{{ device_attr('{old_area}', 'name') }}}}") == [
        ("unknown_device", old_area)
    ]


async def test_marks_something_that_is_no_entity_id(hass: HomeAssistant) -> None:
    """Test a lookup of something that can never be an entity ID is said apart."""
    text = "{{ states('light.kitchen.brightness') }}"

    assert await _marked(hass, text) == [("not_entity_id", "light.kitchen.brightness")]


async def test_says_nothing_about_a_template_that_does_not_parse(
    hass: HomeAssistant,
) -> None:
    """Test half a template is still being typed."""
    assert not await _marked(hass, "{{ states('light.gone') ")


async def test_marks_after_whitespace_in_front(hass: HomeAssistant) -> None:
    """Test whitespace in front of a template does not shift its places."""
    text = "\n  {{ states('light.gone') }}\n"

    assert await _marked(hass, text) == [("unknown_entity", "light.gone")]
    assert await _marked(
        hass, "\n  {{ 'on' }}\n", context=Context(role="condition")
    ) == [("never_true", "{{ 'on' }}")]


async def test_never_true_only_where_it_has_to_pass(hass: HomeAssistant) -> None:
    """Test a template that renders text never passes as a condition."""
    text = "{{ 'on' }}"

    assert not await _marked(hass, text)
    assert await _marked(hass, text, context=Context(role="condition")) == [
        ("never_true", text)
    ]


async def test_finds_templates_in_yaml(hass: HomeAssistant) -> None:
    """Test each template in YAML is read, and its places found in the text."""
    text = (
        "triggers:\n"
        "  - trigger: template\n"
        "    value_template: \"{{ is_state('light.gone', 'on') }}\"\n"
        "conditions:\n"
        "  - condition: template\n"
        "    value_template: >\n"
        "      {{ states('light.kitchen')\n"
        "         > 20 }}\n"
        "actions:\n"
        "  - action: light.turn_off\n"
        "  - action: light.turn_on\n"
        "    data:\n"
        "      brightness: '{{ state(''light.kitchen'') }}'\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("unknown_entity", "light.gone"),
        ("state_used_as_number", "states('light.kitchen')\n         > 20"),
        ("unknown_action", "light.turn_off"),
        ("unknown_function", "state"),
    ]


async def test_never_true_in_yaml_by_the_keys_around_it(hass: HomeAssistant) -> None:
    """Test the YAML says which template is a condition, and which is not."""
    text = (
        "conditions:\n"
        "  - \"{{ 'yes' }}\"\n"
        "  - condition: template\n"
        "    enabled: false\n"
        "    value_template: \"{{ 'no' }}\"\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    data:\n"
        "      brightness: \"{{ 'on' }}\"\n"
    )

    assert await _marked(hass, text, "yaml") == [("never_true", "\"{{ 'yes' }}\"")]


async def test_a_trigger_never_fires(hass: HomeAssistant) -> None:
    """Test a template trigger that is always true is said to never fire."""
    text = 'triggers:\n  - trigger: template\n    value_template: "{{ true }}"\n'

    assert await _marked(hass, text, "yaml") == [("never_fires", '"{{ true }}"')]


async def test_never_true_where_the_repair_says_it_has_to_pass(
    hass: HomeAssistant,
) -> None:
    """Test a template has to pass where the repair says, not by a key's name.

    A variable called `condition` is a value. A shorthand `and` holds
    conditions. Nothing in a disabled step runs, however deep. A `repeat`
    told to go on `until` false is meant to.
    """
    text = (
        "variables:\n"
        "  condition: \"{{ 'on' }}\"\n"
        "conditions:\n"
        "  - and:\n"
        "      - \"{{ 'and' }}\"\n"
        "actions:\n"
        "  - enabled: false\n"
        "    if:\n"
        "      - condition: template\n"
        "        value_template: \"{{ 'off' }}\"\n"
        "    then: []\n"
        "  - repeat:\n"
        '      until: "{{ false }}"\n'
        "      sequence: []\n"
        "  - repeat:\n"
        "      until: \"{{ 'done' }}\"\n"
        "      sequence: []\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("never_true", "\"{{ 'and' }}\""),
        ("never_true", "\"{{ 'done' }}\""),
    ]


async def test_never_true_in_a_part_of_an_automation(hass: HomeAssistant) -> None:
    """Test a step, a list of steps or a condition on its own is read too."""
    condition = "condition: template\nvalue_template: \"{{ 'on' }}\"\n"
    steps = "- wait_template: \"{{ 'on' }}\"\n- \"{{ 'no' }}\"\n"

    assert await _marked(hass, condition, "yaml") == [("never_true", "\"{{ 'on' }}\"")]
    assert await _marked(hass, steps, "yaml") == [
        ("never_true", "\"{{ 'on' }}\""),
        ("never_true", "\"{{ 'no' }}\""),
    ]


async def test_an_action_in_a_payload_is_no_action(hass: HomeAssistant) -> None:
    """Test `action` in what an event or an action is handed is a value, not run.

    The templates in there are still checked.
    """
    text = (
        "actions:\n"
        "  - event: haunted\n"
        "    event_data:\n"
        "      action: example.missing\n"
        "      note: \"{{ states('light.gone') }}\"\n"
        "  - action: light.turn_on\n"
        "    data:\n"
        "      action: example.other\n"
        "  - action: example.gone\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("unknown_entity", "light.gone"),
        ("unknown_action", "example.gone"),
    ]


async def test_a_variable_of_a_list_of_steps_shadows_a_lookup(
    hass: HomeAssistant,
) -> None:
    """Test a list of steps gives its templates names too."""
    text = (
        "- variables:\n"
        "    states:\n"
        "      light:\n"
        "        gone: 1\n"
        "- action: light.turn_on\n"
        "  data:\n"
        '    brightness: "{{ states.light.gone }}"\n'
    )

    assert not await _marked(hass, text, "yaml")


async def test_yaml_is_read_without_remembering(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test every round of typing is read once, not kept in the cache.

    Each round is a new configuration nobody hands in again: remembered,
    every keystroke kept a whole draft around.
    """
    remembering: list[bool] = []
    original = template_checking.names_given_while_running

    def _reading(config: Any) -> frozenset[str]:
        # pylint: disable-next=protected-access
        remembering.append(configuration_cache._REMEMBERING.get())  # noqa: SLF001
        return original(config)

    monkeypatch.setattr(template_checking, "names_given_while_running", _reading)

    await _marked(hass, "a: \"{{ states('light.gone') }}\"\n", "yaml")

    assert remembering == [False]


async def test_home_assistant_goes_on_while_a_long_text_is_read(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the text is read off the event loop, and its templates in parts."""
    turns = 0
    read_in_turn: list[int] = []
    read_yaml = template_checking.read_yaml

    async def _count_turns() -> None:
        nonlocal turns
        while True:
            await asyncio.sleep(0)
            turns += 1

    def _read_yaml(text: str) -> Any:
        assert threading.get_ident() != hass.loop_thread_id
        return read_yaml(text)

    def _read_template(*args: Any) -> TemplateReading:
        read_in_turn.append(turns)
        return read_template(*args)

    monkeypatch.setattr(template_checking, "read_yaml", _read_yaml)
    monkeypatch.setattr(template_checking, "read_template", _read_template)
    text = "".join(
        f"- value_template: \"{{{{ states('light.gone_{number}') }}}}\"\n"
        for number in range(100)
    )

    counting = hass.async_create_task(_count_turns())
    marked = await _marked(hass, text, "yaml")
    counting.cancel()

    assert [found for _, found in marked] == [
        f"light.gone_{number}" for number in range(100)
    ]
    assert len(read_in_turn) == len(marked)
    assert max(read_in_turn.count(turn) for turn in read_in_turn) <= 25  # noqa: PLR2004


def _template(text: str) -> template_checking._Template:
    """Return a template on its own, read the way the checker reads it."""
    [template] = template_checking.templates_in_jinja(text, Context())
    template.reading = template.references = read_template(text)
    return template


def test_names_each_state_of_a_list_as_one_pair_at_a_time() -> None:
    """Test the states named together are what each pair names on its own.

    Lists, a negative one, a single state, two comparisons of the same
    entity, and an entity named twice: every pair is where its state is.
    """
    template = _template(
        "{{ states('light.kitchen') in ['on', 'haunted'] }}"
        " {{ states('light.kitchen') not in ['off', 'spooky'] }}"
        " {{ is_state('light.kitchen', 'on') }}"
        " {{ states('light.hall') == 'haunted' }}"
        " {{ states('light.hall') in ['on', 'haunted'] }}"
    )

    one_at_a_time: dict[Any, list[Any]] = {}
    for pair in template.references.states:
        for named in state_pairs_in_reading(TemplateReading(states=(pair,))):
            one_at_a_time.setdefault(named, []).append((template, pair))

    # pylint: disable-next=protected-access
    assert template_checking._states_per_pair([template]) == one_at_a_time  # noqa: SLF001


def test_names_a_long_list_of_states_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """Test the states of one comparison are named once, not once per state.

    Each state of the list is a pair of its own, and every pair shares the
    list: named per pair, a list of thousands was thousands of lists.
    """
    states = [f"state_{number}" for number in range(200)]
    template = _template(f"{{{{ states('light.kitchen') in {states!r} }}}}")
    gone_through: list[int] = []
    original = reading.compared_states

    def _counting(listed: Any, *, negative: bool = False) -> Any:
        listed = list(listed)
        gone_through.append(len(listed))
        return original(listed, negative=negative)

    monkeypatch.setattr(reading, "compared_states", _counting)

    # pylint: disable-next=protected-access
    where = template_checking._states_per_pair([template])  # noqa: SLF001

    assert len(where) == len(states)
    assert sum(gone_through) < 3 * len(states)


async def test_a_yaml_variable_shadows_a_lookup(hass: HomeAssistant) -> None:
    """Test a variable the draft sets is the draft's: the draft is judged."""
    text = (
        "variables:\n"
        "  state: 1\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    data:\n"
        "      brightness: \"{{ state('x') }}\"\n"
    )

    assert not await _marked(hass, text, "yaml")


async def test_a_place_not_found_back_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test an escape YAML reads is never marked at a wrong spot."""
    text = "content: \"{{ states('light.\\x67one') }}\"\n"

    assert await _marked(hass, text, "yaml") == [
        ("unknown_entity", text.strip().removeprefix("content: "))
    ]


async def test_finds_places_in_block_and_quoted_yaml(hass: HomeAssistant) -> None:
    """Test a literal block and a doubled quote are found back exactly."""
    text = (
        "a: |\n"
        "  {{ states('light.gone') }}\n"
        "  {{ states('light.away') }}\n"
        "b: '{{ states(''light.lost'') }}'\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("unknown_entity", "light.gone"),
        ("unknown_entity", "light.away"),
        ("unknown_entity", "light.lost"),
    ]


async def test_checks_yaml_above_where_it_does_not_read(hass: HomeAssistant) -> None:
    """Test what is above a YAML error is checked, next to Home Assistant's error."""
    text = "a: \"{{ states('light.gone') }}\"\nb: [\n  c: '{{ states('light.away') }}'"

    assert await _marked(hass, text, "yaml") == [("unknown_entity", "light.gone")]


async def test_says_nothing_about_yaml_that_does_not_read(hass: HomeAssistant) -> None:
    """Test YAML broken from the first line on is Home Assistant's to point out."""
    assert not await _marked(hass, "a: [\n  b: '{{ states('light.gone') }}'", "yaml")


async def test_on_a_dashboard_only_what_is_looked_up(hass: HomeAssistant) -> None:
    """Test a dashboard counts only what is sure to be looked up, like its repairs."""
    text = (
        "type: markdown\n"
        "content: >\n"
        "  {{ 'light.gone' }} {{ states('light.away') }} {{ user }}\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="dashboard")) == [
        ("unknown_entity", "light.away")
    ]


async def test_an_escape_does_not_shift_what_comes_after(hass: HomeAssistant) -> None:
    """Test a character escaped by its number is not looked for further on."""
    text = "a: \"{{ \\x73tates('light.gone') }} {{ states('light.gone') }}\"\n"

    found = await _found(hass, text, "yaml")

    assert [text[placed.start : placed.end] for placed in found] == [
        "light.gone",
        "light.gone",
    ]
    assert found[0].start < text.index("}}") < found[1].start


async def test_says_nothing_about_yaml_whose_aliases_go_on_and_on(
    hass: HomeAssistant,
) -> None:
    """Test aliases of aliases are not gone through, nor YAML that holds itself.

    A few lines that are a billion values, each a template, once every
    alias is written out.
    """
    # Each level is ten of the one before it.
    levels = ["a: &l0 [\"{{ states('light.gone') }}\", x]"]
    levels.extend(
        f"l{level}: &l{level} [{', '.join([f'*l{level - 1}'] * 10)}]"
        for level in range(1, 10)
    )
    text = "\n".join(levels) + "\n"

    assert not await _marked(hass, text, "yaml")
    assert not await _marked(
        hass, "a: &a [\"{{ states('light.gone') }}\", *a]\n", "yaml"
    )


async def test_a_templated_key_of_data_is_checked(hass: HomeAssistant) -> None:
    """Test Home Assistant renders the keys of data, but not variable names."""
    text = (
        "variables:\n"
        "  \"{{ state('light.kitchen') }}\": 1\n"
        "actions:\n"
        "  - event: haunted\n"
        "    event_data:\n"
        "      \"{{ states('light.gone') }}\": 1\n"
    )

    assert await _marked(hass, text, "yaml") == [("unknown_entity", "light.gone")]


async def test_what_is_never_rendered_is_not_checked(hass: HomeAssistant) -> None:
    """Test an alias, description or field says nothing; a description in data does."""
    text = (
        "alias: \"{{ states('light.one') }}\"\n"
        "description: \"Uses {{ states('light.two') }}\"\n"
        "fields:\n"
        "  who:\n"
        "    description: \"{{ states('light.three') }}\"\n"
        "sequence:\n"
        "  - alias: \"{{ states('light.four') }}\"\n"
        "    action: light.turn_on\n"
        "    data:\n"
        "      description: \"{{ states('light.gone') }}\"\n"
    )

    assert await _marked(hass, text, "yaml") == [("unknown_entity", "light.gone")]


async def test_an_entity_written_out_where_it_is_one(hass: HomeAssistant) -> None:
    """Test what is written out under `entity_id` is an entity; in a message not."""
    text = (
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: \"{{ 'light.gone' }}\"\n"
        "    data:\n"
        "      message: \"{{ 'light.away' }}\"\n"
    )

    assert await _marked(hass, text, "yaml") == [("unknown_entity", "light.gone")]


async def test_a_lookup_written_twice_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test a spelled out lookup is not put on one the template never gets to."""
    text = "{% if false %}{{ states.light.gone }}{% endif %}{{ states.light.gone }}"

    assert await _marked(hass, text) == [("unknown_entity", text)]


async def test_marks_the_attribute_in_the_case_it_is_written(
    hass: HomeAssistant,
) -> None:
    """Test the attribute spelled out is matched as written, not the right one.

    On the whole template, as it looks up a state twice.
    """
    text = (
        "{{ states.light.kitchen.attributes.brightness }}"
        " {{ states.light.kitchen.attributes.Brightness }}"
    )

    found = await _found(hass, text)

    assert [(placed.key, placed.start) for placed in found] == [
        ("unknown_attribute_suggestion", 0)
    ]


async def test_a_call_written_twice_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test an unknown function is not put on a call the template never gets to."""
    text = "{% if false %}{{ state('x') }}{% endif %}{{ state('y') }}"

    assert await _marked(hass, text) == [("unknown_function", text)]


async def test_a_step_switched_off_as_text_is_not_judged(hass: HomeAssistant) -> None:
    """Test `enabled: "false"` switches a step off, like Home Assistant reads it."""
    text = (
        "- wait_template: \"{{ 'on' }}\"\n"
        '  enabled: "false"\n'
        "- wait_template: \"{{ 'no' }}\"\n"
    )

    assert await _marked(hass, text, "yaml") == [("never_true", "\"{{ 'no' }}\"")]


async def test_a_group_of_triggers_on_its_own(hass: HomeAssistant) -> None:
    """Test a group in a list of triggers is read as triggers."""
    text = '- triggers:\n    - trigger: template\n      value_template: "{{ true }}"\n'

    assert await _marked(hass, text, "yaml") == [("never_fires", '"{{ true }}"')]


async def test_an_action_in_data_aliased_as_a_step(hass: HomeAssistant) -> None:
    """Test YAML that is data in one place and a step in another is an action there."""
    text = (
        "actions:\n"
        "  - event: haunted\n"
        "    event_data: &step\n"
        "      action: example.gone\n"
        "  - *step\n"
    )

    assert await _marked(hass, text, "yaml") == [("unknown_action", "example.gone")]


async def test_a_template_in_two_places_is_judged_in_both(hass: HomeAssistant) -> None:
    """Test an anchor that is a trigger and a condition gets what each says."""
    text = (
        "triggers:\n"
        "  - trigger: template\n"
        '    value_template: &always "{{ true }}"\n'
        "conditions:\n"
        "  - condition: template\n"
        "    value_template: *always\n"
    )

    assert await _marked(hass, text, "yaml") == [("never_fires", '"{{ true }}"')]


async def test_many_comparisons_are_not_read_again(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test many lookups go on the whole template, without reading each again."""
    comparisons = 300
    text = " ".join(
        f"{{{{ states('light.kitchen') == {number} }}}}"
        for number in range(comparisons)
    )
    reads: list[str] = []
    original = template_checking.read_template

    def _counting(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        reads.append(template)
        return original(template, shadowed)

    monkeypatch.setattr(template_checking, "read_template", _counting)

    found = await _marked(hass, text)

    assert found == [("state_compared_with_number", text)] * comparisons
    assert len(reads) == 1


async def test_a_number_made_text_by_a_filter_is_not_marked(
    hass: HomeAssistant,
) -> None:
    """Test `== 5 | string` holds the state to text: that comparison is not marked."""
    text = "{{ states('light.kitchen') == 5 | string }}"

    assert await _marked(hass, text) == []


async def test_finds_places_after_an_anchor(hass: HomeAssistant) -> None:
    """Test an anchor or a tag in front of a value is not part of it."""
    text = (
        "a: &anchored \"{{ states('light.gone') }}\"\n"
        "b: !!str '{{ states(''light.away'') }}'\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("unknown_entity", "light.gone"),
        ("unknown_entity", "light.away"),
    ]


async def test_places_many_lookups_without_going_through_all_of_it_again(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test each lookup is found by an index, not by going through every token.

    Gone through once per lookup, a large draft took a while for each of
    its findings, all of it on Home Assistant's event loop.
    """
    lookups = 200
    text = " ".join(
        f"{{{{ states.light.gone_{number}.state }}}}"
        f" {{{{ states('sensor.gone_{number}') > 1 }}}}"
        for number in range(lookups)
    )
    looked_at: list[int] = []
    value = template_checking._value  # noqa: SLF001  # pylint: disable=protected-access

    def _counting_value(*args: Any) -> Any:
        looked_at.append(1)
        return value(*args)

    monkeypatch.setattr(template_checking, "_value", _counting_value)

    # And how many lookups each finding goes through to place itself.
    gone_through: list[int] = []
    index = template_checking._index  # noqa: SLF001  # pylint: disable=protected-access

    class _CountingNames(dict[str, list[int]]):
        def get(self, *args: Any) -> Any:
            found = super().get(*args)
            gone_through.append(len(found or ()))
            return found

    def _counting_index(template: Any) -> Any:
        built = index(template)
        if not isinstance(built.names, _CountingNames):
            built = replace(built, names=_CountingNames(built.names))
            template.index = built
        return built

    monkeypatch.setattr(template_checking, "_index", _counting_index)

    found = await _marked(hass, text)

    assert len(found) == 3 * lookups
    assert len(looked_at) < 30 * lookups
    assert sum(gone_through) < 30 * lookups


async def test_what_has_to_pass_without_jinja_is_judged_like_the_repair(
    hass: HomeAssistant,
) -> None:
    """Test text without Jinja that has to pass is judged, like the repair does.

    Home Assistant takes `on` as it is, and a condition only passes on
    `true`. Text anywhere else is only text.
    """
    text = (
        "triggers: []\n"
        "conditions:\n"
        "  - condition: template\n"
        '    value_template: "on"\n'
        "actions:\n"
        '  - wait_template: "on"\n'
        "  - action: light.turn_on\n"
        "    data:\n"
        '      effect: "on"\n'
    )
    config = yaml.safe_load(text)

    assert never_true_templates(hass, "automation", config) == {"on"}
    assert await _marked(hass, text, "yaml") == [
        ("never_true", '"on"'),
        ("never_true", '"on"'),
    ]


async def test_on_a_dashboard_only_the_content_of_markdown(
    hass: HomeAssistant,
) -> None:
    """Test a dashboard renders the content of a markdown card, nothing else.

    Its title, or a template on another card, is text the frontend shows as
    it is, like the dashboard repairs read it.
    """
    text = (
        "cards:\n"
        "  - type: markdown\n"
        "    title: \"{{ state('light.kitchen') }}\"\n"
        "    content: \"{{ states('light.gone') }}\"\n"
        "  - type: entities\n"
        "    title: \"{{ states('light.away') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="dashboard")) == [
        ("unknown_entity", "light.gone")
    ]


async def test_a_comparison_written_twice_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test a state used as a number is not put on one the template never gets to."""
    text = (
        "{% if false %}{{ states('light.kitchen') == 5 }}{% endif %}"
        "{{ states('light.kitchen') == 5 }}"
    )

    assert await _marked(hass, text) == [("state_compared_with_number", text)]


_CALLED = "states('light.kitchen') == 5"
_MEMBER = "states.light.kitchen.state == 5"


@pytest.mark.parametrize(
    ("plain", "written"),
    [
        (_CALLED, "states(entity_id='light.kitchen') == 5"),
        (_CALLED, "states('light.kitchen', rounded=True) == 5"),
        (_CALLED, "states(('light.kitchen')) == 5"),
        (_CALLED, "(states('light.kitchen')) == 5"),
        ("5 == states('light.kitchen')", "5 == (states('light.kitchen'))"),
        ("states['light.kitchen'].state == 5", "states['light.kitchen']['state'] == 5"),
        ("'light.kitchen' | states == 5", "('light.kitchen') | states == 5"),
        (
            "'light.kitchen' | states == 5",
            "'light.kitchen' | states(rounded=True) == 5",
        ),
        (_MEMBER, "states['light'].kitchen.state == 5"),
        (_MEMBER, "states.light['kitchen'].state == 5"),
        (_MEMBER, "states.light.kitchen['state'] == 5"),
        (
            "is_state('light.kitchen', 5)",
            "is_state(entity_id='light.kitchen', state=5)",
        ),
        ("'light.kitchen' is is_state(5)", "('light.kitchen') is is_state(5)"),
        (_CALLED, "states('light.' 'kitchen') == 5"),
        (_CALLED, "states('light.kitchen') is eq 5"),
        (_CALLED, "(states)('light.kitchen') == 5"),
    ],
)
async def test_a_comparison_written_another_way_goes_on_the_whole_template(
    hass: HomeAssistant, plain: str, written: str
) -> None:
    """Test a lookup written another way is not passed over for the plain one.

    The reader finds the state of each of them the same. Only the plain
    one is where the template never gets, so the whole template is marked.
    """
    text = f"{{% if false %}}{{{{ {plain} }}}}{{% endif %}}{{{{ {written} }}}}"

    assert await _marked(hass, text) == [("state_compared_with_number", text)]


async def test_an_entity_written_with_brackets_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test the names are not marked where the template never gets."""
    text = "{% if false %}{{ states.light.gone }}{% endif %}{{ states['light'].gone }}"

    assert await _marked(hass, text) == [("unknown_entity", text)]


async def test_a_call_in_brackets_goes_on_the_whole_template(
    hass: HomeAssistant,
) -> None:
    """Test an unknown function called in brackets is not passed over."""
    text = "{% if false %}{{ state('x') }}{% endif %}{{ (state)('y') }}"

    assert await _marked(hass, text) == [("unknown_function", text)]


async def test_an_attribute_called_enabled_switches_nothing_off(
    hass: HomeAssistant,
) -> None:
    """Test attributes of a template entity are data, not a step to switch off."""
    text = (
        "sensor:\n"
        '  - state: "{{ 1 }}"\n'
        "    attributes:\n"
        '      enabled: "off"\n'
        "      other: \"{{ states('light.gone') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="template")) == [
        ("unknown_entity", "light.gone")
    ]


async def test_an_attribute_called_action_runs_nothing(hass: HomeAssistant) -> None:
    """Test an attribute of a template entity is no action, whatever it is called."""
    text = (
        "sensor:\n"
        '  - state: "{{ 1 }}"\n'
        "    attributes:\n"
        "      action: light.missing\n"
        "    action: light.vanished\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="template")) == [
        ("unknown_action", "light.vanished")
    ]


@pytest.mark.parametrize("depth", [101, 5000])
async def test_yaml_nested_too_deep_is_not_read(
    hass: HomeAssistant, depth: int
) -> None:
    """Test YAML nested deeper than anything goes through answers nothing.

    Not an error: PyYAML composes it by calling itself, past Python's stack.
    """
    text = "[" * depth + "'{{ states(\"light.gone\") }}'" + "]" * depth

    assert await _marked(hass, text, "yaml") == []


async def test_yaml_nested_a_little_is_read(hass: HomeAssistant) -> None:
    """Test nesting under the bound is read as ever."""
    text = "[" * 50 + "'{{ states(\"light.gone\") }}'" + "]" * 50

    assert await _marked(hass, text, "yaml") == [("unknown_entity", "light.gone")]


@pytest.mark.parametrize(
    ("written", "key"),
    [
        ("false", "never_true"),
        ("0", "never_true"),
        ("0.0", "never_true"),
        ("off", "never_true"),
    ],
)
async def test_a_condition_that_is_no_text_is_marked(
    hass: HomeAssistant, written: str, key: str
) -> None:
    """Test `value_template: false` is the template `False`, like the repair reads it."""
    text = f"- condition: template\n  value_template: {written}\n"

    assert await _marked(hass, text, "yaml") == [(key, written)]


async def test_a_trigger_that_is_no_text_is_marked(hass: HomeAssistant) -> None:
    """Test a trigger always `false` never fires, written without quotes too."""
    text = "- trigger: template\n  value_template: false\n"

    assert await _marked(hass, text, "yaml") == [("never_fires", "false")]


async def test_a_boolean_elsewhere_stays_a_boolean(hass: HomeAssistant) -> None:
    """Test only a template that has to pass is read as text.

    In data it is somebody's value, and `enabled: false` still switches the
    step off.
    """
    text = (
        "- wait_template: false\n"
        "  enabled: false\n"
        "- action: light.turn_on\n"
        "  data:\n"
        "    value_template: false\n"
    )

    assert await _marked(hass, text, "yaml") == []


async def test_a_template_compared_as_text_is_marked(hass: HomeAssistant) -> None:
    """Test a template Home Assistant compares as text is marked, like the repair."""
    text = (
        "triggers:\n"
        "  - trigger: state\n"
        "    entity_id: light.kitchen\n"
        "    to: \"{{ 'on' }}\"\n"
        "conditions:\n"
        "  - condition: state\n"
        "    entity_id: light.kitchen\n"
        "    state:\n"
        '      - "on"\n'
        "      - \"{{ 'off' }}\"\n"
        "actions: []\n"
    )

    assert await _marked(hass, text, "yaml") == [
        ("never_rendered", "\"{{ 'on' }}\""),
        ("never_rendered", "\"{{ 'off' }}\""),
    ]


async def test_a_condition_on_its_own_switched_off_is_not_judged(
    hass: HomeAssistant,
) -> None:
    """Test `condition: and` switched off, written on its own, is left alone."""
    text = "condition: and\nenabled: false\nconditions:\n  - \"{{ 'on' }}\"\n"

    assert await _marked(hass, text, "yaml") == []


async def test_yaml_nested_too_deep_through_aliases_is_not_read(
    hass: HomeAssistant,
) -> None:
    """Test aliases that each hold the one before are as deep as written out."""
    lines = ["a0: &a0 [\"{{ states('light.gone') }}\"]"]
    lines += [f"a{level}: &a{level} [*a{level - 1}]" for level in range(1, 150)]
    text = "\n".join(lines) + "\n"

    assert await _marked(hass, text, "yaml") == []


@pytest.mark.parametrize(
    "value",
    [
        "!<tag:spook.boo,2026:as-text:ghost> boo",
        "!<tag:spook.boo,2026:as-text:tag:yaml.org,2002:int> boo",
        "!!int boo",
        "!!bool boo",
        "!!float boo",
    ],
)
async def test_a_value_its_tag_cannot_be_reads_nothing(
    hass: HomeAssistant, value: str
) -> None:
    """Test a tag that does not fit its value answers nothing, without an error."""
    text = f"- action: light.turn_on\n  data:\n    a: {value}\n"

    assert await _marked(hass, text, "yaml") == []


async def test_an_alias_used_as_a_template_stays_what_it_is_in_data(
    hass: HomeAssistant,
) -> None:
    """Test a boolean read as text where it has to pass stays a boolean elsewhere."""
    text = (
        "- action: light.turn_on\n"
        "  data:\n"
        "    flag: &off false\n"
        "- wait_template: *off\n"
    )

    found, config = template_checking.read_yaml(text)

    assert config[0]["data"]["flag"] is False
    assert found.roles_config[1]["wait_template"] == "False"
    assert await _marked(hass, text, "yaml") == [("never_true", "false")]


@pytest.mark.parametrize(
    ("written", "marked"),
    [
        ("yes", []),
        ("on", []),
        ("true", []),
        ('"yes"', [("never_true", '"yes"')]),
        ("no", [("never_true", "no")]),
    ],
)
async def test_a_condition_is_judged_as_home_assistant_reads_it(
    hass: HomeAssistant, written: str, marked: list[tuple[str, str]]
) -> None:
    """Test `yes` is the boolean true YAML reads, and `"yes"` is text."""
    text = f"- condition: template\n  value_template: {written}\n"

    assert await _marked(hass, text, "yaml") == marked


async def test_a_template_compared_as_text_is_marked_once(hass: HomeAssistant) -> None:
    """Test an alias used again and again is marked once, where it is written."""
    text = (
        "- trigger: state\n"
        "  entity_id: light.kitchen\n"
        "  to: &haunted \"{{ 'on' }}\"\n"
        "  from: *haunted\n"
        "  not_to: [*haunted, *haunted]\n"
    )

    assert await _marked(hass, text, "yaml") == [("never_rendered", "\"{{ 'on' }}\"")]


async def test_an_action_in_service_template_is_checked(hass: HomeAssistant) -> None:
    """Test the old `service_template` with a plain action runs it, like `action`."""
    text = "- service_template: light.missing\n"

    assert await _marked(hass, text, "yaml") == [("unknown_action", "light.missing")]


async def test_a_step_switched_off_is_not_judged_at_all(hass: HomeAssistant) -> None:
    """Test nothing in a step that is switched off is judged, like the repairs."""
    text = (
        "- action: example.missing\n"
        "  enabled: false\n"
        "  data:\n"
        "    message: \"{{ state('x') }} {{ states('light.gone') }}\"\n"
        "- if: []\n"
        "  enabled: false\n"
        "  then:\n"
        "    - action: example.gone\n"
    )

    assert await _marked(hass, text, "yaml") == []
    assert (
        await _marked(hass, "action: example.missing\nenabled: false\n", "yaml") == []
    )


async def test_a_card_does_not_hand_its_variables_to_markdown(
    hass: HomeAssistant,
) -> None:
    """Test a card's own `variables` do not hide what a markdown card looks up."""
    text = (
        "cards:\n"
        "  - type: custom:button-card\n"
        "    variables:\n"
        "      states: haunted\n"
        "  - type: markdown\n"
        "    content: \"{{ states('light.gone') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="dashboard")) == [
        ("unknown_entity", "light.gone")
    ]


async def test_an_entity_a_variable_gives_is_checked(hass: HomeAssistant) -> None:
    """Test a name a plain variable gives is followed, like the repair does.

    Marked as a whole: the entity is written where the variable is.
    """
    text = (
        "variables:\n"
        "  lamp: light.gone\n"
        "  other: light.kitchen\n"
        "actions:\n"
        "  - wait_template: \"{{ is_state(lamp, 'on') and is_state(other, 'on') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="automation")) == [
        ("unknown_entity", "\"{{ is_state(lamp, 'on') and is_state(other, 'on') }}\"")
    ]


async def test_a_step_that_merges_enabled_false_is_not_judged(
    hass: HomeAssistant,
) -> None:
    """Test a step switched off by what it merges in with `<<` is left alone."""
    text = (
        "parked: &parked\n"
        "  enabled: false\n"
        "actions:\n"
        "  - <<: *parked\n"
        "    action: example.missing\n"
        "    data:\n"
        "      message: \"{{ states('light.gone') }}\"\n"
    )

    assert await _marked(hass, text, "yaml") == []


async def test_a_merged_action_its_step_gives_again_is_not_judged(
    hass: HomeAssistant,
) -> None:
    """Test an action merged in with `<<` and given again is the one given."""
    text = (
        "variables:\n"
        "  base: &base\n"
        "    action: example.missing\n"
        "actions:\n"
        "  - <<: *base\n"
        "    action: light.turn_on\n"
    )

    assert await _marked(hass, text, "yaml") == []


async def test_a_variable_a_step_switched_off_sets_is_not_given(
    hass: HomeAssistant,
) -> None:
    """Test a variable set by a step that is switched off is never set."""
    text = (
        "variables:\n"
        "  lamp: light.kitchen\n"
        "actions:\n"
        "  - variables:\n"
        "      lamp: light.gone\n"
        "    enabled: false\n"
        "  - wait_template: \"{{ is_state(lamp, 'on') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="automation")) == []


async def test_an_area_a_variable_gives_is_checked(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """Test an area handed through a variable is checked, like the repair does."""
    area_registry.async_create("Attic")
    text = (
        "variables:\n"
        "  room: Cellar\n"
        "  other: Attic\n"
        "actions:\n"
        '  - wait_template: "{{ area_entities(room) and area_entities(other) }}"\n'
    )

    assert await _marked(hass, text, "yaml", Context(kind="automation")) == [
        ("unknown_area", '"{{ area_entities(room) and area_entities(other) }}"')
    ]


async def test_an_attribute_of_a_variable_is_checked(hass: HomeAssistant) -> None:
    """Test an attribute of an entity a variable gives is checked, like the repair."""
    text = (
        "variables:\n"
        "  lamp: light.kitchen\n"
        "actions:\n"
        "  - wait_template: \"{{ state_attr(lamp, 'Brightness') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="automation")) == [
        ("unknown_attribute_suggestion", "Brightness")
    ]


@pytest.mark.parametrize(
    "lookup", ["is_state('input_boolean.ghost', 'On')", "is_state(lamp, 'On')"]
)
async def test_a_state_of_a_variable_is_checked(
    hass: HomeAssistant, lookup: str
) -> None:
    """Test a state of an entity a variable gives is checked, like the repair."""
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"ghost": {}}}
    )
    text = (
        "variables:\n"
        "  lamp: input_boolean.ghost\n"
        "actions:\n"
        f'  - wait_template: "{{{{ {lookup} }}}}"\n'
    )

    assert await _marked(hass, text, "yaml", Context(kind="automation")) == [
        ("unknown_state_suggestion", "On")
    ]


async def test_an_attribute_called_description_is_checked(hass: HomeAssistant) -> None:
    """Test an attribute of a template entity is rendered, whatever it is called."""
    text = (
        "sensor:\n"
        "  - name: Haunted\n"
        "    description: \"{{ states('light.away') }}\"\n"
        '    state: "{{ 1 }}"\n'
        "    attributes:\n"
        "      description: \"{{ states('light.gone') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", Context(kind="template")) == [
        ("unknown_entity", "light.gone")
    ]


# References written out as they are, outside of templates. The repairs of
# the automation or script decide what leads nowhere; these hold where it
# is marked.

_AUTOMATION = Context(kind="automation")
_SCRIPT = Context(kind="script")


def test_each_reference_written_out_has_a_string() -> None:
    """Test every string a reference written out is said with is in English."""
    strings = json.loads(
        (
            Path(template_checking.__file__).parent.parent / "translations/en.json"
        ).read_text()
    )["config_panel"]["code_editor"]["check"]

    # pylint: disable-next=protected-access
    for _kind, key in template_checking._UNKNOWN_IDS.values():  # noqa: SLF001
        assert key in strings


@pytest.fixture(name="registries")
def fixture_registries(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    device_registry: dr.DeviceRegistry,
    floor_registry: fr.FloorRegistry,
    label_registry: lr.LabelRegistry,
) -> str:
    """Give the house an area, a floor, a label and a device; return the device ID."""
    area_registry.async_create("Attic")
    floor_registry.async_create("Upstairs")
    label_registry.async_create("Spooky")
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    return device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "lamp")}
    ).id


async def test_marks_an_unknown_entity_of_a_target(hass: HomeAssistant) -> None:
    """Test an entity in a target that does not exist is marked, the known one not."""
    text = (
        "triggers:\n"
        "  - trigger: state\n"
        "    entity_id: light.kitchen\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.gone\n"
    )

    [placed] = await _found(hass, text, "yaml", _AUTOMATION)

    assert text[placed.start : placed.end] == "light.gone"
    assert placed.kind == "unknown_entity"
    assert placed.key == "unknown_entity"
    assert placed.severity == "warning"
    assert placed.placeholders == {"entity_id": "light.gone"}


async def test_marks_an_unknown_entity_of_a_trigger_and_a_condition(
    hass: HomeAssistant,
) -> None:
    """Test an entity a trigger or a condition names is marked, like the repair."""
    text = (
        "triggers:\n"
        "  - trigger: state\n"
        "    entity_id: binary_sensor.door\n"
        "conditions:\n"
        "  - condition: state\n"
        "    entity_id: light.gone\n"
        "    state: 'on'\n"
        "actions: []\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "binary_sensor.door"),
        ("unknown_entity", "light.gone"),
    ]


@pytest.mark.parametrize(
    ("written", "marked"),
    [
        ("[light.kitchen, light.gone]", "light.gone"),
        ("\n      - light.kitchen\n      - light.gone", "light.gone"),
        ("light.kitchen, light.gone", "light.gone"),
        ('"light.kitchen,  light.gone"', "light.gone"),
        ("Light.Gone", "Light.Gone"),
    ],
    ids=["flow list", "block list", "commas", "commas in quotes", "capitals"],
)
async def test_marks_the_one_item_of_a_list(
    hass: HomeAssistant, written: str, marked: str
) -> None:
    """Test of a list, or text with commas, only what leads nowhere is marked."""
    text = f"- action: light.turn_on\n  target:\n    entity_id: {written}\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", marked)
    ]


async def test_marks_unknown_areas_devices_floors_and_labels(
    hass: HomeAssistant, registries: str
) -> None:
    """Test each kind of reference that leads nowhere is marked, the known ones not."""
    device_id = registries
    gone = "0123456789abcdef0123456789abcdef"
    text = (
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      area_id: [attic, cellar]\n"
        "      floor_id: [upstairs, basement]\n"
        "      label_id: [spooky, haunted]\n"
        f"      device_id: [{device_id}, {gone}]\n"
    )

    found = await _found(hass, text, "yaml", _AUTOMATION)

    assert [
        (placed.kind, placed.key, text[placed.start : placed.end], placed.placeholders)
        for placed in found
    ] == [
        ("unknown_area", "unknown_area_id", "cellar", {"value": "cellar"}),
        ("unknown_floor", "unknown_floor_id", "basement", {"value": "basement"}),
        ("unknown_label", "unknown_label_id", "haunted", {"value": "haunted"}),
        ("unknown_device", "unknown_device", gone, {"value": gone}),
    ]


@pytest.mark.usefixtures("registries")
async def test_an_area_by_its_name_leads_nowhere_written_out(
    hass: HomeAssistant,
) -> None:
    """Test an area written out is an ID: by its name it is unknown, like the repair says."""
    text = "- action: light.turn_on\n  target:\n    area_id: Attic\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_area_id", "Attic")
    ]


async def test_a_quoted_reference_is_marked_without_its_quotes(
    hass: HomeAssistant,
) -> None:
    """Test the value is marked, not the quotes around it."""
    text = "- action: light.turn_on\n  target:\n    area_id: 'cellar'\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_area_id", "cellar")
    ]


@pytest.mark.parametrize(
    "written",
    ["\"{{ 'light.kitchen' }}\"", "!input lamp", "all", "none", "light.kitchen"],
    ids=["template", "input", "all", "none", "known"],
)
async def test_what_the_repairs_leave_alone_is_not_marked(
    hass: HomeAssistant, written: str
) -> None:
    """Test a template, an input, `all` and `none` and a known entity are left alone."""
    text = f"- action: light.turn_on\n  target:\n    entity_id: {written}\n"

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


async def test_a_template_is_marked_once_by_its_own_check(hass: HomeAssistant) -> None:
    """Test a template that names an entity is marked inside it, not again as a whole."""
    text = "- action: light.turn_on\n  target:\n    entity_id: \"{{ 'light.gone' }}\"\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone")
    ]


async def test_a_disabled_step_names_nothing(hass: HomeAssistant) -> None:
    """Test what only a step switched off names is not marked, like the repair."""
    text = (
        "actions:\n"
        "  - action: light.turn_on\n"
        "    enabled: false\n"
        "    target:\n"
        "      entity_id: light.gone\n"
        "      area_id: cellar\n"
    )

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


async def test_a_disabled_trigger_names_nothing(hass: HomeAssistant) -> None:
    """Test a trigger switched off is left out too."""
    text = (
        "triggers:\n"
        "  - trigger: state\n"
        "    enabled: false\n"
        "    entity_id: light.gone\n"
        "actions: []\n"
    )

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


async def test_what_data_holds_is_not_marked(hass: HomeAssistant) -> None:
    """Test references in data, variables and event data are not marked.

    Some of those the repairs read, some not: what an action is handed is
    the action's, and a mark there could be on something that is no
    reference. A miss, rather than a wrong mark.
    """
    text = (
        "variables:\n"
        "  area_id: cellar\n"
        "triggers:\n"
        "  - trigger: event\n"
        "    event_type: haunted\n"
        "    event_data:\n"
        "      entity_id: light.gone\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    data:\n"
        "      entity_id: light.vanished\n"
    )

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


async def test_an_action_of_a_disabled_integration_is_not_marked(
    hass: HomeAssistant,
) -> None:
    """Test an action of an integration switched off is not unknown, like the repair."""
    MockConfigEntry(domain="webostv", disabled_by=ConfigEntryDisabler.USER).add_to_hass(
        hass
    )
    text = "- action: webostv.button\n- action: light.turn_onn\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_action", "light.turn_onn")
    ]


async def test_an_alias_is_marked_once_where_it_is_written(
    hass: HomeAssistant,
) -> None:
    """Test a reference used twice through an alias is marked once, at its anchor."""
    text = (
        "- action: light.turn_on\n"
        "  target:\n"
        "    entity_id: &lamp light.gone\n"
        "- action: light.turn_on\n"
        "  target:\n"
        "    entity_id: *lamp\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone")
    ]


@pytest.mark.parametrize(
    ("first", "second", "unknown"),
    [
        ("light.gone", "light.kitchen", ["light.gone"]),
        ("light.kitchen", "light.gone", ["light.gone"]),
        ("light.gone", "light.gone", ["light.gone"]),
        ("light.gone", "light.away", ["light.away", "light.gone"]),
        ("light.kitchen", "light.kitchen", []),
    ],
)
async def test_an_alias_in_two_loops_is_checked_with_the_items_of_each(
    hass: HomeAssistant, first: str, second: str, unknown: list[str]
) -> None:
    """Test a template used in two loops through an alias looks up the items of both.

    Only the items of the last loop were looked up: a lamp gone in the
    other loop was not marked. What both loops find is marked once.
    """
    text = (
        "sequence:\n"
        "  - repeat:\n"
        f"      for_each: [{first}]\n"
        "      sequence:\n"
        "        - action: light.turn_on\n"
        "          data:\n"
        '            message: &lookup "{{ states(repeat.item) }}"\n'
        "  - repeat:\n"
        f"      for_each: [{second}]\n"
        "      sequence:\n"
        "        - action: light.turn_on\n"
        "          data:\n"
        "            message: *lookup\n"
    )

    found = await _found(hass, text, "yaml", _SCRIPT)

    assert [
        (placed.key, text[placed.start : placed.end], placed.placeholders["entity_id"])
        for placed in found
    ] == [
        ("unknown_entity", '"{{ states(repeat.item) }}"', entity_id)
        for entity_id in unknown
    ]


async def test_an_alias_is_a_reference_only_where_it_is_used_as_one(
    hass: HomeAssistant,
) -> None:
    """Test what an alias writes out is an entity only in the loop where it is one.

    Under `entity_id` in a loop over the kitchen lamp, in a message in a
    loop over a lamp that is gone: the message names no entity, nothing
    is marked. Taken as a reference everywhere, with the items of the
    last loop, the lamp in the message was.
    """
    text = (
        "sequence:\n"
        "  - repeat:\n"
        "      for_each: [light.kitchen]\n"
        "      sequence:\n"
        "        - action: light.turn_on\n"
        "          target:\n"
        '            entity_id: &item "{{ repeat.item }}"\n'
        "  - repeat:\n"
        "      for_each: [light.gone]\n"
        "      sequence:\n"
        "        - action: light.turn_on\n"
        "          data:\n"
        "            message: *item\n"
    )

    assert await _marked(hass, text, "yaml", _SCRIPT) == []


async def test_a_merged_target_is_read(hass: HomeAssistant) -> None:
    """Test a target merged in with `<<` is read, and marked where it is written."""
    text = (
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target: &target\n"
        "      area_id: cellar\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      <<: *target\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_area_id", "cellar")
    ]


@pytest.mark.parametrize(
    "text",
    [
        "trigger: state\nentity_id: light.gone\n",
        "condition: state\nentity_id: light.gone\nstate: 'on'\n",
        "action: light.turn_on\ntarget:\n  entity_id: light.gone\n",
        (
            "- if:\n"
            "    - condition: state\n"
            "      entity_id: light.gone\n"
            "      state: 'on'\n"
            "  then: []\n"
        ),
    ],
    ids=["trigger", "condition", "step", "steps"],
)
@pytest.mark.parametrize(
    "context", [_AUTOMATION, _SCRIPT], ids=["automation", "script"]
)
async def test_a_part_on_its_own_is_checked(
    hass: HomeAssistant, text: str, context: Context
) -> None:
    """Test one trigger, condition or step in the editor is checked as part of one."""
    assert await _marked(hass, text, "yaml", context) == [
        ("unknown_entity", "light.gone")
    ]


async def test_a_whole_script_is_checked(hass: HomeAssistant) -> None:
    """Test the steps of a script are checked, and its fields left alone."""
    text = (
        "alias: Haunt\n"
        "fields:\n"
        "  lamp:\n"
        "    default: light.vanished\n"
        "sequence:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.gone\n"
    )

    assert await _marked(hass, text, "yaml", _SCRIPT) == [
        ("unknown_entity", "light.gone")
    ]


async def test_steps_that_do_not_validate_yet_are_still_read(
    hass: HomeAssistant,
) -> None:
    """Test a draft halfway through is read by Spook's own readers, saying less."""
    text = (
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.gone\n"
        "  - delay: soon\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone")
    ]


async def test_one_made_from_a_blueprint_is_left_alone(hass: HomeAssistant) -> None:
    """Test the inputs of a blueprint are values: what they go into is the blueprint's."""
    text = "use_blueprint:\n  path: haunted.yaml\n  input:\n    entity_id: light.gone\n"

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


@pytest.mark.parametrize("kind", [None, "template", "tools"])
async def test_references_are_only_checked_where_repairs_read_them(
    hass: HomeAssistant, kind: str | None
) -> None:
    """Test elsewhere a reference written out is left alone: no repair reads it there.

    A dashboard has repairs of its own, tested further down.
    """
    text = "- action: light.turn_on\n  target:\n    entity_id: light.gone\n"

    assert not await _marked(hass, text, "yaml", Context(kind=kind))


async def test_a_reference_is_marked_after_an_escape(hass: HomeAssistant) -> None:
    """Test a mark in text with an escape before it still lands on the item."""
    text = (
        'alias: "\\U0001F47B haunted"\n'
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        '      entity_id: "\\x6Cight.kitchen, light.gone"\n'
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone")
    ]


async def test_marks_items_of_a_long_list_with_commas(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test each item of a long list with commas is placed, the value mapped once."""
    hass.states.async_set("light.lamp_0", "on")
    known = ", ".join(["light.lamp_0"] * 500)
    text = (
        "- action: light.turn_on\n"
        "  target:\n"
        f'    entity_id: "{known}, light.gone_1, light.gone_2"\n'
    )
    mapped = template_checking._template_in_yaml  # noqa: SLF001  # pylint: disable=protected-access
    calls: list[str] = []

    def counted(node: yaml.ScalarNode, text: str) -> Any:
        calls.append(node.value)
        return mapped(node, text)

    monkeypatch.setattr(template_checking, "_template_in_yaml", counted)

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone_1"),
        ("unknown_entity", "light.gone_2"),
    ]
    assert len(calls) == 1


async def test_the_fields_of_a_script_are_values(hass: HomeAssistant) -> None:
    """Test a field's default or example is not marked, nor an action in there.

    Only the target names the entity as the repair reads it. What a field
    holds is what somebody might hand the script, never a reference of its own.
    """
    text = (
        "fields:\n"
        "  lamp:\n"
        "    example: light.gone\n"
        "    default:\n"
        "      entity_id: light.gone\n"
        "      action: light.turn_onn\n"
        "    selector:\n"
        "      entity:\n"
        "sequence:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.gone\n"
    )

    assert await _marked(hass, text, "yaml", _SCRIPT) == [
        ("unknown_entity", "light.gone")
    ]
    [placed] = await _found(hass, text, "yaml", _SCRIPT)
    assert placed.start == text.rindex("light.gone")


async def test_an_alias_used_as_two_kinds_is_marked_as_both(
    hass: HomeAssistant,
) -> None:
    """Test an anchor used as an area and as a label gets both marks."""
    text = (
        "- action: light.turn_on\n"
        "  target:\n"
        "    area_id: &place cellar\n"
        "    label_id: *place\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_area_id", "cellar"),
        ("unknown_label_id", "cellar"),
    ]


@pytest.mark.parametrize(
    ("trigger", "context"),
    [
        ("  - trigger: event\n    event_type: 42\n", _AUTOMATION),
        ("  - trigger: event\n    event_type: {half: way}\n", _AUTOMATION),
        ("  - trigger: light.x\n    options: soon\n", _AUTOMATION),
        ("  - wait_for_trigger: state\n", _SCRIPT),
        ("  - wait_for_trigger:\n      - trigger: zone\n        zone: {}\n", _SCRIPT),
    ],
    ids=["event type number", "event type mapping", "options text", "text", "zone"],
)
async def test_a_draft_halfway_through_still_has_its_references_marked(
    hass: HomeAssistant, trigger: str, context: Context
) -> None:
    """Test a trigger still being typed does not take the other findings down."""
    key = "triggers" if context is _AUTOMATION else "sequence"
    text = (
        f"{key}:\n"
        f"{trigger}"
        f"{'actions:' if context is _AUTOMATION else ''}\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: light.gone\n"
    )

    assert await _marked(hass, text, "yaml", context) == [
        ("unknown_entity", "light.gone")
    ]


async def test_a_reader_that_trips_leaves_the_templates_checked(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a reference repair raising on a draft only silences its own part."""

    async def trips(*_args: Any) -> dict[str, list[str]]:
        raise TypeError

    monkeypatch.setattr(template_checking, "async_unknown_references", trips)
    text = (
        "- action: light.turn_on\n"
        "  target:\n"
        "    entity_id: light.gone\n"
        "  data:\n"
        "    brightness: \"{{ states('light.away') | int }}\"\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.away")
    ]


def _brightness(threshold: str) -> str:
    """Return an automation with a brightness trigger comparing against this."""
    return (
        "triggers:\n"
        "  - trigger: light.brightness_crossed_threshold\n"
        "    target:\n"
        "      entity_id: light.kitchen\n"
        "    options:\n"
        "      threshold:\n"
        f"{threshold}"
        "actions: []\n"
    )


@pytest.mark.parametrize(
    ("threshold", "marked"),
    [
        (
            (
                "        type: above\n"
                "        value:\n"
                "          entity: input_number.gone\n"
            ),
            ["input_number.gone"],
        ),
        (
            (
                "        type: between\n"
                "        value_min:\n"
                "          active_choice: entity\n"
                "          entity: input_number.gone\n"
                "          number: 5\n"
                "        value_max:\n"
                "          number: 80\n"
            ),
            ["input_number.gone"],
        ),
        (
            (
                "        type: above\n"
                "        value:\n"
                "          active_choice: number\n"
                "          entity: input_number.gone\n"
                "          number: 5\n"
            ),
            [],
        ),
        (
            (
                "        type: above\n"
                "        value:\n"
                "          entity: input_number.gone\n"
                "          number: 5\n"
            ),
            [],
        ),
        (
            (
                "        type: below\n"
                "        value_min:\n"
                "          entity: input_number.gone\n"
            ),
            [],
        ),
    ],
    ids=["entity", "chosen", "number chosen", "number wins", "entry of no type"],
)
async def test_marks_the_entity_a_threshold_compares_against(
    hass: HomeAssistant, threshold: str, marked: list[str]
) -> None:
    """Test a threshold entity is marked only where the repair counts it."""
    hass.states.async_set("light.kitchen", "on")

    assert await _marked(hass, _brightness(threshold), "yaml", _AUTOMATION) == [
        ("unknown_entity", entity_id) for entity_id in marked
    ]


async def test_a_threshold_in_data_or_switched_off_is_not_marked(
    hass: HomeAssistant,
) -> None:
    """Test a threshold handed over as data, or in a disabled step, is left alone."""
    threshold = (
        "          type: above\n"
        "          value:\n"
        "            entity: input_number.gone\n"
    )
    text = (
        "actions:\n"
        "  - action: script.haunt\n"
        "    data:\n"
        "      condition: light.is_brightness\n"
        "      options:\n"
        "        threshold:\n"
        f"  {threshold}"
        "  - wait_for_trigger:\n"
        "      - trigger: light.brightness_crossed_threshold\n"
        "        enabled: false\n"
        "        options:\n"
        "          threshold:\n"
        f"  {threshold}"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_action", "script.haunt")
    ]


@pytest.mark.parametrize(
    ("text", "context"),
    [
        ("actions:\n  - scene: scene.gone\n  - scene: scene.cozy\n", _AUTOMATION),
        ("sequence:\n  - scene: scene.gone\n  - scene: scene.cozy\n", _SCRIPT),
        ("- scene: scene.gone\n", _AUTOMATION),
    ],
    ids=["automation", "script", "a step on its own"],
)
async def test_marks_the_scene_a_step_turns_on(
    hass: HomeAssistant, text: str, context: Context
) -> None:
    """Test the scene of a `scene` step is marked, like Home Assistant lists it."""
    hass.states.async_set("scene.cozy", "scening")

    assert await _marked(hass, text, "yaml", context) == [
        ("unknown_entity", "scene.gone")
    ]


async def test_a_scene_that_is_no_step_is_not_marked(hass: HomeAssistant) -> None:
    """Test `scene` in what an action is handed is a value, not a step."""
    text = (
        "actions:\n"
        "  - action: script.turn_on\n"
        "    target:\n"
        "      entity_id: script.haunt\n"
        "    data:\n"
        "      variables:\n"
        "        scene: scene.gone\n"
    )
    hass.states.async_set("script.haunt", "off")
    hass.services.async_register("script", "turn_on", lambda _call: None)

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


@pytest.mark.parametrize(
    ("state", "marked"),
    [
        ("input_select.gone", ["input_select.gone"]),
        ("[input_select.mode, input_select.gone]", ["input_select.gone"]),
        ("light.gone", []),
        ("Input_Select.Gone", []),
    ],
    ids=["helper", "list", "not a helper", "not as Home Assistant matches it"],
)
async def test_marks_the_helper_a_state_condition_compares_with(
    hass: HomeAssistant, state: str, marked: list[str]
) -> None:
    """Test only an input helper a state condition compares with is marked."""
    hass.states.async_set("input_select.house", "home")
    hass.states.async_set("input_select.mode", "home")
    text = (
        "conditions:\n"
        "  - condition: state\n"
        "    entity_id: input_select.house\n"
        f"    state: {state}\n"
        "actions: []\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", entity_id) for entity_id in marked
    ]


async def test_a_state_trigger_takes_its_states_as_written(
    hass: HomeAssistant,
) -> None:
    """Test a state trigger's `to` is a state, never a helper to compare with."""
    hass.states.async_set("input_select.house", "home")
    text = (
        "triggers:\n"
        "  - trigger: state\n"
        "    entity_id: input_select.house\n"
        "    to: input_select.gone\n"
        "actions: []\n"
    )

    assert not await _marked(hass, text, "yaml", _AUTOMATION)


async def test_a_group_of_triggers_on_its_own_is_read_as_triggers(
    hass: HomeAssistant,
) -> None:
    """Test a `triggers` group in a list of triggers has its zone marked.

    In an automation: the script repair reads no zone of a trigger it waits
    for, so there it is not marked either.
    """
    hass.states.async_set("person.casper", "home")
    text = (
        "- triggers:\n"
        "    - trigger: zone\n"
        "      entity_id: person.casper\n"
        "      zone: zone.gone\n"
        "      event: enter\n"
    )

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "zone.gone")
    ]
    assert not await _marked(hass, text, "yaml", _SCRIPT)


async def test_references_are_read_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the draft is not kept for its references, check after check.

    Every round of typing is a new configuration: remembered by identity,
    each would stay until the cache drops it.
    """
    remembering: list[bool] = []
    unknown_references = template_checking.async_unknown_references
    compared_references = template_checking._compared_references  # noqa: SLF001  # pylint: disable=protected-access

    async def _asking(*args: Any) -> dict[str, list[str]]:
        remembering.append(configuration_cache._REMEMBERING.get())  # noqa: SLF001  # pylint: disable=protected-access
        return await unknown_references(*args)

    def _collecting(config: Any) -> list[tuple[str, yaml.ScalarNode]]:
        remembering.append(configuration_cache._REMEMBERING.get())  # noqa: SLF001  # pylint: disable=protected-access
        return compared_references(config)

    monkeypatch.setattr(template_checking, "async_unknown_references", _asking)
    monkeypatch.setattr(template_checking, "_compared_references", _collecting)
    text = "- action: light.turn_on\n  target:\n    entity_id: light.gone\n"

    assert await _marked(hass, text, "yaml", _AUTOMATION) == [
        ("unknown_entity", "light.gone")
    ]
    assert remembering == [False, False]


@pytest.mark.parametrize(
    "text",
    [
        (
            "condition: and\n"
            "enabled: false\n"
            "conditions:\n"
            "  - condition: state\n"
            "    entity_id: input_select.house\n"
            "    state: input_select.gone\n"
            "  - condition: state\n"
            "    entity_id: light.gone\n"
            "    state: 'on'\n"
        ),
        "trigger: state\nenabled: false\nentity_id: light.gone\n",
        (
            "action: light.turn_on\n"
            "enabled: false\n"
            "target:\n"
            "  entity_id: light.gone\n"
            "  area_id: cellar\n"
        ),
        "scene: scene.gone\nenabled: false\n",
        (
            "trigger: light.brightness_crossed_threshold\n"
            "enabled: false\n"
            "options:\n"
            "  threshold:\n"
            "    type: above\n"
            "    value:\n"
            "      entity: input_number.gone\n"
        ),
    ],
    ids=["condition", "trigger", "step", "scene", "threshold"],
)
@pytest.mark.parametrize(
    "context", [_AUTOMATION, _SCRIPT], ids=["automation", "script"]
)
async def test_a_part_switched_off_on_its_own_names_nothing(
    hass: HomeAssistant, text: str, context: Context
) -> None:
    """Test a trigger, condition or step in the editor that is switched off is left out."""
    hass.states.async_set("input_select.house", "home")

    assert not await _marked(hass, text, "yaml", context)


def test_what_is_named_by_what_it_is_stops_at_a_part_switched_off() -> None:
    """Test the root of the YAML switched off is left out too, not only below it."""
    text = (
        "condition: and\n"
        "enabled: false\n"
        "conditions:\n"
        "  - condition: state\n"
        "    entity_id: input_select.house\n"
        "    state: input_select.gone\n"
    )
    _found_in_yaml, config = template_checking.read_yaml(text)

    assert not template_checking._compared_references(config)  # noqa: SLF001  # pylint: disable=protected-access

    config["enabled"] = True
    assert [
        node.value
        for _label, node in template_checking._compared_references(config)  # noqa: SLF001  # pylint: disable=protected-access
    ] == ["input_select.gone"]


# References written out on a dashboard. The dashboard repairs decide what
# leads nowhere, by their own walks; these hold where it is marked.

_DASHBOARD = Context(kind="dashboard")


def _with_details(found: list[Placed], text: str) -> list[tuple[str, str, str]]:
    """Return each finding as its kind, key and the text it marks."""
    return [
        (placed.kind, placed.key, text[placed.start : placed.end]) for placed in found
    ]


async def test_marks_each_kind_on_a_whole_dashboard(
    hass: HomeAssistant, registries: str
) -> None:
    """Test each kind of reference on a dashboard that leads nowhere is marked.

    The known ones next to them are not.
    """
    device_id = registries
    gone = "0123456789abcdef0123456789abcdef"
    text = (
        "title: Haunted\n"
        "views:\n"
        "  - title: Home\n"
        "    cards:\n"
        "      - type: tile\n"
        "        entity: light.gone\n"
        "      - type: tile\n"
        "        entity: light.kitchen\n"
        "      - type: area\n"
        "        area: cellar\n"
        "      - type: area\n"
        "        area: attic\n"
        "      - type: button\n"
        "        tap_action:\n"
        "          action: perform-action\n"
        "          perform_action: light.flip\n"
        "          target:\n"
        f"            device_id: [{device_id}, {gone}]\n"
        "            floor_id: [upstairs, basement]\n"
        "            label_id: [spooky, haunted]\n"
        "      - type: button\n"
        "        tap_action:\n"
        "          action: perform-action\n"
        "          perform_action: light.turn_on\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert _with_details(found, text) == [
        ("unknown_entity", "unknown_entity", "light.gone"),
        ("unknown_area", "unknown_area_id", "cellar"),
        ("unknown_action", "unknown_action", "light.flip"),
        ("unknown_device", "unknown_device", gone),
        ("unknown_floor", "unknown_floor_id", "basement"),
        ("unknown_label", "unknown_label_id", "haunted"),
    ]
    assert found[0].placeholders == {"entity_id": "light.gone"}
    assert found[1].placeholders == {"value": "cellar"}
    assert found[2].placeholders == {"action": "light.flip"}


async def test_marks_what_a_view_names(hass: HomeAssistant) -> None:
    """Test a view on its own is read like the repairs read it in a dashboard.

    Its badges, a badge written as just an entity, and the cards of its
    sections and their heading badges.
    """
    text = (
        "title: Home\n"
        "type: sections\n"
        "badges:\n"
        "  - light.gone_badge\n"
        "  - type: entity\n"
        "    entity: light.kitchen\n"
        "sections:\n"
        "  - type: grid\n"
        "    cards:\n"
        "      - type: heading\n"
        "        heading: Lights\n"
        "        badges:\n"
        "          - entity: light.gone_heading\n"
        "      - type: entities\n"
        "        entities:\n"
        "          - light.kitchen\n"
        "          - entity: light.gone_row\n"
    )

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_entity", "light.gone_badge"),
        ("unknown_entity", "light.gone_heading"),
        ("unknown_entity", "light.gone_row"),
    ]


@pytest.mark.parametrize(
    ("written", "marked"),
    [
        ("[light.kitchen, light.gone]", "light.gone"),
        ("\n  - light.kitchen\n  - light.gone", "light.gone"),
        ("light.kitchen, light.gone", "light.gone"),
        ('"light.kitchen,  light.gone"', "light.gone"),
        ("'light.gone'", "light.gone"),
    ],
    ids=["flow list", "block list", "commas", "commas in quotes", "quoted"],
)
async def test_marks_the_one_item_on_a_card(
    hass: HomeAssistant, written: str, marked: str
) -> None:
    """Test of a card on its own, only the item that leads nowhere is marked."""
    text = f"type: glance\nentities: {written}\n"

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [("unknown_entity", marked)]


async def test_an_entity_with_capitals_is_marked_as_written(
    hass: HomeAssistant,
) -> None:
    """Test a card that names an entity with capitals finds nothing, like the repair says.

    The frontend looks it up as written, and no entity has capitals. What
    it most likely meant is the one in lower case.
    """
    text = "type: tile\nentity: Light.Kitchen\n"

    [placed] = await _found(hass, text, "yaml", _DASHBOARD)

    assert text[placed.start : placed.end] == "Light.Kitchen"
    assert placed.key == "unknown_entity_renamed"
    assert placed.placeholders == {
        "entity_id": "Light.Kitchen",
        "did_you_mean": "light.kitchen",
    }


async def test_marks_what_is_no_entity_id_on_a_core_card(hass: HomeAssistant) -> None:
    """Test a core card's entity field holding no entity ID is marked as such.

    A custom card does with its fields what it likes, so it is left alone.
    """
    text = (
        "type: vertical-stack\n"
        "cards:\n"
        "  - type: tile\n"
        "    entity: cover.blind.current_position\n"
        "  - type: custom:gauge-card\n"
        "    entity: cover.blind.current_position\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert [(placed.key, placed.start) for placed in found] == [
        ("not_entity_id", text.index("cover.blind"))
    ]
    assert found[0].placeholders == {"value": "cover.blind.current_position"}


@pytest.mark.parametrize(
    "card",
    [
        "type: tile\nentity: \"{{ 'light.gone' }}\"\n",
        "type: custom:decluttering-card\nentity: '[[lamp]]'\n",
        "type: custom:template-entity-row\nentity: config.entity\n",
        (
            "type: custom:button-card\n"
            "name: light.gone\n"
            "variables:\n"
            "  lamp_entity: light.gone\n"
        ),
        "type: custom:air-card\nco2_entity: ghost.gone\n",
        "type: logbook\nentities:\n  - log.critical_messages\n",
        (
            "type: custom:auto-entities\n"
            "filter:\n"
            "  include:\n"
            "    - entity_id: light.gone\n"
        ),
        "type: tile\nentity: !secret lamp\n",
        "type: button\naction: light.flip\nservice: light.flip\n",
        (
            "type: custom:floorplan-card\n"
            "tap_action:\n"
            "  action: perform-action\n"
            "  perform_action: floorplan.class_set\n"
        ),
        "type: tile\nentity: light.kitchen\n",
    ],
    ids=[
        "template",
        "placeholder",
        "row placeholder",
        "custom key",
        "custom entity under no domain",
        "logbook entry under no domain",
        "filter",
        "secret",
        "action outside a tap action",
        "card own action",
        "known",
    ],
)
async def test_what_the_dashboard_repairs_pass_over_is_not_marked(
    hass: HomeAssistant, card: str
) -> None:
    """Test what the repairs do not read, or read as fine, is not marked."""
    assert not await _marked(hass, card, "yaml", _DASHBOARD)


async def test_a_custom_card_is_read_only_where_the_repairs_read_it(
    hass: HomeAssistant,
) -> None:
    """Test of a custom card, its `entity` and its own `_entity` keys are marked.

    Not its name, which happens to look like an entity, nor an `_entity` key
    in a mapping below it, which is no field of the card.
    """
    text = (
        "type: custom:air-card\n"
        "name: sensor.gone_name\n"
        "entity: sensor.gone_entity\n"
        "co2_entity: sensor.gone_co2\n"
        "variables:\n"
        "  pm25_entity: sensor.gone_pm25\n"
    )

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_entity", "sensor.gone_entity"),
        ("unknown_entity", "sensor.gone_co2"),
    ]


async def test_a_card_kept_at_the_root_of_a_dashboard_is_not_marked(
    hass: HomeAssistant,
) -> None:
    """Test a card kept for another card to fill in is only read where a view uses it.

    The repairs read the views of a dashboard, and the strategy that makes
    them: the same entity at the root is no mark, in a view it is.
    """
    text = (
        "decluttering_templates:\n"
        "  lamp:\n"
        "    card:\n"
        "      type: tile\n"
        "      entity: light.gone\n"
        "views:\n"
        "  - cards:\n"
        "      - type: tile\n"
        "        entity: light.gone\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert [placed.start for placed in found] == [text.rindex("light.gone")]


async def test_a_strategy_is_read_but_not_for_its_actions(
    hass: HomeAssistant,
) -> None:
    """Test the options of a strategy are read, like the repairs read them.

    Except for an action: the action repair reads only the views.
    """
    text = (
        "strategy:\n"
        "  type: areas\n"
        "  areas_options:\n"
        "    cellar:\n"
        "      groups_options:\n"
        "        lights:\n"
        "          hidden: [light.gone]\n"
        "  tap_action:\n"
        "    action: perform-action\n"
        "    perform_action: light.flip\n"
    )

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_area_id", "cellar"),
        ("unknown_entity", "light.gone"),
    ]


async def test_a_logbook_card_reads_only_entities_under_a_domain(
    hass: HomeAssistant,
) -> None:
    """Test a logbook card's made up entry is left alone, a lamp next to it not."""
    text = "type: logbook\nentities:\n  - log.critical_messages\n  - light.gone\n"

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_entity", "light.gone")
    ]


async def test_an_alias_on_a_dashboard_is_marked_once_where_it_is_written(
    hass: HomeAssistant,
) -> None:
    """Test an alias is the value it points at: marked where that is written, once."""
    text = (
        "type: vertical-stack\n"
        "cards:\n"
        "  - type: tile\n"
        "    entity: &lamp light.gone\n"
        "  - type: tile\n"
        "    entity: *lamp\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert [(placed.key, placed.start) for placed in found] == [
        ("unknown_entity", text.index("light.gone"))
    ]


async def test_a_merged_card_on_a_dashboard_is_read(hass: HomeAssistant) -> None:
    """Test what a card takes from a merge key is read where the repairs read it.

    The name of the custom card it merges is no reference, in either card.
    The entity the tile gets from it is, marked where it is written.
    """
    text = (
        "type: vertical-stack\n"
        "cards:\n"
        "  - &spooky\n"
        "    type: custom:spooky-card\n"
        "    name: light.gone\n"
        "    lamp: light.away\n"
        "  - <<: *spooky\n"
        "    type: tile\n"
        "    entity: light.kitchen\n"
        "  - <<: *spooky\n"
        "    type: area\n"
        "    area: cellar\n"
    )

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_area_id", "cellar")
    ]

    merged = text.replace("    lamp: light.away\n", "    entity: light.away\n", 1)
    merged = merged.replace("    entity: light.kitchen\n", "", 1)
    assert await _marked(hass, merged, "yaml", _DASHBOARD) == [
        ("unknown_entity", "light.away"),
        ("unknown_area_id", "cellar"),
    ]


async def test_a_split_device_is_marked_only_where_the_browser_looks(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry
) -> None:
    """Test the ID of a split device is marked where it finds nothing, only there.

    An action still finds the devices it was split into. The location
    condition of a card looks it up in the devices the browser has.
    """
    split_device(hass, device_registry)
    text = (
        "type: button\n"
        "tap_action:\n"
        "  action: perform-action\n"
        "  perform_action: light.turn_on\n"
        "  target:\n"
        f"    device_id: {OLD_DEVICE_ID}\n"
        "visibility:\n"
        "  - condition: location\n"
        "    target:\n"
        f"      device_id: {OLD_DEVICE_ID}\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert [(placed.key, placed.start) for placed in found] == [
        ("unknown_device", text.rindex(OLD_DEVICE_ID))
    ]


async def test_a_split_device_in_a_card_kept_at_the_root_is_not_marked(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry
) -> None:
    """Test the browser's own device lookups count only in what is read.

    A card kept at the root of a dashboard, for another card to fill in, is
    read where a view uses it, not at the root. The one in the view is
    marked.
    """
    split_device(hass, device_registry)
    location = (
        "visibility:\n"
        "  - condition: location\n"
        "    target:\n"
        f"      device_id: {OLD_DEVICE_ID}\n"
    )
    root = "decluttering_templates:\n  kept:\n    card:\n      type: button\n"
    root += "".join(f"      {line}\n" for line in location.splitlines())
    view = "views:\n  - cards:\n      - type: button\n"
    view += "".join(f"        {line}\n" for line in location.splitlines())

    assert await _found(hass, root + "views: []\n", "yaml", _DASHBOARD) == []

    text = root + view
    found = await _found(hass, text, "yaml", _DASHBOARD)
    assert [(placed.key, placed.start) for placed in found] == [
        ("unknown_device", text.rindex(OLD_DEVICE_ID))
    ]

    # In a view it is targeted by an action, which still finds the devices
    # it was split into: the card at the root makes it no less so.
    action = (
        "views:\n"
        "  - cards:\n"
        "      - type: button\n"
        "        tap_action:\n"
        "          action: perform-action\n"
        "          perform_action: light.turn_on\n"
        "          target:\n"
        f"            device_id: {OLD_DEVICE_ID}\n"
    )
    assert await _found(hass, root + action, "yaml", _DASHBOARD) == []
    _found_in_yaml, config = template_checking.read_yaml(root + action)
    assert not async_unknown_dashboard_device_ids(hass, config, {OLD_DEVICE_ID})


async def test_a_dashboard_is_marked_for_what_its_draft_check_reports(
    hass: HomeAssistant,
) -> None:
    """Test each value marked is one the dashboard draft check reports too."""
    text = (
        "views:\n"
        "  - cards:\n"
        "      - type: entities\n"
        "        entities:\n"
        "          - light.gone\n"
        "          - type: call-service\n"
        "            name: Flip\n"
        "            action: light.flip\n"
    )
    _found_in_yaml, config = template_checking.read_yaml(text)

    assert await async_check_draft(hass, "dashboard", config) == {
        "entities": ["light.gone"],
        "services": ["light.flip"],
    }
    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_entity", "light.gone"),
        ("unknown_action", "light.flip"),
    ]


async def test_a_dashboard_reader_that_trips_leaves_the_templates_checked(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a dashboard walk raising only silences what is written out."""

    def trips(*_args: Any) -> dict[str, set[str]]:
        raise TypeError

    monkeypatch.setattr(template_checking, "async_unknown_written_on_dashboard", trips)
    text = (
        "type: vertical-stack\n"
        "cards:\n"
        "  - type: tile\n"
        "    entity: light.gone\n"
        "  - type: markdown\n"
        "    content: \"{{ states('light.away') }}\"\n"
    )

    assert await _marked(hass, text, "yaml", _DASHBOARD) == [
        ("unknown_entity", "light.away")
    ]


async def test_dashboard_references_are_read_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the draft is not kept for what its walks read, check after check."""
    remembering: list[bool] = []
    read_on_dashboard = template_checking._read_on_dashboard  # noqa: SLF001  # pylint: disable=protected-access

    def _reading(config: Any) -> Any:
        remembering.append(configuration_cache._REMEMBERING.get())  # noqa: SLF001  # pylint: disable=protected-access
        return read_on_dashboard(config)

    monkeypatch.setattr(template_checking, "_read_on_dashboard", _reading)

    assert await _marked(hass, "type: tile\nentity: light.gone\n", "yaml", _DASHBOARD)
    assert remembering == [False]


async def test_what_a_walk_lets_go_of_is_not_marked_where_it_did(
    hass: HomeAssistant,
) -> None:
    """Test a value the repair reports is not marked where its walk let it go.

    Under no domain Home Assistant knows, a custom card's own key and a
    logbook card's filter are passed over. The same value where the card
    takes any entity is reported, and only that place is marked.
    """
    text = (
        "type: vertical-stack\n"
        "cards:\n"
        "  - type: custom:air-card\n"
        "    co2_entity: log.ghost\n"
        "  - type: logbook\n"
        "    entities:\n"
        "      - log.ghost\n"
        "  - type: custom:air-card\n"
        "    entity: log.ghost\n"
    )

    found = await _found(hass, text, "yaml", _DASHBOARD)

    assert [(placed.key, placed.start) for placed in found] == [
        ("unknown_entity", text.rindex("log.ghost"))
    ]
