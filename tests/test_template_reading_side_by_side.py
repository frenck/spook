"""The old entity reader and the new one, side by side.

The new reader (`template_reading.py`) is held to the construct matrix: on
every row it gives the right answer, or the row is in `NOT_YET` with the
later piece of work that owns it. A row in there that starts to pass fails,
so the list cannot rot.

Over the real-world corpus both readers run on every template, and every
difference is pinned in `CORPUS_DIFFERENCES`, triaged against Home
Assistant's source: a false positive the new reader fixes, or a miss it
fixes. There is no third kind in that table on purpose. A regression does
not go in; it gets fixed.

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
    """A matrix row the new reader does not get right yet, and who will."""

    owner: str
    why: str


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
    "a_namespace_attribute_set_by_a_macro": NotYet(
        "None planned",
        "The reader does not follow where a macro is called, so what its body sets on a namespace is one of two: that, or what the namespace held before.",
    ),
    "repeat_items_looked_up": NotYet(
        "The plan's decision list, `variables:` and `repeat.for_each` literals",
        "`repeat.item` is filled in by the run, from the configuration around the template.",
    ),
    "the_smallest_of_a_list": NotYet(
        _FOLDING,
        "Only by working out `min`. The new reader finds both lamps: either may be the smallest as far as it goes.",
    ),
    "the_smallest_of_values_one_by_one": NotYet(_FOLDING, "Only by working out `min`."),
    "a_slice_into_expand": NotYet(
        _FOLDING,
        "Only by working out the slice. The new reader finds every item of the list sliced.",
    ),
    "a_templated_variable_with_spaces_around_it": NotYet(
        "None planned",
        "What a variable's template writes is taken as written; Home Assistant strips the whole output, but not an item of a list it writes. Telling those apart is not worth a mechanism for a shape nobody writes. The reader errs to the miss.",
    ),
    "an_or_chain_too_long_for_core": NotYet(
        "None planned; a compile check, plan 5.6 at the earliest",
        "Jinja parses it, Python cannot compile what Jinja makes of it. The reader parses, it does not compile.",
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

    if construct.name in NOT_YET:
        assert answer != right, f"{construct.name} is right now: out of NOT_YET"
    else:
        assert answer == right


def test_not_yet_names_rows_that_exist() -> None:
    """A row renamed or removed from the matrix leaves no stale entry."""
    assert set(NOT_YET) <= {construct.name for construct in CONSTRUCTS}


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
                kinds = [kinds[0] if "." in finding.value else kinds[1]]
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
        else:
            new[verdict_of(new_answer(construct), right).value] += 1

    columns = [*(verdict.value for verdict in Verdict if verdict is not Verdict.UNSURE)]
    columns.append("not yet")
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
