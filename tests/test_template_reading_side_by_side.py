"""The old entity reader and the new one, side by side.

The new reader (`template_reading.py`) is held to the construct matrix: on
every row it gives the right answer, or the row is in one of two tables.
A row in either that starts to pass fails, so neither can rot.

`NOT_YET` holds the rows a later, planned piece of work owns. Each names
that piece of work, and what the reader answers until then: a change to
that answer fails too, so a known wrong answer cannot turn into another.

`LEFT_ON_PURPOSE` holds the rows nobody plans to get right: getting them
right costs a mechanism of its own that the shape does not earn. Each says
how the reader is wrong there, a false positive or a miss, and why.

`CORPUS_DIFFERENCES` pins every template of the real-world corpus where
the two readers disagree, triaged against Home Assistant's source: a false
positive the new reader fixes, or a miss it fixes. There is no third kind
on purpose. A regression does not go in; it gets fixed.

Read the scoreboard and the differences with:

    pytest -q -p no:cacheprovider --no-cov \
        tests/test_template_reading_side_by_side.py -k summary -s
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from enum import StrEnum

import pytest

from custom_components.spook.template_reading import How, read_template
from tests.template_construct_matrix import (
    CONSTRUCTS,
    Construct,
    Found,
    Reader,
    Verdict,
    verdict_of,
)
from tests.template_reading_helpers import (
    corpus_templates,
    new_entity_ids,
    old_entity_ids,
    templates_of_construct,
)


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations() -> None:
    """Start no Home Assistant: nothing here needs one."""


@dataclass(frozen=True, slots=True)
class NotYet:
    """A matrix row the new reader does not get right yet, who will, and its answer."""

    owner: str
    why: str
    today: tuple[str, ...] = ()


_FOLDING = "Plan 5.5, constant-folded values"

# The rows the new entity reader does not get right in this slice.
NOT_YET: dict[str, NotYet] = {
    "a_block_set_looked_up": NotYet(
        "Plan 5.5, single-assignment names",
        "A block `set` holds the text it writes, not a literal; following it needs the span of that text.",
    ),
    "format_filled_in": NotYet(_FOLDING, "Only by running `format`."),
    "format_method_filled_in": NotYet(_FOLDING, "Only by running `.format`."),
    "a_literal_replaced_before_the_lookup": NotYet(
        _FOLDING,
        "Only by running `replace`. The new reader finds nothing here, where the old one finds the literal as written, which is wrong.",
    ),
    "a_list_regex_replaced_before_the_lookup": NotYet(
        _FOLDING,
        "Only by running `regex_replace`. The new reader finds nothing, the old one the literal as written, which is wrong.",
    ),
    "lower_case_filter_before_the_lookup": NotYet(_FOLDING, "Only by running `lower`."),
    "a_templated_variable_with_a_suffix": NotYet(
        _FOLDING,
        "Only by joining what the template writes to the text around it. The new reader finds nothing here, where the old one finds the constant alone, which is wrong.",
    ),
    "repeat_items_looked_up": NotYet(
        "The plan's decision list, `variables:` and `repeat.for_each` literals",
        "`repeat.item` is filled in by the run, from the configuration around the template.",
    ),
    "the_smallest_of_a_list": NotYet(
        _FOLDING,
        "Only by working out `min`. The new reader finds both lamps: either may be the smallest as far as it goes.",
        ("light.hallway", "light.kitchen"),
    ),
    "the_smallest_of_values_one_by_one": NotYet(
        _FOLDING, "Only by working out `min`.", ("light.hallway", "light.kitchen")
    ),
    "a_slice_into_expand": NotYet(
        _FOLDING,
        "Only by working out the slice. The new reader finds every item of the list sliced.",
        ("light.hallway", "light.kitchen", "light.porch"),
    ),
}


@dataclass(frozen=True, slots=True)
class LeftOnPurpose:
    """A matrix row the new reader gets wrong on purpose, how, and why."""

    verdict: Verdict
    why: str


_NOBODY_WRITES = "Nobody writes this; getting it right costs a mechanism of its own."

# The rows the new entity reader gets wrong, and nobody plans to fix.
LEFT_ON_PURPOSE: dict[str, LeftOnPurpose] = {
    "a_namespace_attribute_set_by_a_macro": LeftOnPurpose(
        Verdict.FALSE_POSITIVE,
        "The reader does not follow where a macro is called, so what its body sets on a namespace is one of two: that, or what the namespace held before. Following calls into macros is a mechanism of its own.",
    ),
    "a_namespace_attribute_set_in_a_loop_over_several": LeftOnPurpose(
        Verdict.FALSE_POSITIVE,
        _NOBODY_WRITES
        + " The reader takes the loop name for any item, not for the last one the loop sets; that needs the loop run item by item.",
    ),
    "the_first_batch_of_a_list": LeftOnPurpose(
        Verdict.FALSE_POSITIVE,
        _NOBODY_WRITES
        + " The reader takes a batch for any items of the list, not for the ones that land in it; that needs the batches worked out.",
    ),
    "a_templated_variable_with_spaces_around_it": LeftOnPurpose(
        Verdict.MISS,
        _NOBODY_WRITES
        + " What a variable's template writes is taken as written; Home Assistant strips the whole output, but not an item of a list it writes. The reader errs to the miss.",
    ),
    "a_loop_that_writes_and_breaks": LeftOnPurpose(
        Verdict.MISS,
        _NOBODY_WRITES
        + " The walk over the output does not follow `break`, so it takes the loop for two values written side by side, which make no item of the output, and counts nothing written. The reader errs to the miss.",
    ),
    "the_first_item_of_the_first_batch": LeftOnPurpose(
        Verdict.MISS,
        _NOBODY_WRITES
        + " The reader takes a batch for the items of the list, not for a list of lists, so the second `first` picks a character. Telling the levels apart is a step of its own for each filter that groups. The reader errs to the miss.",
    ),
    "the_first_item_of_the_first_slice": LeftOnPurpose(
        Verdict.MISS,
        _NOBODY_WRITES
        + " The same as a batch: the reader takes a slice for the items of the list, not for a list of lists. The reader errs to the miss.",
    ),
    "the_first_item_of_a_flattened_list": LeftOnPurpose(
        Verdict.MISS,
        _NOBODY_WRITES
        + " The reader takes what `flatten` gives for the items of the list it is handed, not for the items of the lists in it; that needs the nesting followed level by level. The reader errs to the miss.",
    ),
    "a_namespace_attribute_set_through_an_alias_of_a_name_given_again": LeftOnPurpose(
        Verdict.OTHER_WRONG,
        _NOBODY_WRITES
        + " A `set` on a namespace is kept by the name the namespace has, so once that name is given another namespace, the `set` through the alias is lost to it and the alias reads what the namespace was given with. Keeping each `set` by which namespace it is needs every merge of branches and scopes to carry that along.",
    ),
    "an_or_chain_too_long_for_core": LeftOnPurpose(
        Verdict.FALSE_POSITIVE,
        "Jinja parses it, Python cannot compile what Jinja makes of it. The reader parses, it does not compile; telling those apart means compiling every template.",
    ),
}


def new_answer(construct: Construct) -> Found:
    """Return what the new entity reader finds in one matrix row."""
    found: set[str] = set()
    for template in templates_of_construct(construct):
        found |= new_entity_ids(template)
    return frozenset(found)


def _right(construct: Construct) -> Found:
    """Return the right entity answer of a row, which every row now has."""
    right = construct.reading(Reader.ENTITIES).right
    assert right is not None, f"{construct.name} has no right answer"
    return right


@pytest.mark.parametrize(
    "construct",
    [pytest.param(construct, id=construct.name) for construct in CONSTRUCTS],
)
def test_the_new_reader_is_right(construct: Construct) -> None:
    """The new entity reader gives the right answer, or the row is not yet."""
    answer = new_answer(construct)
    right = _right(construct)

    if (not_yet := NOT_YET.get(construct.name)) is not None:
        assert answer != right, f"{construct.name} is right now: out of NOT_YET"
        assert answer == frozenset(not_yet.today), (
            f"{construct.name} answers otherwise than NOT_YET says"
        )
    elif (left := LEFT_ON_PURPOSE.get(construct.name)) is not None:
        assert verdict_of(answer, right) is left.verdict, (
            f"{construct.name} is no longer the {left.verdict} LEFT_ON_PURPOSE says"
        )
    else:
        assert answer == right


def test_the_tables_name_rows_that_exist() -> None:
    """A row renamed or removed from the matrix leaves no stale entry."""
    names = {construct.name for construct in CONSTRUCTS}

    assert set(NOT_YET) <= names
    assert set(LEFT_ON_PURPOSE) <= names
    assert not set(NOT_YET) & set(LEFT_ON_PURPOSE)


class Triage(StrEnum):
    """What a difference between the old reader and the new one is."""

    FIXED_FALSE_POSITIVE = "fixed false positive"
    FIXED_MISS = "fixed miss"


@dataclass(frozen=True, slots=True)
class Difference:
    """One template of the corpus where the readers disagree."""

    old_only: frozenset[str]
    new_only: frozenset[str]
    triage: Triage
    why: str


def _difference(
    triage: Triage, why: str, *, old: tuple[str, ...] = (), new: tuple[str, ...] = ()
) -> Difference:
    """Return a difference, written the short way."""
    return Difference(frozenset(old), frozenset(new), triage, why)


_SUBSCRIPT = "A key of an action's response, subscripted: not a lookup (plan 5.3, subscripts on anything but `states`). The entity is the action's target, which the old reader and the new one both leave to the target reader."
_WRITTEN_OUT = "Written out by a template whose output is no reference here (plan 5.3, bare output constants)."
_GIVEN = "A name the configuration gives a plain value, looked up by the template (plan 5.3, names the configuration gives)."

# Every template of the corpus where the two entity readers disagree, by
# where it is. Triaged by hand against Home Assistant's source.
CORPUS_DIFFERENCES: dict[str, Difference] = {
    "automation/action-names-chosen-in-template #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        "Action names in a ternary, written out as the `action`: no entity, and no lookup.",
        old=("switch.turn_off", "switch.turn_on"),
    ),
    "automation/persistent-notification-id-with-iif #0": _difference(
        Triage.FIXED_MISS,
        "Handed to `is_state`, which looks it up. The old reader only reads the domains Spook knows; the repairs drop `persistent_notification.` all the same.",
        new=("persistent_notification.trash_today",),
    ),
    "automation/plus-concatenation-entity-literal #0": _difference(
        Triage.FIXED_MISS,
        "Two literals joined with `~` are one entity ID when it renders, and `states` looks that up.",
        new=("sensor.room_hall_temperature",),
    ),
    "automation/raw-block-hides-entity-text #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        "Inside `raw`, which is text, not code.",
        old=("sensor.hallway_display_text",),
    ),
    "automation/shadowed-template-names #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        _WRITTEN_OUT + " A mapping key in a variable nothing looks up.",
        old=("light.kitchen",),
    ),
    "automation/states-dot-repeat-loop #0": _difference(
        Triage.FIXED_MISS,
        "`states.repeat.state` looks up the entity `repeat.state`: `repeat` is a valid domain name (`AllStates.__getattr__`, `DomainStates.__getattr__`). It is a mistake in the template, and it is what Home Assistant looks up. The case says not to find it: a question for the maintainer.",
        new=("repeat.state",),
    ),
    "automation/todo-response-variable-for-each #0": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("todo.household_chores",)
    ),
    "automation/todo-response-variable-for-each #1": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("todo.household_chores",)
    ),
    "automation/trigger-variables-entity-in-template-trigger #0": _difference(
        Triage.FIXED_MISS, _GIVEN, new=("binary_sensor.back_door",)
    ),
    "automation/trigger-variables-templated-entity-id #0": _difference(
        Triage.FIXED_MISS,
        _GIVEN + " Written out under `entity_id`.",
        new=(
            "climate.dining_room_trv",
            "climate.living_room_trv_left",
            "climate.living_room_trv_right",
        ),
    ),
    "automation/trigger-variables-templated-entity-id #1": _difference(
        Triage.FIXED_MISS,
        _GIVEN + " Through `reject`, written out under `entity_id`.",
        new=(
            "climate.dining_room_trv",
            "climate.living_room_trv_left",
            "climate.living_room_trv_right",
        ),
    ),
    "automation/variables-iif-picks-scene #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        _WRITTEN_OUT
        + " What it writes is found where the variable is written out under `entity_id`, the next difference.",
        old=("scene.daylight", "scene.evening"),
    ),
    "automation/variables-iif-picks-scene #1": _difference(
        Triage.FIXED_MISS,
        "A variable written out under `entity_id`; its template writes out either scene.",
        new=("scene.daylight", "scene.evening"),
    ),
    "automation/variables-mapping-state-to-scene #0": _difference(
        Triage.FIXED_MISS,
        _GIVEN
        + " A member of a `variables:` mapping by a key worked out when it renders, written out under `entity_id`: any of its scenes. The case calls following a variable out of scope for the old reader and lists one scene under `not_find`; Home Assistant targets it all the same.",
        new=(
            "scene.driveway_christmas",
            "scene.driveway_halloween",
            "scene.driveway_new_year",
            "scene.driveway_plain",
        ),
    ),
    "automation/weather-forecast-device-and-entity-target #0": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("weather.home",)
    ),
    "automation/weather-forecast-response-keyed-by-entity #0": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("weather.home",)
    ),
    "automation/weather-forecast-response-keyed-by-entity #1": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("weather.home",)
    ),
    "script/calendar-events-data-template-html #0": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("calendar.family",)
    ),
    "script/todo-get-items-status-filter #0": _difference(
        Triage.FIXED_FALSE_POSITIVE, _SUBSCRIPT, old=("todo.chores",)
    ),
    "script/namespace-loop-over-variable-list-with-secret #0": _difference(
        Triage.FIXED_MISS,
        _GIVEN
        + " A loop over a `variables:` list: the loop name is each item, and `states` and `state_attr` look each up.",
        new=(
            "sensor.back_door_battery",
            "sensor.front_door_battery",
            "sensor.garage_motion_battery",
        ),
    ),
    "dashboard/auto-entities-template-builds-cards #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        _WRITTEN_OUT
        + " A card configuration a dashboard card renders; the case says not to find it.",
        old=("sensor.power_demand",),
    ),
    "dashboard/perform-action-data-entity-id-template #0": _difference(
        Triage.FIXED_MISS,
        "Two literals joined with `~`, written out under `entity_id`.",
        new=("light.hallway",),
    ),
}


def corpus_differences() -> dict[str, tuple[frozenset[str], frozenset[str]]]:
    """Return where the readers disagree over the corpus: what each finds alone."""
    found = {}
    for template in corpus_templates():
        old, new = old_entity_ids(template), new_entity_ids(template)
        if old != new:
            found[template.origin] = (old - new, new - old)
    return found


def test_every_corpus_difference_is_triaged() -> None:
    """The readers disagree on the corpus exactly where the table says."""
    pinned = {
        origin: (difference.old_only, difference.new_only)
        for origin, difference in CORPUS_DIFFERENCES.items()
    }

    assert corpus_differences() == pinned


# The lookups the plan's ruling on more than one kind covers.
_TAKES_MORE_THAN_ONE_KIND = frozenset(
    {"area_devices", "area_entities", "area_id", "area_name", "device_attr"}
    | {"device_id", "device_name", "floor_areas", "floor_entities", "floor_id"}
    | {"floor_name", "is_device_attr", "label_areas", "label_description"}
    | {"label_devices", "label_entities", "label_id", "label_name", "labels"}
)
_BY_THE_DOT = frozenset({"device_attr", "is_device_attr"})


def _kinds_answer(construct: Construct) -> Found:
    """Return the `lookups` answer, taken from the record as it is.

    Not a reader: the proof that the record already holds what the reader
    of a later slice will need.
    """
    found: set[str | tuple[str, str]] = set()
    for template in templates_of_construct(construct):
        reading = read_template(template.template, template.shadowed)
        for finding in reading.findings:
            if (
                finding.how is not How.LOOKED_UP
                or finding.lookup not in _TAKES_MORE_THAN_ONE_KIND
            ):
                continue
            kinds = [kind.value for kind in finding.kinds]
            if finding.lookup in _BY_THE_DOT:
                # With a dot, what `device_id` takes; without, a device ID.
                kinds = kinds[:2] if "." in finding.value else kinds[2:]
            found.add((finding.value, ", ".join(kinds)))
    return frozenset(found)


@pytest.mark.parametrize(
    "construct",
    [
        pytest.param(construct, id=construct.name)
        for construct in CONSTRUCTS
        if construct.lookups is not None
    ],
)
def test_the_record_holds_every_kind_a_lookup_may_take(construct: Construct) -> None:
    """What a lookup taking more than one kind is handed is in the record."""
    assert construct.lookups is not None
    assert _kinds_answer(construct) == construct.lookups.right


def scoreboard() -> str:
    """Return the old and the new entity reader over the matrix, and the corpus."""
    old: Counter[str] = Counter()
    new: Counter[str] = Counter()
    for construct in CONSTRUCTS:
        right = _right(construct)
        today = construct.reading(Reader.ENTITIES).today
        old[verdict_of(today, right).value] += 1
        if construct.name in NOT_YET:
            new["not yet"] += 1
        elif construct.name in LEFT_ON_PURPOSE:
            new["left on purpose"] += 1
        else:
            new[verdict_of(new_answer(construct), right).value] += 1

    columns = [*(verdict.value for verdict in Verdict if verdict is not Verdict.UNSURE)]
    columns += ["not yet", "left on purpose"]
    lines = [
        f"Entities over {len(CONSTRUCTS)} matrix rows",
        f"{'':8}" + "".join(f"{column:>16}" for column in columns),
        f"{'old':8}" + "".join(f"{old[column]:>16}" for column in columns),
        f"{'new':8}" + "".join(f"{new[column]:>16}" for column in columns),
        "",
        "Not yet",
    ]
    lines.extend(
        f"  {name}: {not_yet.owner}. {not_yet.why}" for name, not_yet in NOT_YET.items()
    )
    lines += ["", "Left on purpose"]
    lines.extend(
        f"  {name}: {left.verdict}. {left.why}"
        for name, left in LEFT_ON_PURPOSE.items()
    )

    templates = corpus_templates()
    triage = Counter(difference.triage for difference in CORPUS_DIFFERENCES.values())
    lines += [
        "",
        f"Corpus: {len(templates)} templates, {len(CORPUS_DIFFERENCES)} differences, "
        + ", ".join(f"{count} {kind}" for kind, count in sorted(triage.items())),
    ]
    for origin, difference in CORPUS_DIFFERENCES.items():
        lines.append(
            f"  {difference.triage:<21} {origin}: old only "
            f"{sorted(difference.old_only)}, new only {sorted(difference.new_only)}"
        )
    return "\n".join(lines)


def test_summary() -> None:
    """Print the scoreboard and the differences; run with `-s` to read them."""
    text = scoreboard()
    print(text)  # noqa: T201 - this is the point of it

    assert "not yet" in text
