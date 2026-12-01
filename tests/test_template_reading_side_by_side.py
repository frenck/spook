"""The old readers and the new one, side by side.

Entities, and what is looked up as one that is no entity ID; attributes
and states; devices, areas, floors and labels;
trigger IDs and users; and what nothing of Spook's reads yet: the lookups
with every kind they may take, config entries and integrations.

The old readers are gone. What they answered is kept as data: on the
matrix as the `today` of each row, on the corpus in
`template_reading_old_answers.py`. The new one is held to both.

The new reader (`template_reading.py`) is held to the construct matrix: for
each of them, on every row it gives the right answer, or the row is in
one of two tables of that reader. A row in either that starts to pass
fails, so neither can rot.

`NOT_YET` holds the rows a later, planned piece of work owns. Each names
that piece of work, and what the reader answers until then: a change to
that answer fails too, so a known wrong answer cannot turn into another.

`LEFT_ON_PURPOSE` holds the rows nobody plans to get right: getting them
right costs a mechanism of its own that the shape does not earn. Each says
how the reader is wrong there, a false positive or a miss, and why.

`CORPUS_DIFFERENCES` pins every template of the real-world corpus where
the new reader disagrees with what the old one answered, for each view that
had an old reader, triaged against Home Assistant's source: a false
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
from functools import partial
from typing import TYPE_CHECKING

import pytest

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
    new_attribute_pairs,
    new_config_entry_ids,
    new_device_ids,
    new_entity_ids,
    new_integrations,
    new_lookups,
    new_not_entity_ids,
    new_registry_lookups,
    new_state_pairs,
    new_trigger_ids,
    new_user_ids,
    templates_of_construct,
)
from tests.template_reading_old_answers import OLD_ANSWERS, RECORDED

if TYPE_CHECKING:
    from collections.abc import Callable

    from tests.template_reading_helpers import Template


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations() -> None:
    """Start no Home Assistant: nothing here needs one."""


@dataclass(frozen=True, slots=True)
class NotYet:
    """A matrix row the new reader does not get right yet, who will, and its answer."""

    owner: str
    why: str
    today: tuple[str | tuple[str, str], ...] = ()


_FOLDING = "Plan 5.5, constant-folded values"

# The rows the new entity reader does not get right in this slice.
_ENTITIES_NOT_YET: dict[str, NotYet] = {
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

# The rows the new reader does not get right in this slice, per reader. The
# pairs follow their entity the way the entities are followed, so where the
# entity is not found yet, its pair is not either, for the same reason.
NOT_YET: dict[Reader, dict[str, NotYet]] = {
    Reader.ENTITIES: _ENTITIES_NOT_YET,
    Reader.NOT_ENTITY_IDS: {},
    Reader.ATTRIBUTES: {},
    Reader.STATES: {
        "a_templated_variable_with_a_suffix": NotYet(
            _FOLDING,
            "Only by joining what the template writes to the text around it, as for the entity. Both readers find nothing here.",
        ),
        "repeat_items_looked_up": _ENTITIES_NOT_YET["repeat_items_looked_up"],
    },
    # What is handed to the registries' lookups is found on the same walk as
    # the entities, and right on every row.
    Reader.DEVICES: {},
    Reader.AREAS: {},
    Reader.FLOORS: {},
    Reader.LABELS: {},
    Reader.LOOKUPS: {},
    Reader.CONFIG_ENTRIES: {},
    Reader.INTEGRATIONS: {},
    # What the trigger ID and the ID of a user are held against is found on
    # the same walk too, and right on every row.
    Reader.TRIGGER_IDS: {},
    Reader.USER_IDS: {},
}


@dataclass(frozen=True, slots=True)
class LeftOnPurpose:
    """A matrix row the new reader gets wrong on purpose, how, and why."""

    verdict: Verdict
    why: str


_NOBODY_WRITES = "Nobody writes this; getting it right costs a mechanism of its own."

# The rows the new entity reader gets wrong, and nobody plans to fix.
_ENTITIES_LEFT_ON_PURPOSE: dict[str, LeftOnPurpose] = {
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

# The rows the new reader gets wrong, and nobody plans to fix, per reader.
# Where the entity is wrong on purpose, its pair is, for the same reason.
LEFT_ON_PURPOSE: dict[Reader, dict[str, LeftOnPurpose]] = {
    Reader.ENTITIES: _ENTITIES_LEFT_ON_PURPOSE,
    Reader.NOT_ENTITY_IDS: {},
    Reader.ATTRIBUTES: {},
    Reader.STATES: {
        name: _ENTITIES_LEFT_ON_PURPOSE[name]
        for name in (
            "a_templated_variable_with_spaces_around_it",
            "an_or_chain_too_long_for_core",
        )
    },
    Reader.DEVICES: {},
    Reader.AREAS: {},
    Reader.FLOORS: {},
    Reader.LABELS: {},
    Reader.LOOKUPS: {},
    Reader.CONFIG_ENTRIES: {},
    Reader.INTEGRATIONS: {},
    Reader.TRIGGER_IDS: {},
    Reader.USER_IDS: {},
}

# The views the new reader is held to, and how each is asked about one
# template.
_NEW: dict[Reader, Callable[[Template], Found]] = {
    Reader.ENTITIES: new_entity_ids,
    Reader.NOT_ENTITY_IDS: new_not_entity_ids,
    Reader.ATTRIBUTES: new_attribute_pairs,
    Reader.STATES: new_state_pairs,
    Reader.DEVICES: new_device_ids,
    Reader.AREAS: partial(new_registry_lookups, kind="areas"),
    Reader.FLOORS: partial(new_registry_lookups, kind="floors"),
    Reader.LABELS: partial(new_registry_lookups, kind="labels"),
    Reader.LOOKUPS: new_lookups,
    Reader.CONFIG_ENTRIES: new_config_entry_ids,
    Reader.INTEGRATIONS: new_integrations,
    Reader.TRIGGER_IDS: new_trigger_ids,
    Reader.USER_IDS: new_user_ids,
}
READERS = tuple(_NEW)
# Nothing of Spook's read the others before the new reader, so there is
# nothing to compare them with over the corpus.
CORPUS_READERS = tuple(OLD_ANSWERS)


def new_answer(construct: Construct, reader: Reader = Reader.ENTITIES) -> Found:
    """Return what the new reader finds in one matrix row, for one reader."""
    found: set[str | tuple[str, str]] = set()
    for template in templates_of_construct(construct):
        found |= _NEW[reader](template)
    return frozenset(found)


def _right(construct: Construct, reader: Reader = Reader.ENTITIES) -> Found:
    """Return the right answer of a row, which every row now has."""
    right = construct.reading(reader).right
    assert right is not None, f"{construct.name} has no right answer"
    return right


@pytest.mark.parametrize(
    ("reader", "construct"),
    [
        pytest.param(reader, construct, id=f"{reader}-{construct.name}")
        for reader in READERS
        for construct in CONSTRUCTS
    ],
)
def test_the_new_reader_is_right(reader: Reader, construct: Construct) -> None:
    """The new reader gives the right answer, or the row is not yet."""
    answer = new_answer(construct, reader)
    right = _right(construct, reader)

    if (not_yet := NOT_YET[reader].get(construct.name)) is not None:
        assert answer != right, f"{construct.name} is right now: out of NOT_YET"
        assert answer == frozenset(not_yet.today), (
            f"{construct.name} answers otherwise than NOT_YET says"
        )
    elif (left := LEFT_ON_PURPOSE[reader].get(construct.name)) is not None:
        assert verdict_of(answer, right) is left.verdict, (
            f"{construct.name} is no longer the {left.verdict} LEFT_ON_PURPOSE says"
        )
    else:
        assert answer == right


@pytest.mark.parametrize("reader", READERS)
def test_the_tables_name_rows_that_exist(reader: Reader) -> None:
    """A row renamed or removed from the matrix leaves no stale entry."""
    names = {construct.name for construct in CONSTRUCTS}
    not_yet, left = NOT_YET[reader], LEFT_ON_PURPOSE[reader]

    assert set(not_yet) <= names
    assert set(left) <= names
    assert not set(not_yet) & set(left)


class Triage(StrEnum):
    """What a difference between the old reader and the new one is."""

    FIXED_FALSE_POSITIVE = "fixed false positive"
    FIXED_MISS = "fixed miss"


@dataclass(frozen=True, slots=True)
class Difference:
    """One template of the corpus where the readers disagree."""

    old_only: Found
    new_only: Found
    triage: Triage
    why: str


def _difference(
    triage: Triage,
    why: str,
    *,
    old: tuple[str | tuple[str, str], ...] = (),
    new: tuple[str | tuple[str, str], ...] = (),
) -> Difference:
    """Return a difference, written the short way."""
    return Difference(frozenset(old), frozenset(new), triage, why)


_SUBSCRIPT = "A key of an action's response, subscripted: not a lookup (plan 5.3, subscripts on anything but `states`). The entity is the action's target, which the old reader and the new one both leave to the target reader."
_WRITTEN_OUT = "Written out by a template whose output is no reference here (plan 5.3, bare output constants)."
_GIVEN = "A name the configuration gives a plain value, looked up by the template (plan 5.3, names the configuration gives)."

# Every template of the corpus where the two entity readers disagree, by
# where it is. Triaged by hand against Home Assistant's source.
_ENTITY_DIFFERENCES: dict[str, Difference] = {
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
    "automation/shadowed-template-names #0": _difference(
        Triage.FIXED_FALSE_POSITIVE,
        _WRITTEN_OUT + " A mapping key in a variable nothing looks up.",
        old=("light.kitchen",),
    ),
    "automation/states-dot-repeat-loop #0": _difference(
        Triage.FIXED_MISS,
        "`states.repeat.state` looks up the entity `repeat.state`: `repeat` is a valid domain name (`AllStates.__getattr__`, `DomainStates.__getattr__`). It is a mistake in the template, and it is what Home Assistant looks up. Reported (plan 5.4, ruling 1).",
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
        + " A member of a `variables:` mapping by a key worked out when it renders, written out under `entity_id`: any of its scenes. Home Assistant targets it all the same (plan 5.4, ruling 4).",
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

_FLOOR_ID_OF_AN_AREA = "Handed to `floor_id`, which takes a floor name or alias, then what `area_id` takes (`FloorExtension.floor_id`). Read for the floor repairs, which leave it out when any floor or area has it, by ID too: an area's ID finds nothing in `floor_id`, but it is no unknown floor (ruling by Frenck, 2026-11-29)."

_SET_TO_THE_STATE = "A name `set` to `states(...)`, then compared with a literal: what is compared is the state (`AllStates.__call__`, helpers/template/states.py). The old reader only reads the lookup and the comparison written together."

# Every template of the corpus where the readers disagree, per reader, by
# where it is. Triaged by hand against Home Assistant's source.
CORPUS_DIFFERENCES: dict[Reader, dict[str, Difference]] = {
    Reader.ENTITIES: _ENTITY_DIFFERENCES,
    # Over the corpus, the readers agree on what is no entity ID.
    Reader.NOT_ENTITY_IDS: {},
    Reader.ATTRIBUTES: {
        "script/namespace-loop-over-variable-list-with-secret #0": _difference(
            Triage.FIXED_MISS,
            _GIVEN
            + " A loop over a `variables:` list: `state_attr` reads `friendly_name` of each item.",
            new=(
                ("sensor.back_door_battery", "friendly_name"),
                ("sensor.front_door_battery", "friendly_name"),
                ("sensor.garage_motion_battery", "friendly_name"),
            ),
        ),
    },
    Reader.STATES: {
        "automation/trigger-variables-entity-in-template-trigger #0": _difference(
            Triage.FIXED_MISS,
            _GIVEN + " `is_state` holds it to `on`.",
            new=(("binary_sensor.back_door", "on"),),
        ),
        "script/template-condition-yaml-pasted #0": _difference(
            Triage.FIXED_MISS,
            _SET_TO_THE_STATE,
            new=(("input_datetime.last_manual_light_off", "unknown"),),
        ),
        "script/template-condition-yaml-pasted #1": _difference(
            Triage.FIXED_MISS,
            _SET_TO_THE_STATE,
            new=(("input_datetime.last_manual_light_off", "unknown"),),
        ),
    },
    # The corpus holds few of these lookups, trigger IDs and users, and the
    # readers agree on all but `floor_id`, which only the new one reads.
    Reader.DEVICES: {},
    Reader.AREAS: {},
    Reader.FLOORS: {
        "automation/floor-areas-match-pattern-is-state #0": _difference(
            Triage.FIXED_MISS,
            _FLOOR_ID_OF_AN_AREA,
            new=("upstairs_landing",),
        ),
        "automation/floor-areas-match-pattern-is-state #1": _difference(
            Triage.FIXED_MISS,
            _GIVEN + " " + _FLOOR_ID_OF_AN_AREA,
            new=("upstairs_landing",),
        ),
    },
    Reader.LABELS: {},
    Reader.TRIGGER_IDS: {},
    Reader.USER_IDS: {},
}


def corpus_differences(reader: Reader) -> dict[str, tuple[Found, Found]]:
    """Return where the new reader disagrees with what the old one answered.

    Over the templates of the corpus the old one was asked about.
    """
    old_answers = OLD_ANSWERS[reader]
    found = {}
    for template in corpus_templates():
        if template.origin not in RECORDED:
            continue

        old = old_answers.get(template.origin, frozenset())
        new = _NEW[reader](template)
        if old != new:
            found[template.origin] = (old - new, new - old)
    return found


@pytest.mark.parametrize("reader", CORPUS_READERS)
def test_every_corpus_difference_is_triaged(reader: Reader) -> None:
    """The readers disagree on the corpus exactly where the table says."""
    pinned = {
        origin: (difference.old_only, difference.new_only)
        for origin, difference in CORPUS_DIFFERENCES[reader].items()
    }

    assert corpus_differences(reader) == pinned


def test_the_old_answers_are_of_templates_that_exist() -> None:
    """A corpus case renamed or removed leaves no stale old answer.

    And the record holds together: an old answer for a template it says
    was read.
    """
    origins = {template.origin for template in corpus_templates()}

    assert origins >= RECORDED
    for reader, answers in OLD_ANSWERS.items():
        assert set(answers) <= RECORDED, reader


def scoreboard() -> str:
    """Return the old and the new readers over the matrix, and the corpus."""
    lines: list[str] = []
    for reader in READERS:
        lines += _scoreboard_of(reader)
    return "\n".join(lines)


def _scoreboard_of(reader: Reader) -> list[str]:
    """Return the lines of the scoreboard of one reader."""
    old: Counter[str] = Counter()
    new: Counter[str] = Counter()
    not_yet, left_on_purpose = NOT_YET[reader], LEFT_ON_PURPOSE[reader]
    for construct in CONSTRUCTS:
        right = _right(construct, reader)
        today = construct.reading(reader).today
        old[verdict_of(today, right).value] += 1
        if construct.name in not_yet:
            new["not yet"] += 1
        elif construct.name in left_on_purpose:
            new["left on purpose"] += 1
        else:
            new[verdict_of(new_answer(construct, reader), right).value] += 1

    columns = [*(verdict.value for verdict in Verdict if verdict is not Verdict.UNSURE)]
    columns += ["not yet", "left on purpose"]
    lines = [
        f"{reader.value.replace('_', ' ').capitalize()} over {len(CONSTRUCTS)} matrix rows",
        f"{'':8}" + "".join(f"{column:>16}" for column in columns),
        f"{'old':8}" + "".join(f"{old[column]:>16}" for column in columns),
        f"{'new':8}" + "".join(f"{new[column]:>16}" for column in columns),
        "",
        "Not yet",
    ]
    lines.extend(
        f"  {name}: {each.owner}. {each.why}" for name, each in not_yet.items()
    )
    lines += ["", "Left on purpose"]
    lines.extend(
        f"  {name}: {left.verdict}. {left.why}"
        for name, left in left_on_purpose.items()
    )

    if reader not in CORPUS_READERS:
        return [*lines, "", "Corpus: no reader of Spook's to compare with", ""]

    templates = corpus_templates()
    differences = CORPUS_DIFFERENCES[reader]
    triage = Counter(difference.triage for difference in differences.values())
    lines += [
        "",
        f"Corpus: {len(templates)} templates, {len(differences)} differences, "
        + ", ".join(f"{count} {kind}" for kind, count in sorted(triage.items())),
    ]
    for origin, difference in differences.items():
        lines.append(
            f"  {difference.triage:<21} {origin}: old only "
            f"{sorted(difference.old_only)}, new only {sorted(difference.new_only)}"
        )
    return [*lines, ""]


def test_summary() -> None:
    """Print the scoreboard and the differences; run with `-s` to read them."""
    text = scoreboard()
    print(text)  # noqa: T201 - this is the point of it

    assert "not yet" in text
