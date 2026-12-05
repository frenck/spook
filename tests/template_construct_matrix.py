"""The construct matrix: each way a template names something, and what is read.

One row per construct: a template, or a configuration holding templates, and
per reader what the old readers of Spook read from it (`today`) and what a
correct reader would read. The old readers went by patterns over the
source; they were removed once the template reader took over (plan 5.4),
and `today` keeps what they answered, as a record. The table is data, so
the template reader runs over the very same rows and is held to the same
`right` answers, in `test_template_reading_side_by_side.py`.

What is right comes from Home Assistant, not from Spook: what the template
looks up when it renders. The source behind a ruling is named in the note.
Three rulings come from the plan (wave 5 of the detection audit), not from
core, and hold for every row:

- A literal is a reference where the template means an entity: looked up,
  handed to something that looks it up (a list into `expand`, `select` or
  `map`, a `set`, a `default`, a ternary, a macro argument), or compared with
  something that holds one. A comparison finds nothing at render time, but a
  typo in it makes the template quietly never match.
- Not a reference: a constant only written out, text outside expressions, a
  string inside a string, `include`, `extends`, a subscript on anything
  but `states`, the argument of a string method, a piece of a
  concatenation.
- The text of a `raw` block that is a template of its own is a template
  rendered further on: what it looks up is a real, indirect reference.
- The output of a template is only a reference where Home Assistant takes
  it as one: under `entity_id`, not in a message. The `key` of a row says
  where it sits; without one, its output is text.

A literal the template folds into a reference at render time (`'sensor.' ~
'pump'`, a filter on constants) is what Home Assistant looks up, so that is
what is right, however unlikely a reader is to ever follow it.

Nothing is right for a template core cannot compile, or for a branch it can
never reach: neither looks anything up.

`right` is None where a row cannot be decided from Home Assistant alone. The
note asks the question. Frenck ruled on every such row on 2026-11-29; the
note of each says so.

A reader plugs in the way the template reader does in that test: a
function from a row to the answer of one `Reader`, held to
`reading(reader).right` where that is not None.

A reader a row does not name finds nothing, and rightly so. Each answer is a
set of text: entity IDs, `(entity ID, attribute)` pairs, `(entity ID, state)`
pairs, or the literals handed to a lookup, as written. A state compared as
one of a list, or as what it must not be, is written the way the corpus
writes it: `on (one of "off", "on")`, `none (not one of "none")`.

The entity IDs are our own, never copied from somebody's house.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class Reader(StrEnum):
    """What a reader reads from a template, named after its field on a row."""

    ENTITIES = "entities"
    NOT_ENTITY_IDS = "not_entity_ids"
    ATTRIBUTES = "attributes"
    STATES = "states"
    TRIGGER_IDS = "trigger_ids"
    USER_IDS = "user_ids"
    DEVICES = "devices"
    AREAS = "areas"
    FLOORS = "floors"
    LABELS = "labels"
    # No old reader of Spook's read these two. The rows say what a template
    # names there all the same.
    CONFIG_ENTRIES = "config_entries"
    INTEGRATIONS = "integrations"
    # What a lookup that takes more than one kind is handed, as written,
    # with every kind it may be in the order Home Assistant tries them:
    # `("kitchen", "entity ID, device ID, area ID")` for `labels('kitchen')`.
    # It is wrong only when none of those kinds has it (ruling by Frenck,
    # 2026-11-29). `device_attr` takes an entity ID or the name of a device
    # when the value has a dot, a device ID when it has none, so a row names
    # what it may be. No old reader read these either; the single kind
    # readers above read what they read in `today`. The new template reader
    # reads all of them, held to the matrix side by side.
    LOOKUPS = "lookups"
    # What the entity repairs report in a house with nothing in it, past the
    # filters after the template readers. The only one that needs `hass`.
    REPORTED = "reported"


class Family(StrEnum):
    """The kind of construct a row is about."""

    # Where a literal is a reference.
    LOOKUP_ARGUMENT = "lookup argument"
    FILTER_POSITION = "filter position"
    TEST_POSITION = "test position"
    KEYWORD_ARGUMENT = "keyword argument"
    FLOWING_LIST = "list flowing into a lookup"
    SET_VALUE = "set value"
    DEFAULT = "default"
    TERNARY = "ternary"
    MACRO_ARGUMENT = "macro argument"
    COMPARISON = "comparison"
    STATES_OBJECT = "the states object"
    OUTPUT = "template output"

    # Where a literal looks like one and is not.
    BARE_OUTPUT_CONSTANT = "bare output constant"
    TEXT_OUTSIDE_EXPRESSIONS = "text outside expressions"
    STRING_IN_A_STRING = "string inside a string"
    RAW_INCLUDE_EXTENDS = "raw, include, extends, import"
    SUBSCRIPT = "subscript on anything but states"
    STRING_METHOD = "string method or text filter argument"
    CONCATENATION = "concatenation"
    DOTTED_LOOKALIKE = "dotted lookalike"

    # How far a name or a value is followed.
    RESOLUTION = "resolution"
    DEAD_BRANCH = "dead branch"
    SHADOWING = "a name of the template's or the configuration's own"
    CASE = "case"

    # The other readers.
    ATTRIBUTE_PAIR = "attribute pair"
    STATE_PAIR = "state pair"
    NOT_AN_ENTITY_ID = "no entity ID at all"
    DEVICE = "device"
    REGISTRY_LOOKUP = "area, floor and label lookup"
    CONFIG_ENTRY = "config entry and integration"
    TRIGGER_ID = "trigger ID"
    USER_ID = "user ID"

    # What the repairs add on top of the readers.
    REPORTED = "what the entity repairs report"

    ROBUSTNESS = "robustness"


class Verdict(StrEnum):
    """How the old readers' answer, `today`, compares to the right one."""

    RIGHT = "right"
    FALSE_POSITIVE = "false positive"
    MISS = "miss"
    OTHER_WRONG = "other wrong"
    UNSURE = "unsure"


type Found = frozenset[str | tuple[str, str]]


@dataclass(frozen=True, slots=True)
class Reading:
    """What one reader answers for one construct, and what it should answer.

    `today` is a type of exception where the reader raises one.
    """

    today: Found | type[BaseException]
    right: Found | None
    verdict: Verdict
    note: str = ""


def _found(values: Any) -> Found:
    """Return the answer a row writes as a list, as the readers hand it out."""
    return frozenset(values)


def right(*values: str | tuple[str, str], note: str = "") -> Reading:
    """Return a reading the old readers got right."""
    return Reading(_found(values), _found(values), Verdict.RIGHT, note)


def false_positive(*, today: Any, right: Any, note: str) -> Reading:  # pylint: disable=redefined-outer-name
    """Return a reading that finds something that is no reference."""
    return Reading(_found(today), _found(right), Verdict.FALSE_POSITIVE, note)


def miss(*, today: Any, right: Any, note: str) -> Reading:  # pylint: disable=redefined-outer-name
    """Return a reading that does not find a real reference."""
    return Reading(_found(today), _found(right), Verdict.MISS, note)


def other_wrong(*, today: Any, right: Any, note: str) -> Reading:  # pylint: disable=redefined-outer-name
    """Return a reading that is wrong both ways, or raises."""
    answer = today if isinstance(today, type) else _found(today)
    return Reading(answer, _found(right), Verdict.OTHER_WRONG, note)


def unsure(*, today: Any, note: str) -> Reading:
    """Return a reading where what is right is a question."""
    return Reading(_found(today), None, Verdict.UNSURE, note)


# One field per reader is what keeps a row readable: `entities=right(...)`.
@dataclass(frozen=True, slots=True)
class Construct:  # pylint: disable=too-many-instance-attributes
    """One construct, and what each reader answers for it."""

    name: str
    family: Family
    # A template, or a configuration holding templates.
    template: str | dict[str, Any]
    # Names the configuration around the template gives a meaning, as Spook
    # finds them. Taken from the configuration itself when there is one.
    shadowed: frozenset[str] = frozenset()
    # The key the template sits under, where its output means something.
    key: str | None = None

    entities: Reading | None = None
    not_entity_ids: Reading | None = None
    attributes: Reading | None = None
    states: Reading | None = None
    trigger_ids: Reading | None = None
    user_ids: Reading | None = None
    devices: Reading | None = None
    areas: Reading | None = None
    floors: Reading | None = None
    labels: Reading | None = None
    config_entries: Reading | None = None
    integrations: Reading | None = None
    lookups: Reading | None = None
    reported: Reading | None = None

    def reading(self, reader: Reader) -> Reading:
        """Return what this reader answers, nothing unless the row says so."""
        found: Reading | None = getattr(self, reader.value)
        return found or right()

    def readings(self) -> dict[Reader, Reading]:
        """Return the readings this row names."""
        return {
            reader: reading
            for reader in Reader
            if (reading := getattr(self, reader.value)) is not None
        }


def verdict_of(
    today: Found | type[BaseException], right_answer: Found | None
) -> Verdict:
    """Return the verdict that today's answer and the right one add up to."""
    if right_answer is None:
        return Verdict.UNSURE
    if isinstance(today, type):
        return Verdict.OTHER_WRONG
    if today == right_answer:
        return Verdict.RIGHT
    if today > right_answer:
        return Verdict.FALSE_POSITIVE
    if today < right_answer:
        return Verdict.MISS
    return Verdict.OTHER_WRONG


def summary() -> str:
    """Return the old readers' counts per family, reader and verdict, and their wrong rows."""
    by_family: Counter[tuple[Family, Verdict]] = Counter()
    by_reader: Counter[tuple[Reader, Verdict]] = Counter()
    wrong: list[str] = []
    for construct in CONSTRUCTS:
        for reader, reading in construct.readings().items():
            by_family[construct.family, reading.verdict] += 1
            by_reader[reader, reading.verdict] += 1
            if reading.verdict is not Verdict.RIGHT:
                wrong.append(
                    f"{reading.verdict:<15} {construct.name} [{reader}]\n"
                    f"{'':16}today {_written(reading.today)}, "
                    f"right {_written(reading.right)}\n"
                    f"{'':16}{reading.note}"
                )

    lines = [f"{len(CONSTRUCTS)} constructs", ""]
    for title, counts, keys in (
        ("Per family", by_family, list(Family)),
        ("Per reader", by_reader, list(Reader)),
    ):
        lines.append(f"{title:<55}" + "".join(f"{v:>16}" for v in Verdict))
        lines.extend(
            f"  {key:<53}"
            + "".join(f"{counts[key, verdict]:>16}" for verdict in Verdict)
            for key in keys
            if any(counts[key, verdict] for verdict in Verdict)
        )
        lines.append("")
    lines.append("Not right by the old readers")
    lines.extend(sorted(wrong))
    return "\n".join(lines)


# How many of a long answer the summary writes out.
_WRITTEN_OUT = 6


def _written(answer: Found | type[BaseException] | None) -> str:
    """Return an answer the way the summary writes it."""
    if answer is None:
        return "undecided"
    if isinstance(answer, type):
        return f"raises {answer.__name__}"
    written = sorted(map(str, answer))
    if len(written) > _WRITTEN_OUT:
        more = len(written) - _WRITTEN_OUT
        written = [*written[:_WRITTEN_OUT], f"and {more} more"]
    return "{" + ", ".join(written) + "}"


def _lookups(count: int) -> str:
    """Return a template that looks up this many entities, one by one."""
    return "".join(f"{{{{ states('sensor.room_{index}') }}}}" for index in range(count))


def _or_chain(count: int) -> str:
    """Return one expression that checks this many entities, joined by `or`."""
    checks = " or ".join(
        f"is_state('light.room_{index}', 'on')" for index in range(count)
    )
    return f"{{{{ {checks} }}}}"


def _parentheses(depth: int) -> str:
    """Return a lookup of one literal in this many parentheses."""
    return "{{ " + "(" * depth + "'light.kitchen'" + ")" * depth + " | states }}"


def _nested_lists(depth: int) -> str:
    """Return `expand` of one literal in this many lists."""
    return "{{ expand(" + "[" * depth + "'light.kitchen'" + "]" * depth + ") }}"


def _rooms(prefix: str, count: int) -> list[str]:
    """Return the entity IDs `_lookups` and `_or_chain` name."""
    return [f"{prefix}.room_{index}" for index in range(count)]


# The note of every `lookups` reading: what they hold is decided, no reader
# of Spook's reads it yet.
_NO_READER_BY_KIND = "No reader of Spook's takes a lookup with every kind it may be yet; the new template reader does, held to this column side by side (ruling by Frenck, 2026-11-29)."
_AREA_MEMBERS = (
    _NO_READER_BY_KIND
    + " An area ID, name or alias, never an entity or device ID: `AreaExtension.area_entities` and `area_devices` take the value itself as the area ID whenever `area_name` finds an area for it, so an entity in an area lists nothing (rendered in a test, 2026-11-29)."
)
_FLOOR_MEMBERS = (
    _NO_READER_BY_KIND
    + " A floor ID, name or alias, never what `area_id` takes: `FloorExtension._floor_id_or_name` takes the value itself as the floor ID whenever `floor_name` finds a floor for it, so an entity or an area on a floor lists nothing (rendered in a test, 2026-11-29)."
)
_DEVICE_BY_THE_DOT = (
    _NO_READER_BY_KIND
    + " With a dot, `DeviceExtension.device_attr` asks `device_id`, which takes an entity ID and then a device name: a device named `Kitchen.Lamp` is found by its name (rendered in a test, 2026-11-29)."
)

# The rulings by Frenck of 2026-11-29 on the rows the matrix left unsure.
_RULED = "Ruling by Frenck, 2026-11-29"


# Lookup arguments: a literal handed to a function that looks an entity up.
LOOKUP_ARGUMENT_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_called_with_a_literal",
        Family.LOOKUP_ARGUMENT,
        "{{ states('sensor.outdoor_temperature') }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_called_with_double_quotes",
        Family.LOOKUP_ARGUMENT,
        '{{ states("sensor.outdoor_temperature") }}',
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_called_rounded_with_its_unit",
        Family.LOOKUP_ARGUMENT,
        "{{ states('sensor.outdoor_temperature', rounded=True, with_unit=True) }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_called_with_an_argument_it_does_not_take",
        Family.LOOKUP_ARGUMENT,
        "{{ states('sensor.outdoor_temperature', round=True) }}",
        entities=false_positive(
            today=["sensor.outdoor_temperature"],
            right=[],
            note="Python stops the call before it looks anything up: `AllStates.__call__` takes `rounded` and `with_unit` (helpers/template/states.py).",
        ),
    ),
    Construct(
        "states_called_with_grouping_parentheses",
        Family.LOOKUP_ARGUMENT,
        "{{ states(('sensor.outdoor_temperature')) }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "is_state_called_with_literals",
        Family.LOOKUP_ARGUMENT,
        "{{ is_state('light.kitchen', 'on') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "state_attr_called_with_literals",
        Family.LOOKUP_ARGUMENT,
        "{{ state_attr('light.kitchen', 'brightness') }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "is_state_attr_called_with_literals",
        Family.LOOKUP_ARGUMENT,
        "{{ is_state_attr('light.kitchen', 'brightness', 255) }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "has_value_called",
        Family.LOOKUP_ARGUMENT,
        "{{ has_value('sensor.outdoor_temperature') }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "state_translated_called",
        Family.LOOKUP_ARGUMENT,
        "{{ state_translated('binary_sensor.front_door') }}",
        entities=right("binary_sensor.front_door"),
    ),
    Construct(
        "state_attr_translated_called",
        Family.LOOKUP_ARGUMENT,
        "{{ state_attr_translated('climate.living_room', 'hvac_action') }}",
        entities=right("climate.living_room"),
        attributes=miss(
            today=[],
            right=[("climate.living_room", "hvac_action")],
            note="Reads the attribute like `state_attr` does, then translates it (`StateAttrTranslated`, helpers/template/states.py); the attribute reader only knows `state_attr` and `is_state_attr`.",
        ),
    ),
    Construct(
        "expand_called_with_literals",
        Family.LOOKUP_ARGUMENT,
        "{{ expand('light.kitchen', 'light.hallway') | list }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "closest_called_with_one_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ closest('group.family') }}",
        entities=right("group.family"),
    ),
    Construct(
        "closest_called_from_a_zone",
        Family.LOOKUP_ARGUMENT,
        "{{ closest('zone.school', 'person.alice') }}",
        entities=right("person.alice", "zone.school"),
    ),
    Construct(
        "closest_called_with_coordinates",
        Family.LOOKUP_ARGUMENT,
        "{{ closest(52.37, 4.89, 'person.alice') }}",
        entities=right("person.alice"),
    ),
    Construct(
        "distance_called_with_two_entities",
        Family.LOOKUP_ARGUMENT,
        "{{ distance('person.alice', 'zone.school') }}",
        entities=right("person.alice", "zone.school"),
    ),
    Construct(
        "distance_called_with_coordinates_and_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ distance(52.37, 4.89, 'person.alice') }}",
        entities=right("person.alice"),
    ),
    Construct(
        "device_id_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ device_id('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_name_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ device_name('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "device ID, entity ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_attr_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ device_attr('light.kitchen', 'manufacturer') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device name")],
            note=_DEVICE_BY_THE_DOT,
        ),
    ),
    Construct(
        "is_device_attr_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ is_device_attr('light.kitchen', 'manufacturer', 'Acme') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device name")],
            note=_DEVICE_BY_THE_DOT,
        ),
    ),
    Construct(
        "config_entry_id_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ config_entry_id('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "area_id_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ area_id('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "area name, area alias, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "area_name_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ area_name('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "area ID, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "floor_id_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ floor_id('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[
                (
                    "light.kitchen",
                    "floor name, floor alias, area name, area alias, entity ID, device ID",
                )
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "floor_name_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ floor_name('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[
                (
                    "light.kitchen",
                    "floor ID, area name, area alias, entity ID, device ID",
                )
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "labels_of_an_entity",
        Family.LOOKUP_ARGUMENT,
        "{{ labels('light.kitchen') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device ID, area ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "entity_name_called",
        Family.LOOKUP_ARGUMENT,
        "{{ entity_name('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "is_hidden_entity_called",
        Family.LOOKUP_ARGUMENT,
        "{{ is_hidden_entity('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_method_called_states",
        Family.LOOKUP_ARGUMENT,
        "{{ helper.states('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note=f"A method of somebody's own object, handed a literal: not Home Assistant's lookup, and not a reference ({_RULED}).",
        ),
    ),
)


# Filter position: the value in front of a filter is what it looks up.
FILTER_POSITION_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'sensor.outdoor_temperature' | states }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "state_attr_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | state_attr('brightness') }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "has_value_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'sensor.outdoor_temperature' | has_value }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "expand_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'group.downstairs' | expand | list }}",
        entities=right("group.downstairs"),
    ),
    Construct(
        "closest_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'group.family' | closest('zone.school') }}",
        entities=right("group.family", "zone.school"),
    ),
    Construct(
        "state_translated_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'binary_sensor.front_door' | state_translated }}",
        entities=right("binary_sensor.front_door"),
    ),
    Construct(
        "state_attr_translated_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'climate.living_room' | state_attr_translated('hvac_action') }}",
        entities=right("climate.living_room"),
        attributes=miss(
            today=[],
            right=[("climate.living_room", "hvac_action")],
            note="See `state_attr_translated_called`: the attribute reader does not know it.",
        ),
    ),
    Construct(
        "entity_name_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | entity_name }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "device_id_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | device_id }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "area_name_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | area_name }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "area ID, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "config_entry_id_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | config_entry_id }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "labels_as_a_filter",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | labels }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device ID, area ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "a_dotted_filter_name",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | states.light.hallway.state }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Jinja reads `states.light.hallway.state` as one filter name, which does not exist: the template fails to compile.",
        ),
    ),
    Construct(
        "a_sign_takes_the_literal_before_the_filter",
        Family.FILTER_POSITION,
        "{{ -'sensor.outdoor_temperature' | states }}",
        entities=false_positive(
            today=["sensor.outdoor_temperature"],
            right=[],
            note="The sign applies to the string first: `TypeError: bad operand type for unary -`. Nothing is looked up.",
        ),
    ),
    Construct(
        "a_filter_core_does_not_have",
        Family.FILTER_POSITION,
        "{{ 'light.kitchen' | is_state('on') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`is_state` is no filter, so core cannot compile this (TemplateAssertionError) and never looks anything up. The pattern reads the quoted literal.",
        ),
    ),
)


# Test position: the value tested is what the test looks up.
TEST_POSITION_ROWS: tuple[Construct, ...] = (
    Construct(
        "is_state_as_a_test",
        Family.TEST_POSITION,
        "{{ 'light.kitchen' is is_state('on') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "is_state_as_a_test_without_parentheses",
        Family.TEST_POSITION,
        "{{ 'light.kitchen' is is_state 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Jinja's `parse_test` takes one value after the name as its argument; the state reader only reads the parenthesised form.",
        ),
    ),
    Construct(
        "is_state_as_a_negated_test",
        Family.TEST_POSITION,
        "{{ 'light.kitchen' is not is_state('on') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", 'on (not one of "on")')),
    ),
    Construct(
        "is_state_attr_as_a_test",
        Family.TEST_POSITION,
        "{{ 'light.kitchen' is is_state_attr('brightness', 255) }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "has_value_as_a_test",
        Family.TEST_POSITION,
        "{{ 'sensor.outdoor_temperature' is has_value }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "is_hidden_entity_as_a_test",
        Family.TEST_POSITION,
        "{{ 'light.kitchen' is is_hidden_entity }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "is_device_attr_as_a_test",
        Family.TEST_POSITION,
        "{{ '0123456789abcdef0123456789abcdef' is is_device_attr('manufacturer', 'Acme') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
)


# Keyword arguments: the entity, device or area handed over by name.
KEYWORD_ARGUMENT_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_with_the_entity_by_keyword",
        Family.KEYWORD_ARGUMENT,
        "{{ states(entity_id='sensor.outdoor_temperature') }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_with_a_keyword_it_does_not_take",
        Family.KEYWORD_ARGUMENT,
        "{{ states(entity='sensor.outdoor_temperature') }}",
        entities=false_positive(
            today=["sensor.outdoor_temperature"],
            right=[],
            note="`AllStates.__call__` has no `entity` parameter; the call fails before it looks anything up.",
        ),
    ),
    Construct(
        "is_state_with_keywords",
        Family.KEYWORD_ARGUMENT,
        "{{ is_state(entity_id='light.kitchen', state='on') }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Works in core (rendered, 2026.11.3); the state reader reads positions only.",
        ),
    ),
    Construct(
        "state_attr_with_keywords",
        Family.KEYWORD_ARGUMENT,
        "{{ state_attr(entity_id='light.kitchen', name='brightness') }}",
        entities=right("light.kitchen"),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="Works in core (rendered, 2026.11.3); the attribute reader reads positions only.",
        ),
    ),
    Construct(
        "device_attr_with_keywords",
        Family.KEYWORD_ARGUMENT,
        "{{ device_attr(device_or_entity_id='0123456789abcdef0123456789abcdef', attr_name='name') }}",
        devices=miss(
            today=[],
            right=["0123456789abcdef0123456789abcdef"],
            note="Works in core (rendered, 2026.11.3). Plan 5.5: keyword arguments for device lookups.",
        ),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_name_with_a_keyword",
        Family.KEYWORD_ARGUMENT,
        "{{ device_name(lookup_value='0123456789abcdef0123456789abcdef') }}",
        devices=miss(
            today=[],
            right=["0123456789abcdef0123456789abcdef"],
            note="Works in core (rendered, 2026.11.3). Plan 5.5: keyword arguments for device lookups.",
        ),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID, entity ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_entities_with_a_keyword_core_does_not_take",
        Family.KEYWORD_ARGUMENT,
        "{{ device_entities(device_id='0123456789abcdef0123456789abcdef') }}",
        devices=right(
            note="Core's parameter is `_device_id` (`DeviceExtension.device_entities`, helpers/template/extensions/devices.py): this raises TypeError when rendered."
        ),
    ),
    Construct(
        "area_entities_with_a_keyword",
        Family.KEYWORD_ARGUMENT,
        "{{ area_entities(area_id_or_name='kitchen') }}",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "label_entities_with_a_keyword",
        Family.KEYWORD_ARGUMENT,
        "{{ label_entities(label_id_or_name='outdoor') }}",
        labels=right("outdoor"),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "floor_areas_with_a_keyword",
        Family.KEYWORD_ARGUMENT,
        "{{ floor_areas(floor_id_or_name='upstairs') }}",
        floors=right("upstairs"),
        lookups=miss(
            today=[],
            right=[
                (
                    "upstairs",
                    "floor ID, floor name, floor alias",
                )
            ],
            note=_FLOOR_MEMBERS,
        ),
    ),
)


# Lists flowing into a lookup: `expand`, `select`, `map` and loops.
FLOWING_LIST_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_list_into_expand_as_a_filter",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen', 'light.hallway'] | expand | list }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_list_into_expand_called",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen', 'light.hallway']) | list }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_tuple_into_expand",
        Family.FLOWING_LIST,
        "{{ ('light.kitchen', 'light.hallway') | expand | list }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_list_selected_by_is_state",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen', 'light.hallway'] | select('is_state', 'on') | list }}",
        entities=right("light.hallway", "light.kitchen"),
        states=miss(
            today=[],
            right=[("light.hallway", "on"), ("light.kitchen", "on")],
            note="`select('is_state', 'on')` calls the test on each item, the same as `is_state(item, 'on')`; the state reader does not follow a list into it.",
        ),
    ),
    Construct(
        "a_list_rejected_by_is_state",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen'] | reject('is_state', 'off') | list }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", 'off (not one of "off")')],
            note="`reject` turns the test around; the state reader does not follow a list into it.",
        ),
    ),
    Construct(
        "a_list_selected_by_has_value",
        Family.FLOWING_LIST,
        "{{ ['sensor.outdoor_temperature'] | select('has_value') | list }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "a_list_mapped_to_states",
        Family.FLOWING_LIST,
        "{{ ['sensor.outdoor_temperature'] | map('states') | list }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "a_list_mapped_to_an_attribute",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen'] | map('state_attr', 'brightness') | list }}",
        entities=right("light.kitchen"),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="`map('state_attr', 'brightness')` reads the attribute of each item (rendered, 2026.11.3); the attribute reader does not follow a list into it.",
        ),
    ),
    Construct(
        "a_literal_list_looped_over",
        Family.FLOWING_LIST,
        "{% for lamp in ['light.kitchen', 'light.hallway'] %}{{ states(lamp) }}{% endfor %}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_literal_list_looped_over_into_is_state",
        Family.FLOWING_LIST,
        "{% for lamp in ['light.kitchen'] %}{{ is_state(lamp, 'on') }}{% endfor %}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The loop name stands for each literal of the list; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "the_first_item_of_a_list_looked_up",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'] | first) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="`first` hands on one item, and `states` looks that one up (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "the_first_item_of_a_list_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen', 'light.hallway'] | first) | list }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="`expand` gets the first item, not the list (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "the_last_item_of_a_list_looked_up",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'] | last) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Rendered, 2026.11.3: looks up light.hallway.",
        ),
    ),
    Construct(
        "a_random_item_of_a_list_looked_up",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'] | random) }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Any one of them, each time it renders (rendered, 2026.11.3: looks up one, a different one from render to render).",
        ),
    ),
    Construct(
        "the_first_item_into_is_state",
        Family.FLOWING_LIST,
        "{{ is_state(['light.kitchen'] | first, 'on') }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="`StateExtension.is_state` (extensions/state.py) gets the first item, light.kitchen; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "the_first_character_of_a_literal",
        Family.FLOWING_LIST,
        "{{ states('light.kitchen' | first) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`first` of text is its first character: Home Assistant looks up `l` (rendered, 2026.11.3: looks up l).",
        ),
    ),
    Construct(
        "the_first_character_into_expand",
        Family.FLOWING_LIST,
        "{{ expand('light.kitchen' | first) | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`expand` gets `l` (rendered, 2026.11.3: looks up l).",
        ),
    ),
    Construct(
        "the_first_key_of_a_mapping",
        Family.FLOWING_LIST,
        "{{ states({'light.kitchen': 'on', 'light.hallway': 'off'} | first) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="The items of a mapping are its keys (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "the_first_item_of_a_selection",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'] | select('is_state', 'on') | first) }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Which one comes first depends on which lamps are on (rendered, 2026.11.3: looks up light.hallway, light.kitchen).",
        ),
        states=miss(
            today=[],
            right=[("light.hallway", "on"), ("light.kitchen", "on")],
            note="`select('is_state', 'on')` runs `is_state(item, 'on')` on each, as in `a_list_selected_by_is_state`; the state reader does not follow a list into it.",
        ),
    ),
    Construct(
        "the_last_item_by_subscript",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'][-1]) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Rendered, 2026.11.3: looks up light.hallway.",
        ),
    ),
    Construct(
        "the_smallest_of_a_list",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen', 'light.hallway'] | min) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="`min` of text is the first in order (rendered, 2026.11.3: looks up light.hallway).",
        ),
    ),
    Construct(
        "the_smallest_of_values_one_by_one",
        Family.FLOWING_LIST,
        "{{ states(min('light.kitchen', 'light.hallway')) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Home Assistant's `min` takes the values one by one too (rendered, 2026.11.3: looks up light.hallway).",
        ),
    ),
    Construct(
        "an_item_of_a_mapping_by_a_name",
        Family.FLOWING_LIST,
        "{% set lamps = {'kitchen': 'light.kitchen', 'hallway': 'light.hallway'} %}{{ states(lamps[room]) }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Either, by `room` (rendered, 2026.11.3: with `room` left open, `lamps[room]` is undefined and looks up nothing).",
        ),
    ),
    Construct(
        "a_sorted_list_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen', 'light.hallway'] | sort) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Rendered, 2026.11.3: looks up light.hallway, light.kitchen.",
        ),
    ),
    Construct(
        "a_union_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen'] | union(['light.hallway'])) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Rendered, 2026.11.3: looks up light.hallway, light.kitchen.",
        ),
    ),
    Construct(
        "a_flattened_list_into_expand",
        Family.FLOWING_LIST,
        "{{ expand([['light.kitchen'], ['light.hallway']] | flatten) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Rendered, 2026.11.3: looks up light.hallway, light.kitchen.",
        ),
    ),
    Construct(
        "a_list_rejected_by_a_name_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen', 'light.hallway'] | reject('in', away)) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Fewer, by `away`; either may be left (rendered, 2026.11.3: looks up light.hallway, light.kitchen).",
        ),
    ),
    Construct(
        "lists_joined_with_plus_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen'] + ['light.hallway']) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Rendered, 2026.11.3: looks up light.hallway, light.kitchen.",
        ),
    ),
    Construct(
        "a_literal_turned_into_a_list",
        Family.FLOWING_LIST,
        "{{ expand('light.kitchen' | list) | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="A list of the characters of the text (rendered, 2026.11.3: looks up ., c, e, g, h, i, k, l, n, t).",
        ),
    ),
    Construct(
        "a_sorted_list_into_a_lookup_of_one",
        Family.FLOWING_LIST,
        "{{ states(['light.kitchen'] | sort) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`states` of a list raises (rendered, 2026.11.3: looks up nothing).",
        ),
    ),
    Construct(
        "a_slice_into_expand",
        Family.FLOWING_LIST,
        "{{ expand(['light.kitchen', 'light.hallway', 'light.porch'][1:]) | list }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen", "light.porch"],
            right=["light.hallway", "light.porch"],
            note="Rendered, 2026.11.3: looks up light.hallway, light.porch.",
        ),
    ),
    Construct(
        "the_keys_of_a_mapping_into_expand",
        Family.FLOWING_LIST,
        "{{ expand({'light.kitchen': 'on'}.keys()) | list }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "the_values_of_a_mapping_into_expand",
        Family.FLOWING_LIST,
        "{{ expand({'kitchen': 'light.kitchen'}.values()) | list }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_literal_checked_for_being_defined",
        Family.FLOWING_LIST,
        "{{ states('light.kitchen' | is_defined) }}",
        entities=right(
            "light.kitchen",
            note="`is_defined` hands on what it is handed (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_member_of_combined_mappings",
        Family.FLOWING_LIST,
        "{{ states(combine({'kitchen': 'light.kitchen'}, {'hallway': 'light.hallway'}).kitchen) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "a_member_of_combined_mappings_that_both_hold_it",
        Family.FLOWING_LIST,
        "{{ states(combine({'lamp': 'light.old'}, {'lamp': 'light.new'}).lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="The later mapping goes over the earlier one (`combine`, extensions/functional.py; rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_member_of_mappings_combined_recursively_that_both_hold_it",
        Family.FLOWING_LIST,
        "{{ states(combine({'lamp': 'light.old'}, {'lamp': 'light.new'}, recursive=true).lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="With `recursive`, only two mappings under a key are merged; any other value goes over the one before it (`combine`, extensions/functional.py).",
        ),
    ),
    Construct(
        "a_member_of_mappings_merged_recursively",
        Family.FLOWING_LIST,
        "{{ states(combine({'lamps': {'a': 'light.kitchen'}}, {'lamps': {'b': 'light.hallway'}}, recursive=true).lamps.a) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="Two mappings under the key are merged, so the earlier one still counts, and only its member `a` is looked up (`combine`, extensions/functional.py).",
        ),
    ),
    Construct(
        "a_lookup_mapped_over_nothing",
        Family.FLOWING_LIST,
        "{{ [] | map('expand', 'group.extra') | list }}",
        entities=false_positive(
            today=["group.extra"],
            right=[],
            note="`map` runs `expand` once per item, and there is none (rendered, 2026.11.3: writes []).",
        ),
    ),
    Construct(
        "a_member_of_a_dict_call",
        Family.FLOWING_LIST,
        "{{ states(dict(kitchen='light.kitchen').kitchen) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "the_values_of_a_dict_call",
        Family.FLOWING_LIST,
        "{{ states(dict(lamp='light.kitchen').values() | first) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_get_with_a_default",
        Family.FLOWING_LIST,
        "{{ states({'kitchen': 'light.kitchen'}.get(room, 'light.hallway')) }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Either, by `room` (rendered, 2026.11.3: with `room` left open, looks up the default, light.hallway).",
        ),
    ),
    Construct(
        "a_get_with_a_key_the_mapping_holds",
        Family.FLOWING_LIST,
        "{{ states({'kitchen': 'light.kitchen'}.get('kitchen', 'light.hallway')) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="The key is there, so the default is never handed on (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_get_with_a_key_the_mapping_lacks",
        Family.FLOWING_LIST,
        "{{ states({'kitchen': 'light.kitchen'}.get('bedroom', 'light.hallway')) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="The key is not there, so only the default is (rendered, 2026.11.3: looks up light.hallway).",
        ),
    ),
    Construct(
        "a_test_run_by_select_without_its_state",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen'] | select('is_state') | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`is_state` needs a state; the call raises before it looks anything up (rendered, 2026.11.3: looks up nothing).",
        ),
    ),
    Construct(
        "a_lookup_run_by_map_with_more_to_expand",
        Family.FLOWING_LIST,
        "{{ ['light.kitchen'] | map('expand', 'group.extra') | list }}",
        entities=right(
            "group.extra",
            "light.kitchen",
            note="`map` hands the rest of its arguments on: `expand(item, 'group.extra')` (rendered, 2026.11.3: looks up group.extra, light.kitchen).",
        ),
    ),
)


# Set values: a literal given a name, then looked up by that name.
SET_VALUE_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_set_value_looked_up",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{{ states(lamp) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_set_value_compared_with_is_state",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{{ is_state(lamp, 'on') }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Plan 5.5: single-assignment names reaching the state pairs.",
        ),
    ),
    Construct(
        "a_set_value_compared_with_states",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{{ states(lamp) == 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Plan 5.5: single-assignment names reaching the state pairs.",
        ),
    ),
    Construct(
        "a_set_value_read_for_an_attribute",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{{ state_attr(lamp, 'brightness') }}",
        entities=right("light.kitchen"),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="Plan 5.5: single-assignment names reaching the attribute pairs.",
        ),
    ),
    Construct(
        "a_set_list_expanded",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen', 'light.hallway'] %}{{ expand(lamps) | list }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_block_set_looked_up",
        Family.SET_VALUE,
        "{% set lamp %}light.kitchen{% endset %}{{ states(lamp) }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="A block `set` holds its body as text, `light.kitchen`, unquoted (rendered, 2026.11.3, looks up light.kitchen). The reader only sees quoted literals.",
        ),
    ),
    Construct(
        "a_name_set_twice",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{% set lamp = 'light.hallway' %}{{ states(lamp) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="The second `set` takes the place of the first before anything looks the name up, so only `light.hallway` is. The reader takes every quoted literal, wherever it ends up.",
        ),
    ),
    Construct(
        "a_with_value_looked_up",
        Family.SET_VALUE,
        "{% with lamp = 'light.kitchen' %}{{ states(lamp) }}{% endwith %}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_namespace_value_looked_up",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.kitchen') %}{{ states(ns.lamp) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_mapping_value_looked_up",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': 'light.kitchen'} %}{{ states(lamps.kitchen) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_with_value_worked_out_before_the_with",
        Family.SET_VALUE,
        "{% set a = 'light.outer' %}{% with a = 'light.inner', b = a %}{{ states(b) }}{% endwith %}",
        entities=false_positive(
            today=["light.inner", "light.outer"],
            right=["light.outer"],
            note="Jinja works out every value of a `with` before it gives any name, so `b` is the `a` from before (rendered, 2026.11.3: looks up light.outer).",
        ),
    ),
    Construct(
        "a_tuple_swap_looked_up",
        Family.SET_VALUE,
        "{% set a = 'light.a' %}{% set b = 'light.b' %}{% set a, b = b, a %}{{ states(b) }}",
        entities=false_positive(
            today=["light.a", "light.b"],
            right=["light.a"],
            note="The values are worked out before either name is given, like Python (rendered, 2026.11.3: looks up light.a).",
        ),
    ),
    Construct(
        "a_loop_over_the_items_of_the_name_it_gives",
        Family.SET_VALUE,
        "{% set lamp = {'light.a': 'light.b'} %}{% for lamp, target in lamp.items() %}{{ states(target) }}{% endfor %}",
        entities=false_positive(
            today=["light.a", "light.b"],
            right=["light.b"],
            note="Both loop names go over the mapping in force before the loop, not over the key (rendered, 2026.11.3: looks up light.b).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_after_it_was_given",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% set ns.lamp = 'light.new' %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="The `set` takes the place of what the namespace was given (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_under_an_if",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% if evening %}{% set ns.lamp = 'light.new' %}{% endif %}{{ states(ns.lamp) }}",
        entities=right(
            "light.new",
            "light.old",
            note="Either, by `evening` (rendered, 2026.11.3: looks up light.old with `evening` left open).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_in_a_loop",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% for lamp in ['light.new'] %}{% set ns.lamp = lamp %}{% endfor %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="A namespace is how a value gets out of a loop; a loop over a list that holds something runs (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_under_an_if_in_a_loop",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% for lamp in ['light.kitchen', 'light.hallway'] %}{% if is_state(lamp, 'on') %}{% set ns.lamp = lamp %}{% endif %}{% endfor %}{{ states(ns.lamp) }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            "light.old",
            note="What the namespace was given holds when no lamp is on (rendered, 2026.11.3: light.old when both are off).",
        ),
        states=miss(
            today=[],
            right=[("light.hallway", "on"), ("light.kitchen", "on")],
            note="The loop name stands for each lamp, and `is_state` holds each to `on`; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_in_a_with",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% with %}{% set ns.lamp = 'light.new' %}{% endwith %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="A `with` keeps its names to itself, not what it sets on a namespace from outside (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_in_a_filter_block",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% filter upper %}{% set ns.lamp = 'light.new' %}{% endfilter %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="rendered, 2026.11.3: looks up light.new.",
        ),
    ),
    Construct(
        "a_namespace_given_again_after_a_set",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% set ns.lamp = 'light.new' %}{% set ns = namespace(lamp='light.kitchen') %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.kitchen", "light.new", "light.old"],
            right=["light.kitchen"],
            note="A namespace given again holds what it is given with (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_by_a_macro",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% macro pick() %}{% set ns.lamp = 'light.new' %}{% endmacro %}{{ pick() }}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="The macro sets it when it is called, before the lookup (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_loop_over_a_namespace_list",
        Family.SET_VALUE,
        "{% set ns = namespace(lamps=['light.kitchen']) %}{% for lamp in ns.lamps %}{{ states(lamp) }}{% endfor %}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_loop_over_a_list_in_a_mapping",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': ['light.kitchen']} %}{% for lamp in lamps.kitchen %}{{ states(lamp) }}{% endfor %}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_mapping_key_looped_over",
        Family.SET_VALUE,
        "{% set lamps = {'light.kitchen': 'Kitchen'} %}{% for lamp in lamps %}{{ states(lamp) }}{% endfor %}",
        entities=right(
            "light.kitchen",
            note=f"A key of a mapping in a `set` that is looped over and looked up is a reference ({_RULED}).",
        ),
    ),
    Construct(
        "a_member_of_a_mapping_through_an_alias",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': 'light.kitchen'} %}{% set targets = lamps %}{{ states(targets.kitchen) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "an_item_of_a_list_through_an_alias",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen'] %}{% set targets = lamps %}{{ states(targets[0]) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_member_through_an_alias_of_an_alias",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': 'light.kitchen'} %}{% set a = lamps %}{% set b = a %}{{ states(b['kitchen']) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_name_given_a_member",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': 'light.kitchen', 'hallway': 'light.hallway'} %}{% set lamp = lamps.kitchen %}{{ states(lamp) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "a_loop_over_a_name_given_a_handed_on_list",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen'] %}{% set targets = lamps | list %}{% for lamp in targets %}{{ states(lamp) }}{% endfor %}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "the_last_item_through_a_with",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen', 'light.hallway'] %}{% with targets = lamps %}{{ states(targets | last) }}{% endwith %}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Rendered, 2026.11.3: looks up light.hallway.",
        ),
    ),
    Construct(
        "a_member_of_a_loop_name",
        Family.SET_VALUE,
        "{% for room in [{'lamp': 'light.kitchen'}] %}{{ states(room.lamp) }}{% endfor %}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "an_item_of_a_namespace_attribute_given_a_name",
        Family.SET_VALUE,
        "{% set ns = namespace(lamps=['light.kitchen']) %}{% set lamps = ns.lamps %}{{ states(lamps[0]) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_name_given_by_unpacking_then_again",
        Family.SET_VALUE,
        "{% set a, b = 'light.kitchen', 'light.hallway' %}{% set lamp = b %}{{ states(lamp) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Rendered, 2026.11.3: looks up light.hallway.",
        ),
    ),
    Construct(
        "a_member_of_a_member_through_an_alias",
        Family.SET_VALUE,
        "{% set lamps = {'kitchen': ['light.kitchen', 'light.hallway']} %}{% set t = lamps %}{{ states(t['kitchen'][0]) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_through_an_alias",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% set alias = ns %}{% set alias.lamp = 'light.new' %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="One namespace under two names (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_namespace_attribute_read_through_an_alias",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% set alias = ns %}{% set ns.lamp = 'light.new' %}{{ states(alias.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="Rendered, 2026.11.3: looks up light.new.",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_through_an_alias_of_a_name_given_again",
        Family.SET_VALUE,
        "{% set ns = namespace(lamp='light.old') %}{% set alias = ns %}{% set alias.lamp = 'light.new' %}{% set ns = namespace(lamp='light.other') %}{{ states(alias.lamp) }}",
        entities=false_positive(
            today=["light.new", "light.old", "light.other"],
            right=["light.new"],
            note="`alias` still names the first namespace, which the `set` through it changed; `ns` names another since (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_list_built_up_with_plus",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen'] %}{% set lamps = lamps + ['light.hallway'] %}{{ expand(lamps) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="The old value and the new item (rendered, 2026.11.3: looks up light.hallway, light.kitchen).",
        ),
    ),
    Construct(
        "a_list_built_up_from_nothing_then_picked",
        Family.SET_VALUE,
        "{% set lamps = [] %}{% set lamps = lamps + ['light.kitchen'] %}{{ states(lamps | first) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_list_built_up_in_a_namespace_in_a_loop",
        Family.SET_VALUE,
        "{% set ns = namespace(lamps=[]) %}{% for lamp in ['light.kitchen', 'light.hallway'] %}{% set ns.lamps = ns.lamps + [lamp] %}{% endfor %}{{ expand(ns.lamps) | list }}",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="Rendered, 2026.11.3: looks up light.hallway, light.kitchen.",
        ),
    ),
    Construct(
        "a_list_built_up_in_a_loop_without_a_namespace",
        Family.SET_VALUE,
        "{% set lamps = ['light.kitchen'] %}{% for lamp in ['light.hallway'] %}{% set lamps = lamps + [lamp] %}{% endfor %}{{ expand(lamps) | list }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="A `set` in a loop holds in the loop only, so the list after it is the one before (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_name_given_from_itself_again_and_again",
        Family.SET_VALUE,
        "{% set lamp = 'light.kitchen' %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{% set lamp = lamp or lamp %}{{ states(lamp) }}",
        entities=right(
            "light.kitchen",
            note="Each `or` is the one before it, either way (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "the_same_literal_set_in_both_branches",
        Family.SET_VALUE,
        "{% if flag %}{% set lamp = 'light.kitchen' %}{% else %}{% set lamp = 'light.kitchen' %}{% endif %}{{ states(lamp) }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
)


# `default`: what a lookup gets when the value it was handed is missing.
DEFAULT_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_default_handed_to_a_lookup",
        Family.DEFAULT,
        "{{ states(lamp | default('light.kitchen')) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "an_or_handed_to_a_lookup",
        Family.DEFAULT,
        "{{ states(lamp or 'light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_default_as_the_entity_id_of_a_target",
        Family.DEFAULT,
        "{{ lamp | default('light.kitchen') }}",
        key="entity_id",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_loop_over_a_default_list",
        Family.DEFAULT,
        "{% for lamp in lamps | default(['light.kitchen']) %}{{ states(lamp) }}{% endfor %}",
        entities=right(
            "light.kitchen",
            note="With `lamps` left open, the loop goes over the default (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "a_loop_over_an_or_list",
        Family.DEFAULT,
        "{% for lamp in lamps or ['light.kitchen'] %}{{ states(lamp) }}{% endfor %}",
        entities=right(
            "light.kitchen", note="rendered, 2026.11.3: looks up light.kitchen."
        ),
    ),
    Construct(
        "a_default_after_an_attribute",
        Family.DEFAULT,
        "{{ state_attr('light.kitchen', 'brightness') | default(0) }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
)


# Ternaries: each branch is a value the lookup can get.
TERNARY_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_ternary_handed_to_a_lookup",
        Family.TERNARY,
        "{{ states('light.kitchen' if evening else 'light.hallway') }}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_ternary_as_the_entity_id_of_a_target",
        Family.TERNARY,
        "{{ 'light.kitchen' if is_state('input_boolean.guest_mode', 'on') else 'light.hallway' }}",
        key="entity_id",
        entities=right("input_boolean.guest_mode", "light.hallway", "light.kitchen"),
        states=right(("input_boolean.guest_mode", "on")),
    ),
    Construct(
        "iif_as_the_entity_id_of_a_target",
        Family.TERNARY,
        "{{ iif(evening, 'light.kitchen', 'light.hallway') }}",
        key="entity_id",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_loop_over_a_ternary_list",
        Family.TERNARY,
        "{% for lamp in (['light.kitchen'] if evening else ['light.hallway']) %}{{ states(lamp) }}{% endfor %}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_loop_over_an_iif_list",
        Family.TERNARY,
        "{% for lamp in iif(evening, ['light.kitchen'], ['light.hallway']) %}{{ states(lamp) }}{% endfor %}",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_ternary_between_two_state_checks",
        Family.TERNARY,
        "{{ is_state('light.kitchen', 'on') if evening else is_state('light.hallway', 'off') }}",
        entities=right("light.hallway", "light.kitchen"),
        states=right(("light.hallway", "off"), ("light.kitchen", "on")),
    ),
    Construct(
        "iif_with_its_test_by_keyword",
        Family.TERNARY,
        "{{ iif(value=is_state('light.kitchen', 'on'), if_true='yes', if_false='no') }}",
        entities=right(
            "light.kitchen", note="Rendered, 2026.11.3: looks up light.kitchen."
        ),
        states=right(("light.kitchen", "on")),
    ),
)


# Macro arguments: a literal handed to a macro, which looks it up.
MACRO_ARGUMENT_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_macro_argument",
        Family.MACRO_ARGUMENT,
        "{% macro lamp_state(lamp) %}{{ states(lamp) }}{% endmacro %}{{ lamp_state('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "an_imported_macro_argument",
        Family.MACRO_ARGUMENT,
        "{% from 'lamps.jinja' import lamp_state %}{{ lamp_state('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_call_block_argument",
        Family.MACRO_ARGUMENT,
        "{% macro lamp(e) %}{{ caller() }}{% endmacro %}{% call lamp('light.kitchen') %}on{% endcall %}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_macro_argument_compared_inside",
        Family.MACRO_ARGUMENT,
        "{% macro is_on(lamp) %}{{ is_state(lamp, 'on') }}{% endmacro %}{{ is_on('light.kitchen') }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Only by following the argument into the macro body.",
        ),
    ),
)


# Comparisons: a literal held against something that holds an entity ID. The
# audit says keep these; on the decision list to pin either way.
COMPARISON_ROWS: tuple[Construct, ...] = (
    Construct(
        "trigger_entity_id_compared_with_a_literal",
        Family.COMPARISON,
        "{{ trigger.entity_id == 'binary_sensor.front_door' }}",
        entities=right(
            "binary_sensor.front_door",
            note="Decided in the plan's list (5.3: comparisons are a reference position); also on its Needs a decision list.",
        ),
    ),
    Construct(
        "trigger_entity_id_in_a_list",
        Family.COMPARISON,
        "{{ trigger.entity_id in ['binary_sensor.front_door', 'binary_sensor.back_door'] }}",
        entities=right("binary_sensor.back_door", "binary_sensor.front_door"),
    ),
    Construct(
        "trigger_entity_id_not_a_literal",
        Family.COMPARISON,
        "{{ trigger.entity_id != 'binary_sensor.front_door' }}",
        entities=right("binary_sensor.front_door"),
    ),
    Construct(
        "a_literal_in_event_data",
        Family.COMPARISON,
        "{{ 'fan.bedroom' in trigger.event.data.entity_id }}",
        entities=right("fan.bedroom"),
    ),
    Construct(
        "selectattr_entity_id_equal_to_a_literal",
        Family.COMPARISON,
        "{{ states | selectattr('entity_id', 'eq', 'light.kitchen') | list }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "rejectattr_entity_id_in_a_list",
        Family.COMPARISON,
        "{{ states.light | rejectattr('entity_id', 'in', ['light.kitchen']) | list }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "reject_equal_to_a_literal",
        Family.COMPARISON,
        "{{ label_entities('outdoor') | reject('eq', 'light.porch') | list }}",
        entities=right("light.porch"),
        labels=right("outdoor"),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "a_literal_in_an_area",
        Family.COMPARISON,
        "{{ 'light.kitchen' in area_entities('kitchen') }}",
        entities=right("light.kitchen"),
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "group_members_containing_a_literal",
        Family.COMPARISON,
        "{{ states.group | selectattr('attributes.entity_id', 'contains', 'light.kitchen') | list }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_name_nothing_gives_containing_a_literal",
        Family.COMPARISON,
        "{{ groups | select('contains', 'light.kitchen') | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`groups` is given by nothing in sight, so what it holds is unknown: lists of entity IDs, or text. A literal is a reference where it is compared with something that holds entity IDs, and nothing says this does. Errs to the miss, like a comparison with any name nothing gives.",
        ),
    ),
    Construct(
        "an_event_type_compared_with_a_literal",
        Family.COMPARISON,
        "{{ trigger.event.event_type == 'timer.finished' }}",
        entities=false_positive(
            today=["timer.finished"],
            right=[],
            note="An event type that reads like an entity ID. `trigger.event.event_type` never holds one.",
        ),
    ),
    Construct(
        "a_platform_compared_with_a_literal",
        Family.COMPARISON,
        "{{ trigger.platform == 'zone.home' }}",
        entities=false_positive(
            today=["zone.home"],
            right=[],
            note="A trigger platform is no entity ID, whatever the literal reads like.",
        ),
    ),
)


# The states object: `states.domain.object_id` and its subscripts.
STATES_OBJECT_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_object_state",
        Family.STATES_OBJECT,
        "{{ states.light.kitchen.state }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "states_object_attribute",
        Family.STATES_OBJECT,
        "{{ states.light.kitchen.attributes.brightness }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "states_object_state_with_unit",
        Family.STATES_OBJECT,
        "{{ states.sensor.outdoor_temperature.state_with_unit }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_object_bare",
        Family.STATES_OBJECT,
        "{{ states.light.kitchen }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="`DomainStates.__getattr__` looks the state up (helpers/template/states.py). Plan 5.5: bare `states.sensor.x`.",
        ),
    ),
    Construct(
        "states_object_last_changed",
        Family.STATES_OBJECT,
        "{{ relative_time(states.light.kitchen.last_changed) }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Plan 5.5: `.last_changed`. Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_object_tested_for_none",
        Family.STATES_OBJECT,
        "{{ states.light.kitchen is none }}",
        entities=miss(
            today=[], right=["light.kitchen"], note="Plan 5.5: bare `states.sensor.x`."
        ),
    ),
    Construct(
        "states_object_entity_id",
        Family.STATES_OBJECT,
        "{{ states.light.kitchen.entity_id }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Plan 5.5: bare `states.sensor.x`; only `.state` and `.attributes` after it are read.",
        ),
    ),
    Construct(
        "states_object_in_parentheses",
        Family.STATES_OBJECT,
        "{{ (states.light.kitchen).state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen. The pattern wants `.state` right after the object ID.",
        ),
    ),
    Construct(
        "states_subscripted_with_an_entity_id",
        Family.STATES_OBJECT,
        "{{ states['light.kitchen'].state }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "states_subscripted_by_domain_and_object_id",
        Family.STATES_OBJECT,
        "{{ states['light']['kitchen'].state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Plan 5.5: `states['sensor']['x']`. Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_domain_subscripted_by_object_id",
        Family.STATES_OBJECT,
        "{{ states.light['kitchen'].state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Plan 5.5: `states['sensor']['x']`. Rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_domain_iterated",
        Family.STATES_OBJECT,
        "{{ states.light | map(attribute='entity_id') | list }}",
        entities=right(note="A whole domain, no entity: `DomainStates.__iter__`."),
    ),
    Construct(
        "states_object_of_somebody_elses",
        Family.STATES_OBJECT,
        "{{ config.states.light.kitchen.state }}",
        entities=right(note="`states` after a dot is an attribute of something else."),
    ),
    Construct(
        "states_object_state_as_a_number",
        Family.STATES_OBJECT,
        "{{ states.sensor.outdoor_temperature.state | float(0) }}",
        entities=right("sensor.outdoor_temperature"),
    ),
)


# Template output: what the template renders is the reference, where it sits
# under `entity_id`.
OUTPUT_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_constant_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ 'light.kitchen' }}",
        key="entity_id",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_list_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ ['light.kitchen', 'light.hallway'] }}",
        key="entity_id",
        entities=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "comma_separated_text_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ 'light.kitchen, light.hallway' }}",
        key="entity_id",
        entities=miss(
            today=[],
            right=["light.hallway", "light.kitchen"],
            note="An `entity_id` field takes comma separated text (`cv.comp_entity_ids` splits it, helpers/config_validation.py). The pattern stops at the comma.",
        ),
    ),
    Construct(
        "an_area_lookup_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ area_entities('kitchen') | select('match', 'light.') | list }}",
        key="entity_id",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "a_constant_written_into_text_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ 'light.kitchen' }} lamp",
        key="entity_id",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="The output is `light.kitchen lamp`, which `cv.comp_entity_ids` refuses (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "two_constants_side_by_side_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ 'light.kitchen' }}{{ 'light.hallway' }}",
        key="entity_id",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="The output is `light.kitchenlight.hallway` (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "two_constants_comma_separated_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "{{ 'light.kitchen' }}, {{ 'light.hallway' }}",
        key="entity_id",
        entities=right(
            "light.hallway",
            "light.kitchen",
            note="The output is `light.kitchen, light.hallway`, which `cv.comp_entity_ids` splits (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "a_variable_written_into_text_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        {
            "variables": {"lamp": "light.kitchen"},
            "actions": [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": "{{ lamp }} lamp"},
                }
            ],
        },
        entities=right(
            note="The output is `light.kitchen lamp` (rendered, 2026.11.3)."
        ),
    ),
    Construct(
        "a_built_entity_id_as_the_entity_id_of_a_target",
        Family.OUTPUT,
        "light.{{ room }}",
        key="entity_id",
    ),
    Construct(
        "a_loop_over_one_item_written_out",
        Family.OUTPUT,
        "{% for lamp in ['light.kitchen'] %}{{ lamp }}{% endfor %}",
        key="entity_id",
        entities=right(
            "light.kitchen",
            note="One item, written once, is the whole output, and `entity_id` takes it (rendered, 2026.11.3: renders light.kitchen).",
        ),
    ),
    Construct(
        "a_loop_over_two_items_written_out",
        Family.OUTPUT,
        "{% for lamp in ['light.kitchen', 'light.hallway'] %}{{ lamp }}{% endfor %}",
        key="entity_id",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="Written side by side, the output is one text and no entity ID (rendered, 2026.11.3: renders light.kitchenlight.hallway).",
        ),
    ),
)


# Bare output constants: written out in a message, never looked up.
BARE_OUTPUT_CONSTANT_ROWS: tuple[Construct, ...] = (
    Construct(
        "entity_id_in_a_plain_output_string",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ 'light.kitchen' }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3); the pattern reads any quoted entity ID.",
        ),
    ),
    Construct(
        "entity_ids_in_an_output_list",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ ['light.kitchen', 'light.hallway'] }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3).",
        ),
    ),
    Construct(
        "entity_ids_in_an_output_tuple",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ ('light.kitchen', 'light.hallway') }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3).",
        ),
    ),
    Construct(
        "entity_id_in_an_output_mapping",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ {'entity_id': 'light.kitchen', 'name': 'Kitchen'} }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3).",
        ),
    ),
    Construct(
        "entity_id_in_a_dict_call",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ dict(entity='switch.coffee_maker') }}",
        entities=false_positive(
            today=["switch.coffee_maker"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3).",
        ),
    ),
    Construct(
        "entity_id_in_a_sentence_in_a_string",
        Family.BARE_OUTPUT_CONSTANT,
        "{{ 'The lamp light.kitchen is off' }}",
    ),
)


# Text outside expressions: never part of the template's code.
TEXT_OUTSIDE_EXPRESSIONS_ROWS: tuple[Construct, ...] = (
    Construct(
        "entity_id_unquoted_in_text",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "The lamp light.kitchen is {{ states('light.hallway') }}",
        entities=right("light.hallway"),
    ),
    Construct(
        "entity_id_quoted_in_text",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "The lamp 'light.kitchen' is {{ states('light.hallway') }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="Text around the expressions; the pattern runs over the whole source.",
        ),
    ),
    Construct(
        "a_lookup_written_in_text",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "Try states('light.kitchen') yourself: {{ 1 }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Text around the expressions; the pattern runs over the whole source.",
        ),
    ),
    Construct(
        "entity_id_double_quoted_in_text",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        'See "switch.coffee_maker". {{ 1 }}',
        entities=false_positive(
            today=["switch.coffee_maker"],
            right=[],
            note="Text around the expressions; the pattern runs over the whole source.",
        ),
    ),
    Construct(
        "a_lookup_in_a_comment",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "{# states('light.kitchen') #}{{ 1 }}",
    ),
    Construct(
        "a_comment_only",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "{# was: states('light.kitchen') #}",
    ),
    Construct(
        "a_line_that_reads_like_a_line_statement",
        Family.TEXT_OUTSIDE_EXPRESSIONS,
        "{{ 1 }}\n# if is_state('light.kitchen', 'on')\nOn",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Home Assistant sets no `line_statement_prefix`, so this line is text (checked on the template environment, 2026.11.3).",
        ),
    ),
)


# Strings inside strings: a lookup or an entity ID that is only text in a
# literal.
STRING_IN_A_STRING_ROWS: tuple[Construct, ...] = (
    Construct(
        "entity_id_quoted_in_a_string",
        Family.STRING_IN_A_STRING,
        "{{ \"see 'light.kitchen' please\" }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="The quotes are part of a string; nothing is looked up.",
        ),
    ),
    Construct(
        "a_lookup_written_in_a_string",
        Family.STRING_IN_A_STRING,
        "{{ \"states('light.kitchen')\" }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="The call is part of a string; nothing is looked up.",
        ),
    ),
    Construct(
        "a_lookup_written_in_a_string_mixed_case",
        Family.STRING_IN_A_STRING,
        "{{ \"states('Light.Kitchen')\" }}",
    ),
)


# `raw`, `include`, `extends` and imports: a template rendered further on,
# names of templates, or no code at all.
RAW_INCLUDE_EXTENDS_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_lookup_in_raw",
        Family.RAW_INCLUDE_EXTENDS,
        "{% raw %}{{ states('light.kitchen') }}{% endraw %}",
        entities=right(
            "light.kitchen",
            note="`raw` passes its body on as text, and that text is a template rendered further on, an MQTT discovery `value_template` for one. A real, indirect reference: the maintainer's decision of October 2026, confirmed 2026-11-30.",
        ),
    ),
    Construct(
        "an_include_named_like_an_entity",
        Family.RAW_INCLUDE_EXTENDS,
        "{% include 'sensor.jinja' %}",
        entities=false_positive(
            today=["sensor.jinja"],
            right=[],
            note="The name of a template under custom_templates, not an entity.",
        ),
    ),
    Construct(
        "an_extends_named_like_an_entity",
        Family.RAW_INCLUDE_EXTENDS,
        "{% extends 'sensor.jinja' %}",
        entities=false_positive(
            today=["sensor.jinja"],
            right=[],
            note="The name of a template under custom_templates, not an entity.",
        ),
    ),
    Construct(
        "an_import_named_like_an_entity",
        Family.RAW_INCLUDE_EXTENDS,
        "{% import 'sensor.jinja' as tools %}{{ tools.x() }}",
    ),
    Construct(
        "a_from_import_named_like_an_entity",
        Family.RAW_INCLUDE_EXTENDS,
        "{% from 'sensor.jinja' import lamp_state %}{{ lamp_state() }}",
    ),
)


# Subscripts on anything but `states`: a key, not a lookup.
SUBSCRIPT_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_subscript_on_a_payload",
        Family.SUBSCRIPT,
        "{{ value_json['sensor.outdoor_temperature'] }}",
        entities=false_positive(
            today=["sensor.outdoor_temperature"],
            right=[],
            note="A key of somebody's payload, like another Home Assistant's. Not a lookup here.",
        ),
    ),
    Construct(
        "a_subscript_on_a_subscript",
        Family.SUBSCRIPT,
        "{{ data['light.kitchen']['state'] }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="A key of somebody's payload. Not a lookup here.",
        ),
    ),
    Construct(
        "a_get_on_a_payload",
        Family.SUBSCRIPT,
        "{{ value_json.get('sensor.outdoor_temperature') }}",
        entities=right(note="#1971."),
    ),
    Construct(
        "a_get_on_a_payload_with_a_default",
        Family.SUBSCRIPT,
        "{{ (state_attr('sensor.remote', 'data') or {}).get('update.lamp', {}) }}",
        entities=right("sensor.remote"),
        attributes=right(("sensor.remote", "data")),
    ),
    Construct(
        "a_get_of_a_looked_up_key",
        Family.SUBSCRIPT,
        "{{ data.get('sensor.outdoor_temperature' | states) }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "a_subscript_on_a_literal_mapping",
        Family.SUBSCRIPT,
        "{{ {'light.kitchen': 'Kitchen'}['light.kitchen'] }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="A key of a mapping written in the template. Not a lookup.",
        ),
    ),
    Construct(
        "a_literal_in_a_payload",
        Family.SUBSCRIPT,
        "{{ 'sensor.outdoor_temperature' in value_json }}",
        entities=false_positive(
            today=["sensor.outdoor_temperature"],
            right=[],
            note=f"Kept as a reference on purpose by the old reader (a comment at its `_dictionary_key_offsets`). A membership test on a payload (`value`, `value_json`, `trigger.payload`, `trigger.payload_json`) is not a reference; one on a list or `expand(...)` is ({_RULED}).",
        ),
    ),
)


# String methods and text filters: arguments that are text to look for.
STRING_METHOD_ROWS: tuple[Construct, ...] = (
    Construct(
        "startswith_a_literal",
        Family.STRING_METHOD,
        "{{ trigger.entity_id.startswith('light.kitchen') }}",
    ),
    Construct(
        "endswith_a_literal",
        Family.STRING_METHOD,
        "{{ trigger.entity_id.endswith('light.kitchen') }}",
    ),
    Construct(
        "split_on_a_literal",
        Family.STRING_METHOD,
        "{{ trigger.entity_id.split('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Text to split on. Only `startswith` and `endswith` are vetoed.",
        ),
    ),
    Construct(
        "removeprefix_a_literal",
        Family.STRING_METHOD,
        "{{ trigger.entity_id.removeprefix('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Text to cut off. Only `startswith` and `endswith` are vetoed.",
        ),
    ),
    Construct(
        "strftime_with_a_dotted_format",
        Family.STRING_METHOD,
        "{{ now().strftime('date.month') }}",
        entities=false_positive(
            today=["date.month"],
            right=[],
            note="A format string. `date` is a domain, so the pattern reads it.",
        ),
    ),
    Construct(
        "replace_filter_arguments",
        Family.STRING_METHOD,
        "{{ trigger.entity_id | replace('binary_sensor.front_door', 'sensor.front_door') }}",
        entities=right(note="#1686."),
    ),
    Construct(
        "replace_method_arguments",
        Family.STRING_METHOD,
        "{{ trigger.entity_id.replace('binary_sensor.front_door', 'sensor.front_door') }}",
    ),
    Construct(
        "regex_match_argument",
        Family.STRING_METHOD,
        "{{ trigger.entity_id | regex_match('light.kitchen') }}",
    ),
    Construct(
        "match_test_argument",
        Family.STRING_METHOD,
        "{{ trigger.entity_id is match('light.kitchen') }}",
    ),
    Construct(
        "selectattr_search_argument",
        Family.STRING_METHOD,
        "{{ states.light | selectattr('entity_id', 'search', 'light.kitchen') | list }}",
        entities=right(note="#1838."),
    ),
    Construct(
        "selectattr_contains_on_a_string",
        Family.STRING_METHOD,
        "{{ states.light | selectattr('entity_id', 'contains', 'light.kitchen') | list }}",
        entities=right(note="A substring of each entity ID. #1838."),
    ),
    Construct(
        "select_search_with_a_list_for_a_pattern",
        Family.STRING_METHOD,
        "{{ ids | select('search', ['light.kitchen']) | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`search` takes a pattern, and a list is none: it raises on the first item (`RegexExtension.regex_search`, helpers/template/extensions/regex.py; rendered, 2026.11.3: unhashable type). Nothing is looked up.",
        ),
    ),
    Construct(
        "select_search_with_a_tuple_for_a_pattern",
        Family.STRING_METHOD,
        "{{ ids | select('search', ('a', 'light.kitchen')) | list }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="The same with a tuple (rendered, 2026.11.3: first argument must be string or compiled pattern). Nothing is looked up.",
        ),
    ),
    Construct(
        "a_macro_called_replace",
        Family.STRING_METHOD,
        "{% macro replace(a, b) %}{{ states(a) }}{% endmacro %}{{ replace('light.kitchen', 'x') }}",
        entities=right("light.kitchen"),
    ),
)


# Concatenation: a piece of a string is no reference, the whole of one can be.
CONCATENATION_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_prefix_joined_to_a_name",
        Family.CONCATENATION,
        "{{ states('light.' ~ room) }}",
    ),
    Construct(
        "an_entity_id_joined_to_a_suffix",
        Family.CONCATENATION,
        "{{ states('light.kitchen' ~ suffix) }}",
    ),
    Construct(
        "two_literals_joined_with_a_tilde",
        Family.CONCATENATION,
        "{{ states('sensor.outdoor' ~ '_temperature') }}",
        entities=miss(
            today=[],
            right=["sensor.outdoor_temperature"],
            note="Two constants fold into one at render time; the pieces are rightly not read, the whole is not read either.",
        ),
    ),
    Construct(
        "two_literals_joined_with_a_plus",
        Family.CONCATENATION,
        "{{ states('sensor.' + 'outdoor_temperature') }}",
        entities=miss(
            today=[],
            right=["sensor.outdoor_temperature"],
            note="Two constants fold into one at render time.",
        ),
    ),
    Construct(
        "two_literals_side_by_side",
        Family.CONCATENATION,
        "{{ states('sensor.outdoor' '_temperature') }}",
        entities=miss(
            today=[],
            right=["sensor.outdoor_temperature"],
            note="Jinja joins adjacent literals into one constant (rendered, 2026.11.3: looks up the joined one).",
        ),
    ),
    Construct(
        "a_filter_glued_to_by_a_plus",
        Family.CONCATENATION,
        "{{ 10 + 'sensor.outdoor_temperature' | states | float }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "a_prefix_glued_in_front_of_a_filter",
        Family.CONCATENATION,
        "{{ 'Now: ' ~ 'sensor.outdoor_temperature' | states }}",
        entities=right("sensor.outdoor_temperature"),
    ),
)


# Dotted lookalikes: file names, hosts and the like, in a message.
DOTTED_LOOKALIKE_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_picture_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'image.png' }}",
        entities=false_positive(
            today=["image.png"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_snapshot_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'camera.jpg' }}",
        entities=false_positive(
            today=["camera.jpg"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_text_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'notify.txt' }}",
        entities=false_positive(
            today=["notify.txt"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_json_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'update.json' }}",
        entities=false_positive(
            today=["update.json"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_host_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'weather.com' }}",
        entities=false_positive(
            today=["weather.com"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_script_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'script.js' }}",
        entities=false_positive(
            today=["script.js"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_yaml_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'automation.yaml' }}",
        entities=false_positive(
            today=["automation.yaml"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_sound_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'media_player.mp3' }}",
        entities=false_positive(
            today=["media_player.mp3"],
            right=[],
            note="Plan 1.5: dotted lookalikes, left for wave 5.",
        ),
    ),
    Construct(
        "a_mixed_case_file_name_in_a_message",
        Family.DOTTED_LOOKALIKE,
        "Saved to {{ 'Image.PNG' }}",
    ),
)


# Resolution: how far a value is followed to the literal that makes it.
RESOLUTION_ROWS: tuple[Construct, ...] = (
    Construct(
        "this_entity_id_looked_up",
        Family.RESOLUTION,
        "{{ states(this.entity_id) }}",
    ),
    Construct(
        "trigger_entity_id_looked_up",
        Family.RESOLUTION,
        "{{ is_state(trigger.to_state.entity_id, 'on') }}",
    ),
    Construct(
        "a_built_name_looked_up",
        Family.RESOLUTION,
        "{{ states('sensor.' ~ name) }}",
    ),
    Construct(
        "format_filled_in",
        Family.RESOLUTION,
        "{{ states('sensor.%s' | format('outdoor_temperature')) }}",
        entities=miss(
            today=[],
            right=["sensor.outdoor_temperature"],
            note="Only by evaluating the filter (rendered, 2026.11.3: looks up sensor.outdoor_temperature).",
        ),
    ),
    Construct(
        "format_method_filled_in",
        Family.RESOLUTION,
        "{{ states('sensor.{}'.format('outdoor_temperature')) }}",
        entities=miss(
            today=[],
            right=["sensor.outdoor_temperature"],
            note="Only by evaluating the method.",
        ),
    ),
    Construct(
        "a_literal_replaced_before_the_lookup",
        Family.RESOLUTION,
        "{{ 'sensor.power_meter' | replace('power', 'energy') | states }}",
        entities=other_wrong(
            today=["sensor.power_meter"],
            right=["sensor.energy_meter"],
            note="Looks up what the replace makes of it, not the literal written. #1686 vetoes the arguments, not the value in front.",
        ),
    ),
    Construct(
        "a_list_regex_replaced_before_the_lookup",
        Family.RESOLUTION,
        "{{ ['sensor.power_meter_a'] | map('regex_replace', '_a$', '') | map('states') | list }}",
        entities=other_wrong(
            today=["sensor.power_meter_a"],
            right=["sensor.power_meter"],
            note="Looks up what the regex makes of it, not the literal written.",
        ),
    ),
    Construct(
        "lower_case_filter_before_the_lookup",
        Family.RESOLUTION,
        "{{ 'Light.Kitchen' | lower | states }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Only by evaluating the filter. The literal alone is no entity ID: mixed case outside a state lookup.",
        ),
    ),
    Construct(
        "a_variable_of_the_configuration_looked_up",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "light.kitchen"},
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="The plain value of a variable, looked up by a template. On the plan's decision list (`variables:` literals) and in 5.5 for the pairs.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Plan 5.5: plain-string config `variables:` reaching the state pairs.",
        ),
    ),
    Construct(
        "a_variable_of_the_configuration_read_for_an_attribute",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "light.kitchen"},
            "actions": [
                {"wait_template": "{{ state_attr(lamp, 'brightness') > 100 }}"}
            ],
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="The plain value of a variable, looked up by a template. On the plan's decision list.",
        ),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="Plan 5.5: plain-string config `variables:` reaching the attribute pairs.",
        ),
    ),
    Construct(
        "a_templated_variable_looked_up",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "{{ 'light.kitchen' }}"},
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
        },
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Plan 5.5: config `variables:` reaching the state pairs.",
        ),
    ),
    Construct(
        "a_templated_variable_written_into_text",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "{{ 'light.kitchen' }} lamp"},
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
        },
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="The variable holds all its template writes, `light.kitchen lamp`, which is no entity ID (rendered, 2026.11.3). The old reader finds the constant in the variable itself.",
        ),
    ),
    Construct(
        "a_templated_variable_with_a_suffix",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "{{ 'light.kitchen' }}_suffix"},
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
        },
        entities=other_wrong(
            today=["light.kitchen"],
            right=["light.kitchen_suffix"],
            note="The variable holds `light.kitchen_suffix`, and that is what is looked up (rendered, 2026.11.3). Not `light.kitchen`.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen_suffix", "on")],
            note="See the entities: the variable holds `light.kitchen_suffix`, held to `on`.",
        ),
    ),
    Construct(
        "two_templated_values_side_by_side_in_a_variable",
        Family.RESOLUTION,
        {
            "variables": {"lamp": "{{ 'light.kitchen' }}{{ 'light.hallway' }}"},
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
        },
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="The variable holds `light.kitchenlight.hallway`, no entity ID (rendered, 2026.11.3). Neither value alone is what it holds.",
        ),
    ),
    Construct(
        "repeat_items_looked_up",
        Family.RESOLUTION,
        {
            "actions": [
                {
                    "repeat": {
                        "for_each": ["light.kitchen", "light.hallway"],
                        "sequence": [
                            {"wait_template": "{{ is_state(repeat.item, 'on') }}"}
                        ],
                    }
                }
            ]
        },
        entities=miss(
            today=[],
            right=["light.hallway", "light.kitchen"],
            note="Each item of `for_each` becomes `repeat.item`. On the plan's decision list (`repeat.for_each` literals).",
        ),
        states=miss(
            today=[],
            right=[("light.hallway", "on"), ("light.kitchen", "on")],
            note="Each item of `for_each` becomes `repeat.item`.",
        ),
    ),
    Construct(
        "a_list_joined_before_the_lookup",
        Family.RESOLUTION,
        "{{ states(['light.kitchen', 'light.hallway'] | join(',')) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="Looks up `light.kitchen,light.hallway`, which is no entity ID (rendered, 2026.11.3: looks up light.kitchen,light.hallway).",
        ),
    ),
    Construct(
        "a_literal_slugified_before_the_lookup",
        Family.RESOLUTION,
        "{{ states('light.kitchen' | slugify) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Looks up `light_kitchen` (rendered, 2026.11.3: looks up light_kitchen).",
        ),
    ),
    Construct(
        "a_list_made_text_before_the_lookup",
        Family.RESOLUTION,
        "{{ states(['light.kitchen'] | string) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Looks up the text `['light.kitchen']` (rendered, 2026.11.3: looks up ['light.kitchen']).",
        ),
    ),
    Construct(
        "a_literal_as_json_before_the_lookup",
        Family.RESOLUTION,
        "{{ states('light.kitchen' | tojson) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note='Looks up the text with its quotes (rendered, 2026.11.3: looks up "light.kitchen").',
        ),
    ),
    Construct(
        "a_list_popped_before_the_lookup",
        Family.RESOLUTION,
        "{{ states(['light.kitchen'].pop()) }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Home Assistant's sandbox refuses `pop`: the template raises (rendered, 2026.11.3: looks up nothing).",
        ),
    ),
    Construct(
        "a_variable_of_the_configuration_looked_up_after_a_loop_of_that_name",
        Family.RESOLUTION,
        {
            "actions": [
                {
                    "wait_template": "{% for lamp in [1] %}{% endfor %}{{ is_state(lamp, 'on') }}"
                }
            ],
            "variables": {"lamp": "light.kitchen"},
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="The loop name holds in the loop only; after it, `lamp` is the variable.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="See the entities: `lamp` is the variable, held to `on`.",
        ),
    ),
    Construct(
        "a_template_deep_in_a_variable_handed_out_as_a_response",
        Family.RESOLUTION,
        {
            "sequence": [{"response_variable": "reply", "stop": "Done"}],
            "variables": {"reply": {"lamp": "{{ 'light.kitchen' }}"}},
        },
        entities=right(
            "light.kitchen", note="The whole mapping goes to whoever called the script."
        ),
    ),
    Construct(
        "stop_and_response_variable_as_keys_of_an_event",
        Family.RESOLUTION,
        {
            "sequence": [
                {
                    "event": "lamp_noted",
                    "event_data": {"response_variable": "reply", "stop": "noted"},
                }
            ],
            "variables": {"reply": "{{ 'light.kitchen' }}"},
        },
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Keys of the data the event is fired with, not a `stop` step (`_async_step_stop`, helpers/script.py, runs for a step only): `reply` goes to nobody, and what its template writes is text.",
        ),
    ),
    Construct(
        "variables_as_a_key_of_an_event",
        Family.RESOLUTION,
        {
            "sequence": [
                {
                    "event": "lamp_noted",
                    "event_data": {"variables": {"lamp": "light.other"}},
                },
                {"wait_template": "{{ is_state(lamp, 'on') }}"},
            ],
            "variables": {"lamp": "light.kitchen"},
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="`variables` under `event_data` is a key of the data the event is fired with, not a variable block (`_async_step_event`, helpers/script.py): `lamp` is the script's variable.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="See the entities: `lamp` is the script's variable, held to `on`.",
        ),
    ),
    Construct(
        "a_templated_variable_with_spaces_around_it",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ is_state(lamp, 'on') }}"}],
            "variables": {"lamp": "{{ ' light.kitchen ' }}"},
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Home Assistant strips what a template renders (`Template.async_render`), so the variable holds `light.kitchen`.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="See the entities: the variable holds `light.kitchen`, held to `on`.",
        ),
    ),
    Construct(
        "the_first_of_a_variable_that_is_text",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ states(lamp | first) == 'on' }}"}],
            "variables": {"lamp": "light.kitchen"},
        },
        entities=right(
            note="The first of text is its first character (rendered, 2026.11.3: looks up `l`)."
        ),
    ),
    Construct(
        "the_first_of_a_variable_that_is_a_list",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ states(lamps | first) == 'on' }}"}],
            "variables": {"lamps": ["light.kitchen", "light.hallway"]},
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The state of light.kitchen held to `on`; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "an_item_of_a_variable_that_is_a_list",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ states(lamps[1]) == 'on' }}"}],
            "variables": {"lamps": ["light.kitchen", "light.hallway"]},
        },
        entities=miss(
            today=[],
            right=["light.hallway"],
            note="Rendered, 2026.11.3: looks up light.hallway.",
        ),
        states=miss(
            today=[],
            right=[("light.hallway", "on")],
            note="The state of light.hallway held to `on`; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "a_member_of_a_variable_that_is_a_mapping",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ states(lamps.kitchen) == 'on' }}"}],
            "variables": {
                "lamps": {"hallway": "light.hallway", "kitchen": "light.kitchen"}
            },
        },
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Rendered, 2026.11.3: looks up light.kitchen.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The state of light.kitchen held to `on`; the state reader only reads a literal written in the call.",
        ),
    ),
    Construct(
        "a_variable_that_is_a_list_looked_up_as_one",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ states(lamps) == 'on' }}"}],
            "variables": {"lamps": ["light.kitchen", "light.hallway"]},
        },
        entities=right(
            note="`states` takes one entity ID, and a list is none (rendered, 2026.11.3: raises TypeError, unhashable type: 'list')."
        ),
    ),
    Construct(
        "a_variable_that_is_a_list_expanded",
        Family.RESOLUTION,
        {
            "actions": [{"wait_template": "{{ expand(lamps) | list | count }}"}],
            "variables": {"lamps": ["light.kitchen", "light.hallway"]},
        },
        entities=miss(
            today=[],
            right=["light.hallway", "light.kitchen"],
            note="`expand` takes a list (rendered, 2026.11.3: expands light.hallway and light.kitchen).",
        ),
    ),
    Construct(
        "a_loop_over_a_variable_that_is_a_list",
        Family.RESOLUTION,
        {
            "actions": [
                {
                    "wait_template": "{% for lamp in lamps %}{{ states(lamp) }}{% endfor %}"
                }
            ],
            "variables": {"lamps": ["light.kitchen", "light.hallway"]},
        },
        entities=miss(
            today=[],
            right=["light.hallway", "light.kitchen"],
            note="Each item is looked up on its own (rendered, 2026.11.3: looks up light.kitchen, then light.hallway).",
        ),
    ),
    Construct(
        "a_key_written_twice_in_a_mapping",
        Family.RESOLUTION,
        "{{ states({'lamp': 'light.old', 'lamp': 'light.new'}['lamp']) }}",
        entities=false_positive(
            today=["light.new", "light.old"],
            right=["light.new"],
            note="The last value of a key written twice is the one the mapping keeps (rendered, 2026.11.3: looks up light.new).",
        ),
    ),
    Construct(
        "a_loop_that_writes_and_breaks",
        Family.RESOLUTION,
        "{% for lamp in ['light.kitchen', 'light.hallway'] %}{{ lamp }}{% break %}{% endfor %}",
        key="entity_id",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="`break` stops the loop after the first item (rendered, 2026.11.3: writes light.kitchen).",
        ),
    ),
    Construct(
        "a_loop_that_writes_items_or_text_instead",
        Family.RESOLUTION,
        "{% for lamp in lamps %}{{ 'light.kitchen' }},{% else %}none{% endfor %}",
        key="entity_id",
        entities=right(
            "light.kitchen",
            note="The body writes items, the `else` text instead of them, never both (rendered, 2026.11.3: `light.kitchen,light.kitchen,` over two lamps). Home Assistant refuses the empty item after the last comma; the template means light.kitchen all the same.",
        ),
    ),
    Construct(
        "a_loop_over_a_mapping_with_a_key_written_twice",
        Family.RESOLUTION,
        "{% for room in {'kitchen': 1, 'kitchen': 2} %}{{ 'light.kitchen' }}{% endfor %}",
        key="entity_id",
        entities=right(
            "light.kitchen",
            note="A mapping holds a key once, so the body runs once (rendered, 2026.11.3: writes light.kitchen).",
        ),
    ),
    Construct(
        "a_namespace_attribute_set_in_a_loop_over_several",
        Family.RESOLUTION,
        "{% set ns = namespace(lamp='light.old') %}{% for lamp in ['light.kitchen', 'light.hallway'] %}{% set ns.lamp = lamp %}{% endfor %}{{ states(ns.lamp) }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen", "light.old"],
            right=["light.hallway"],
            note="The last item set is the one the namespace holds after the loop (rendered, 2026.11.3: looks up light.hallway).",
        ),
    ),
    Construct(
        "the_first_batch_of_a_list",
        Family.RESOLUTION,
        "{{ expand(['light.kitchen', 'light.hallway'] | batch(1) | first) | list }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="The first batch of one holds the first item alone (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "the_first_item_of_the_first_batch",
        Family.RESOLUTION,
        "{{ states((['light.kitchen'] | batch(1) | first) | first) }}",
        entities=right(
            "light.kitchen",
            note="A batch is a list of items; the first of the first is light.kitchen (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "the_first_item_of_the_first_slice",
        Family.RESOLUTION,
        "{{ states((['light.kitchen'] | slice(1) | first) | first) }}",
        entities=right(
            "light.kitchen",
            note="A slice is a list of items; the first of the first is light.kitchen (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "the_first_item_of_a_flattened_list",
        Family.RESOLUTION,
        "{{ states([['light.kitchen']] | flatten | first) }}",
        entities=right(
            "light.kitchen",
            note="`flatten` takes the items out of the inner list (`flatten`, extensions/collection.py; rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
)


# Dead branches: what the template can never reach.
DEAD_BRANCH_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_lookup_under_if_false",
        Family.DEAD_BRANCH,
        "{% if false %}{{ states('light.kitchen') }}{% endif %}on",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Never rendered (rendered, 2026.11.3: nothing looked up). Plan 5.5: constant-folded dead branches.",
        ),
    ),
    Construct(
        "a_state_check_under_if_false",
        Family.DEAD_BRANCH,
        "{% if false %}{{ is_state('light.kitchen', 'dimmed') }}{% endif %}{{ true }}",
        entities=false_positive(
            today=["light.kitchen"], right=[], note="Never rendered. Plan 5.5."
        ),
        states=false_positive(
            today=[("light.kitchen", "dimmed")],
            right=[],
            note="Never rendered. Plan 5.5.",
        ),
    ),
    Construct(
        "a_lookup_in_the_else_of_if_true",
        Family.DEAD_BRANCH,
        "{% if true %}on{% else %}{{ states('light.kitchen') }}{% endif %}",
        entities=false_positive(
            today=["light.kitchen"], right=[], note="Never rendered. Plan 5.5."
        ),
    ),
    Construct(
        "a_lookup_in_a_ternary_on_zero",
        Family.DEAD_BRANCH,
        "{{ states('light.kitchen') if 0 else 'off' }}",
        entities=false_positive(
            today=["light.kitchen"], right=[], note="Never rendered. Plan 5.5."
        ),
    ),
    Construct(
        "a_lookup_under_a_constant_comparison",
        Family.DEAD_BRANCH,
        "{% if 1 == 2 %}{{ states('light.kitchen') }}{% endif %}on",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Never rendered; Jinja's optimizer folds the test to false. Plan 5.5.",
        ),
    ),
    Construct(
        "a_lookup_in_a_loop_over_an_empty_list",
        Family.DEAD_BRANCH,
        "{% for lamp in [] %}{{ states('light.kitchen') }}{% endfor %}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="A loop over nothing never runs its body (rendered, 2026.11.3: nothing looked up).",
        ),
    ),
    Construct(
        "a_lookup_in_the_else_of_a_loop_that_runs",
        Family.DEAD_BRANCH,
        "{% for lamp in ['light.kitchen'] %}{{ states(lamp) }}{% else %}{{ states('light.hallway') }}{% endfor %}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.kitchen"],
            note="The `else` of a loop runs only when the loop goes over nothing (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_lookup_in_the_else_of_a_loop_over_an_empty_list",
        Family.DEAD_BRANCH,
        "{% for lamp in [] %}{{ states(lamp) }}{% else %}{{ states('light.hallway') }}{% endfor %}",
        entities=right(
            "light.hallway",
            note="The `else` runs instead of the body (rendered, 2026.11.3: looks up light.hallway).",
        ),
    ),
    Construct(
        "a_lookup_under_a_live_test",
        Family.DEAD_BRANCH,
        "{% if evening %}{{ states('light.kitchen') }}{% endif %}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_label_lookup_under_if_false",
        Family.DEAD_BRANCH,
        "{% if false %}{{ label_entities('outdoor') }}{% endif %}",
        labels=false_positive(
            today=["outdoor"],
            right=[],
            note="The branch never runs. The label reader goes by the tokens, and does not see the branch around them.",
        ),
    ),
)


# Names of the template's or the configuration's own: not Home Assistant's
# lookups.
SHADOWING_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_shadowed_by_the_configuration_called",
        Family.SHADOWING,
        "{{ states('light.kitchen') }}",
        shadowed=frozenset(["states"]),
        entities=right(
            "light.kitchen",
            note="Handed to a call of the configuration's own, like a macro argument.",
        ),
    ),
    Construct(
        "states_shadowed_by_the_configuration_as_an_object",
        Family.SHADOWING,
        "{{ states.light.kitchen.state }}",
        shadowed=frozenset(["states"]),
    ),
    Construct(
        "states_shadowed_by_a_variable_of_the_configuration",
        Family.SHADOWING,
        {
            "variables": {"states": {}},
            "actions": [{"wait_template": "{{ states.light.kitchen.state == 'on' }}"}],
        },
    ),
    Construct(
        "states_shadowed_by_a_set_hides_no_filter",
        Family.SHADOWING,
        "{% set states = 1 %}{{ 'light.kitchen' | states }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "is_state_shadowed_by_a_macro",
        Family.SHADOWING,
        "{% macro is_state(a, b) %}{% endmacro %}{{ is_state('light.kitchen', 'on') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "is_state_shadowed_by_a_macro_hides_no_test",
        Family.SHADOWING,
        "{% macro is_state(a, b) %}{% endmacro %}{{ 'light.kitchen' is is_state('on') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "state_attr_shadowed_by_the_configuration",
        Family.SHADOWING,
        "{{ state_attr('light.kitchen', 'brightness') }}",
        shadowed=frozenset(["state_attr"]),
        entities=right("light.kitchen"),
    ),
    Construct(
        "area_entities_shadowed_by_a_macro",
        Family.SHADOWING,
        "{% macro area_entities(a) %}{% endmacro %}{{ area_entities('kitchen') }}",
    ),
    Construct(
        "device_attr_shadowed_by_the_configuration",
        Family.SHADOWING,
        "{{ device_attr('0123456789abcdef0123456789abcdef', 'name') }}",
        shadowed=frozenset(["device_attr"]),
    ),
    Construct(
        "states_named_by_a_macro_parameter_outside_the_macro",
        Family.SHADOWING,
        "{% macro lamp(states) %}{% endmacro %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="A parameter is the macro's own; outside it, `states` is Home Assistant's (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "states_named_by_a_macro_parameter_inside_the_macro",
        Family.SHADOWING,
        "{% macro lamp(states) %}{{ states.light.kitchen.state }}{% endmacro %}{{ lamp(1) }}",
    ),
    Construct(
        "states_named_by_an_import",
        Family.SHADOWING,
        "{% import 'lamps.jinja' as states %}{{ states.light.kitchen.state }}",
    ),
    Construct(
        "states_named_by_a_loop_after_the_loop",
        Family.SHADOWING,
        "{% for states in [1] %}{% endfor %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_named_by_a_loop_inside_the_loop",
        Family.SHADOWING,
        "{% for states in [1] %}{{ states.light.kitchen.state }}{% endfor %}",
    ),
    Construct(
        "states_named_by_a_with_after_it",
        Family.SHADOWING,
        "{% with states = 1 %}{% endwith %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_set_in_a_loop_after_the_loop",
        Family.SHADOWING,
        "{% for lamp in [1] %}{% set states = 1 %}{% endfor %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="A `set` in a loop holds in the loop only (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "states_set_in_a_macro_outside_it",
        Family.SHADOWING,
        "{% macro lamp() %}{% set states = 1 %}{% endmacro %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_set_in_a_filter_block_after_it",
        Family.SHADOWING,
        "{% filter upper %}{% set states = 1 %}{% endfilter %}{{ states.light.kitchen.state }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="rendered, 2026.11.3: looks up light.kitchen.",
        ),
    ),
    Construct(
        "states_used_before_a_set_at_the_top",
        Family.SHADOWING,
        "{{ states.light.kitchen.state }}{% set states = 1 %}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="A `set` holds from where it is given on (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "states_set_after_a_macro_that_reads_it",
        Family.SHADOWING,
        "{% macro lamp() %}{{ states.light.kitchen.state }}{% endmacro %}{% set states = {'light': {'kitchen': {'state': 'on'}}} %}{{ lamp() }}",
    ),
    Construct(
        "trigger_in_the_variables_of_an_automation",
        Family.SHADOWING,
        {
            "variables": {"trigger": {}},
            "actions": [{"wait_template": "{{ trigger.id == 'motion' }}"}],
        },
        trigger_ids=right(
            "motion",
            note="Automation variables never override what the run is handed, `trigger` included (`ScriptVariables.async_render`, helpers/script_variables.py).",
        ),
    ),
    Construct(
        "trigger_set_in_the_template",
        Family.SHADOWING,
        "{% set trigger = {'id': 'x'} %}{{ trigger.id == 'motion' }}",
    ),
    Construct(
        "context_shadowed_by_the_configuration",
        Family.SHADOWING,
        "{{ context.user_id == 'abc123' }}",
        shadowed=frozenset(["context"]),
    ),
    Construct(
        "a_macro_named_like_a_lookup_in_a_with",
        Family.SHADOWING,
        "{% with %}{% macro states(x) %}{% endmacro %}{% endwith %}{{ states('light.kitchen') }}",
        entities=right(
            "light.kitchen",
            note="The macro holds in the `with` only; after it, `states` is Home Assistant's (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
    Construct(
        "a_method_named_like_a_label_lookup",
        Family.SHADOWING,
        "{{ helper.label_entities('outdoor') }}",
    ),
    Construct(
        "a_lookup_by_a_name_shadowed_under_an_if",
        Family.SHADOWING,
        "{% if flag %}{% set states = replacement %}{% endif %}{{ states('light.kitchen') }}",
        entities=right(
            "light.kitchen",
            note="Where `flag` is false, `states` is Home Assistant's (rendered, 2026.11.3: looks up light.kitchen).",
        ),
    ),
)


# Case: a state lookup tries the entity ID in lower case too, nothing else
# does.
CASE_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_mixed_case_state_lookup",
        Family.CASE,
        "{{ states('Light.Kitchen') }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "an_upper_case_state_lookup",
        Family.CASE,
        "{{ states('SENSOR.OUTDOOR_TEMPERATURE') }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "a_mixed_case_object_id_on_the_states_object",
        Family.CASE,
        "{{ states.light.Kitchen.state }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "a_mixed_case_domain_on_the_states_object",
        Family.CASE,
        "{{ states.Light.kitchen.state }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="`AllStates.__getattr__` raises on an invalid domain name (rendered, 2026.11.3: TemplateError).",
        ),
    ),
    Construct(
        "a_mixed_case_registry_lookup",
        Family.CASE,
        "{{ device_id('Light.Kitchen') }}",
        entities=right(
            note=f"`device_id` takes an entity ID or a device name, and the entity registry does not lower case: as an entity ID this finds nothing, ever. It is read under `lookups`, with both kinds it may be ({_RULED})."
        ),
        lookups=miss(
            today=[],
            right=[("Light.Kitchen", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "a_mixed_case_name_of_the_lookup",
        Family.CASE,
        "{{ STATES('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Jinja names are case sensitive: `STATES` is undefined (rendered, 2026.11.3: UndefinedError). The pattern ignores case.",
        ),
    ),
    Construct(
        "a_mixed_case_bare_output",
        Family.CASE,
        "{{ 'Light.Kitchen' }}",
    ),
)


# Attribute pairs: an entity and the attribute read of it.
ATTRIBUTE_PAIR_ROWS: tuple[Construct, ...] = (
    Construct(
        "an_attribute_subscripted",
        Family.ATTRIBUTE_PAIR,
        "{{ states.light.kitchen.attributes['color_temp'] }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "color_temp")),
    ),
    Construct(
        "an_attribute_with_get",
        Family.ATTRIBUTE_PAIR,
        "{{ states.light.kitchen.attributes.get('brightness', 0) }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "a_method_on_the_attributes",
        Family.ATTRIBUTE_PAIR,
        "{{ states.light.kitchen.attributes.items() | list }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "an_attribute_with_capitals",
        Family.ATTRIBUTE_PAIR,
        "{{ state_attr('light.kitchen', 'Brightness') }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "Brightness")),
    ),
    Construct(
        "an_attribute_from_a_name",
        Family.ATTRIBUTE_PAIR,
        "{{ state_attr('light.kitchen', attribute) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "an_attribute_built_from_pieces",
        Family.ATTRIBUTE_PAIR,
        "{{ state_attr('light.kitchen', 'color_' ~ 'temp') }}",
        entities=right("light.kitchen"),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "color_temp")],
            note="Two constants fold into one at render time.",
        ),
    ),
    Construct(
        "an_attribute_tested_for_none",
        Family.ATTRIBUTE_PAIR,
        "{{ state_attr('light.kitchen', 'brightness') is none }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "brightness")),
    ),
    Construct(
        "an_attribute_on_a_subscripted_state",
        Family.ATTRIBUTE_PAIR,
        "{{ states['light.kitchen'].attributes.brightness }}",
        entities=right("light.kitchen"),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="Rendered, 2026.11.3: reads the attribute. The reader only reads `states.domain.object_id.attributes`.",
        ),
    ),
    Construct(
        "an_attribute_of_the_trigger_state",
        Family.ATTRIBUTE_PAIR,
        "{{ trigger.to_state.attributes.brightness }}",
    ),
    Construct(
        "state_attr_with_one_argument",
        Family.ATTRIBUTE_PAIR,
        "{{ state_attr('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Python stops the call before it looks anything up: `state_attr` takes two (helpers/template/extensions/state.py).",
        ),
    ),
)


# State pairs: an entity and the state it is compared with.
STATE_PAIR_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_equal_to_a_literal",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') == 'on' }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "a_literal_equal_to_states",
        Family.STATE_PAIR,
        "{{ 'on' == states('light.kitchen') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "states_not_equal_to_a_literal",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') != 'unavailable' }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", 'unavailable (not one of "unavailable")')),
    ),
    Construct(
        "states_in_a_list",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') in ['on', 'off'] }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'off (one of "off", "on")'),
            ("light.kitchen", 'on (one of "off", "on")'),
        ),
    ),
    Construct(
        "states_not_in_a_list",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') not in ['unavailable', 'unknown'] }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'unavailable (not one of "unavailable", "unknown")'),
            ("light.kitchen", 'unknown (not one of "unavailable", "unknown")'),
        ),
    ),
    Construct(
        "states_in_a_tuple",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') in ('on', 'off') }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'off (one of "off", "on")'),
            ("light.kitchen", 'on (one of "off", "on")'),
        ),
    ),
    Construct(
        "states_object_state_equal_to_a_literal",
        Family.STATE_PAIR,
        "{{ states.light.kitchen.state == 'on' }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "subscripted_state_equal_to_a_literal",
        Family.STATE_PAIR,
        "{{ states['light.kitchen'].state == 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The reader only reads `states('x')` and `states.domain.object_id.state`.",
        ),
    ),
    Construct(
        "states_equal_to_a_grouped_literal",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') == ('on') }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Parentheses around one literal only group it.",
        ),
    ),
    Construct(
        "states_in_a_chained_comparison",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') == 'on' == evening }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="Jinja chains comparisons like Python: this is `states(...) == 'on' and 'on' == evening` (rendered, 2026.11.3).",
        ),
    ),
    Construct(
        "states_filtered_before_the_comparison",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') | lower == 'on' }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "states_compared_with_a_number",
        Family.STATE_PAIR,
        "{{ states('sensor.outdoor_temperature') | float > 20 }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "states_compared_with_a_built_literal",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') == 'o' ~ suffix }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "states_through_a_default_compared",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') | default('off') == 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="`default` hands on what it is handed unless that is undefined (`do_default`, jinja2/filters.py), and `AllStates.__call__` (helpers/template/states.py) always gives text: what is compared is the state. The state reader reads nothing between the lookup and the comparison.",
        ),
    ),
    Construct(
        "states_as_a_filter_compared",
        Family.STATE_PAIR,
        "{{ 'light.kitchen' | states == 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The `states` filter is `AllStates.__call__` (`StateExtension`, extensions/state.py), and a filter binds tighter than `==`. The state reader only reads `states(...)` called.",
        ),
    ),
    Construct(
        "a_state_given_a_name_and_compared",
        Family.STATE_PAIR,
        "{% set lamp_state = states('light.kitchen') %}{{ lamp_state == 'on' }}",
        entities=right("light.kitchen"),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The name holds the state, and that is compared. The state reader reads the lookup and the comparison only when they are written together.",
        ),
    ),
    Construct(
        "a_state_object_given_a_name",
        Family.STATE_PAIR,
        "{% set lamp = states.light.kitchen %}{{ lamp.state == 'on' and lamp.attributes.brightness > 100 }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="`states.light.kitchen` looks the entity up (`DomainStates.__getattr__`, helpers/template/states.py); the entity reader only reads it with a member after it.",
        ),
        attributes=miss(
            today=[],
            right=[("light.kitchen", "brightness")],
            note="The name holds the state object of light.kitchen (`DomainStates.__getattr__`, helpers/template/states.py). The attribute reader reads `states.domain.object_id.attributes` written out only.",
        ),
        states=miss(
            today=[],
            right=[("light.kitchen", "on")],
            note="The name holds the state object of light.kitchen. The state reader reads `states.domain.object_id.state` written out only.",
        ),
    ),
    Construct(
        "states_compared_under_a_not",
        Family.STATE_PAIR,
        "{% if not states('light.kitchen') == 'on' %}off{% endif %}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'on (not one of "on")'),
            note="`not` is looser than `==` in Jinja (`parse_not` above `parse_compare`): the state is held to not be `on`.",
        ),
    ),
    Construct(
        "a_negation_compared_once_more",
        Family.STATE_PAIR,
        "{{ (not is_state('light.kitchen', 'on')) == false }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", "on"),
            note="Compared with `false`, the `not` is turned back: this holds the state to be `on`.",
        ),
    ),
    Construct(
        "states_compared_under_a_not_around_an_and",
        Family.STATE_PAIR,
        "{{ not (true and states('light.kitchen') == 'none') }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'none (not one of "none")'),
            note="`not (a and b)` is `not a or not b`: the `not` turns around each side of the `and`, so the state is held to not be `none`. Renders true for a light that is `off`.",
        ),
    ),
    Construct(
        "states_in_a_list_under_a_not_around_an_or",
        Family.STATE_PAIR,
        "{{ not (is_state('light.kitchen', 'on') or states('light.kitchen') in ['none', '']) }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'on (not one of "on")'),
            ("light.kitchen", ' (not one of "", "none")'),
            ("light.kitchen", 'none (not one of "", "none")'),
            note="`not (a or b)` is `not a and not b`: both sides are turned around.",
        ),
    ),
    Construct(
        "states_compared_in_a_branch_under_a_not",
        Family.STATE_PAIR,
        "{{ not (is_state('light.kitchen', 'none') if evening else false) }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'none (not one of "none")'),
            note="A `not` around a ternary turns around the branch it takes, never the test that picks it.",
        ),
    ),
    Construct(
        "states_compared_in_the_test_of_a_ternary_under_a_not",
        Family.STATE_PAIR,
        "{{ not (evening if is_state('light.kitchen', 'none') else false) }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", "none"),
            note="The test only picks a branch: the `not` turns around what that branch is, not the test.",
        ),
    ),
    Construct(
        "a_state_object_state_through_a_default",
        Family.STATE_PAIR,
        "{{ states.light.kitchen.state | default('off') == 'off' }}",
        entities=right("light.kitchen"),
        states=right(
            note="For an entity that is not there, `DomainStates.__getattr__` (helpers/template/states.py) gives `None`, its `.state` is undefined, and `do_default` (jinja2/filters.py) replaces it: what is compared may be the default, not the state."
        ),
    ),
    Construct(
        "states_through_a_default_that_replaces_false",
        Family.STATE_PAIR,
        "{{ states('light.kitchen') | default('off', true) == 'on' }}",
        entities=right("light.kitchen"),
        states=right(
            note="With `boolean` true, `do_default` (jinja2/filters.py) replaces an empty state too: what is compared may be the default, not the state."
        ),
    ),
    Construct(
        "states_rounded_compared_with_a_literal",
        Family.STATE_PAIR,
        "{{ states('sensor.outdoor_temperature', rounded=True) == '20' }}",
        entities=right("sensor.outdoor_temperature"),
        states=right(
            note=f"Compared with the state formatted for display, not the state: no state pair ({_RULED})."
        ),
    ),
    Construct(
        "states_compared_in_an_if_block",
        Family.STATE_PAIR,
        "{% if states('light.kitchen') == 'on' %}on{% endif %}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "is_state_with_a_list",
        Family.STATE_PAIR,
        "{{ is_state('light.kitchen', ['on', 'off']) }}",
        entities=right("light.kitchen"),
        states=right(
            ("light.kitchen", 'off (one of "off", "on")'),
            ("light.kitchen", 'on (one of "off", "on")'),
        ),
    ),
    Construct(
        "is_state_with_a_tuple",
        Family.STATE_PAIR,
        "{{ is_state('light.kitchen', ('on', 'off')) }}",
        entities=right("light.kitchen"),
        states=right(
            note="Core only looks inside a list (`StateExtension.is_state`): a tuple never matches."
        ),
    ),
    Construct(
        "is_state_negated",
        Family.STATE_PAIR,
        "{{ not is_state('light.kitchen', 'on') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", 'on (not one of "on")')),
    ),
    Construct(
        "is_state_twice_in_two_cases",
        Family.STATE_PAIR,
        "{{ is_state('light.kitchen', 'on') or is_state('light.kitchen', 'On') }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "On"), ("light.kitchen", "on")),
    ),
    Construct(
        "is_state_with_a_name",
        Family.STATE_PAIR,
        "{{ is_state('light.kitchen', wanted) }}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "is_state_with_a_trailing_comma",
        Family.STATE_PAIR,
        "{{ is_state('light.kitchen', 'on', ) }}",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "the_trigger_state_compared",
        Family.STATE_PAIR,
        "{{ trigger.to_state.state == 'on' }}",
    ),
)


# No entity ID at all: a literal a single-entity lookup can never find.
NOT_AN_ENTITY_ID_ROWS: tuple[Construct, ...] = (
    Construct(
        "states_of_an_attribute_path",
        Family.NOT_AN_ENTITY_ID,
        "{{ states('cover.garage_door.current_position') }}",
        not_entity_ids=right("cover.garage_door.current_position"),
    ),
    Construct(
        "is_state_of_a_domain",
        Family.NOT_AN_ENTITY_ID,
        "{{ is_state('light', 'on') }}",
        not_entity_ids=right("light"),
    ),
    Construct(
        "states_of_comma_separated_entity_ids",
        Family.NOT_AN_ENTITY_ID,
        "{{ states('light.kitchen,light.hallway') }}",
        not_entity_ids=right("light.kitchen,light.hallway"),
    ),
    Construct(
        "expand_of_comma_separated_entity_ids",
        Family.NOT_AN_ENTITY_ID,
        "{{ expand('light.kitchen, light.hallway') | list }}",
        not_entity_ids=miss(
            today=[],
            right=["light.kitchen, light.hallway"],
            note="`expand` does not split text on commas (`StateExtension.expand`; rendered, 2026.11.3: finds nothing). The reader leaves `expand` and `closest` out, since they take groups too.",
        ),
    ),
    Construct(
        "states_of_a_padded_entity_id",
        Family.NOT_AN_ENTITY_ID,
        "{{ states(' sensor.outdoor_temperature ') }}",
        not_entity_ids=right(" sensor.outdoor_temperature "),
    ),
    Construct(
        "states_of_a_pattern",
        Family.NOT_AN_ENTITY_ID,
        "{{ states('light.*') }}",
        not_entity_ids=right(
            note=f"Never finds anything (rendered, 2026.11.3), but the reader lets a pattern go on purpose (`is_not_an_entity_id`). Let go, as today; a candidate for plan 5.6 ({_RULED})."
        ),
    ),
    Construct(
        "states_of_nothing",
        Family.NOT_AN_ENTITY_ID,
        "{{ states('') }}",
        not_entity_ids=right(
            note=f"Never finds anything, but the reader lets an empty one go on purpose: left by an editor halfway. Let go, as today; a candidate for plan 5.6 ({_RULED})."
        ),
    ),
    Construct(
        "states_of_an_attribute_path_by_keyword",
        Family.NOT_AN_ENTITY_ID,
        "{{ states(entity_id='cover.garage_door.position') }}",
        not_entity_ids=right("cover.garage_door.position"),
    ),
    Construct(
        "states_of_an_attribute_path_as_a_filter",
        Family.NOT_AN_ENTITY_ID,
        "{{ 'cover.garage_door.position' | states }}",
        not_entity_ids=right("cover.garage_door.position"),
    ),
    Construct(
        "states_of_a_non_ascii_entity_id",
        Family.NOT_AN_ENTITY_ID,
        "{{ states('sensor.température') }}",
        not_entity_ids=right("sensor.température"),
    ),
    Construct(
        "a_device_lookup_of_an_attribute_path",
        Family.NOT_AN_ENTITY_ID,
        "{{ device_id('cover.garage_door.position') }}",
        lookups=miss(
            today=[],
            right=[("cover.garage_door.position", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
)


# Devices: a device ID handed to a device lookup.
DEVICE_ROWS: tuple[Construct, ...] = (
    Construct(
        "device_attr_of_a_device",
        Family.DEVICE,
        "{{ device_attr('0123456789abcdef0123456789abcdef', 'name') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_name_of_a_device",
        Family.DEVICE,
        "{{ device_name('0123456789abcdef0123456789abcdef') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID, entity ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "is_device_attr_of_a_device",
        Family.DEVICE,
        "{{ is_device_attr('0123456789abcdef0123456789abcdef', 'manufacturer', 'Acme') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_entities_of_a_device",
        Family.DEVICE,
        "{{ device_entities('0123456789abcdef0123456789abcdef') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
    ),
    Construct(
        "device_entities_as_a_filter",
        Family.DEVICE,
        "{{ '0123456789abcdef0123456789abcdef' | device_entities }}",
        devices=right("0123456789abcdef0123456789abcdef"),
    ),
    Construct(
        "device_attr_as_a_filter",
        Family.DEVICE,
        "{{ '0123456789abcdef0123456789abcdef' | device_attr('name') }}",
        devices=right("0123456789abcdef0123456789abcdef"),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_id_of_a_device_name",
        Family.DEVICE,
        "{{ device_id('Kitchen lamp') }}",
        devices=right(
            note="`device_id` takes an entity ID or a device name, never a device ID."
        ),
        lookups=miss(
            today=[],
            right=[("Kitchen lamp", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_id_handed_a_device_id",
        Family.DEVICE,
        "{{ device_id('0123456789abcdef0123456789abcdef') }}",
        devices=right(
            note="`device_id` takes an entity ID or a device name: this looks for a device named like the ID."
        ),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_attr_of_a_looked_up_device",
        Family.DEVICE,
        "{{ device_attr(device_id('light.kitchen'), 'name') }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "entity ID, device name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_name_of_something_not_shaped_like_a_device",
        Family.DEVICE,
        "{{ device_name('01JABCDEFGHJKMNPQRSTVWXYZ0') }}",
        lookups=miss(
            today=[],
            right=[("01JABCDEFGHJKMNPQRSTVWXYZ0", "device ID, entity ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "area_devices_of_an_area",
        Family.DEVICE,
        "{{ area_devices('kitchen') }}",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "device_ids_in_a_list_looped_over",
        Family.DEVICE,
        "{% for device in ['0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'] %}{{ device_attr(device, 'name') }}{% endfor %}",
        devices=miss(
            today=[],
            right=[
                "0123456789abcdef0123456789abcdef",
                "fedcba9876543210fedcba9876543210",
            ],
            note="The loop name stands for each literal; the device reader only reads one written in the call.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("0123456789abcdef0123456789abcdef", "device ID"),
                ("fedcba9876543210fedcba9876543210", "device ID"),
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_id_set_and_looked_up",
        Family.DEVICE,
        "{% set lamp = '0123456789abcdef0123456789abcdef' %}{{ device_attr(lamp, 'name') }}",
        devices=miss(
            today=[],
            right=["0123456789abcdef0123456789abcdef"],
            note="Plan 5.5's single-assignment names, for devices.",
        ),
        lookups=miss(
            today=[],
            right=[("0123456789abcdef0123456789abcdef", "device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "device_attr_of_something_not_shaped_like_a_device",
        Family.DEVICE,
        "{{ device_attr('Kitchen lamp', 'name') }}",
        devices=miss(
            today=[],
            right=["Kitchen lamp"],
            note="Without a dot, `DeviceExtension.device_attr` takes the value as a device ID and as nothing else, like `device_entities` does: this looks up a device by that ID, never one by that name. The device reader only reads a literal shaped like a device ID here.",
        ),
        lookups=miss(
            today=[], right=[("Kitchen lamp", "device ID")], note=_NO_READER_BY_KIND
        ),
    ),
    Construct(
        "area_name_of_a_device",
        Family.DEVICE,
        "{{ area_name('0123456789abcdef0123456789abcdef') }}",
        devices=miss(
            today=[],
            right=["0123456789abcdef0123456789abcdef"],
            note="`AreaExtension.area_name` tries an area ID, an entity ID, then a device ID, and a value shaped like a device ID is one. The device reader only reads the device functions.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("0123456789abcdef0123456789abcdef", "area ID, entity ID, device ID")
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "labels_of_a_device",
        Family.DEVICE,
        "{{ labels('0123456789abcdef0123456789abcdef') }}",
        devices=miss(
            today=[],
            right=["0123456789abcdef0123456789abcdef"],
            note="`LabelExtension.labels` tries an entity ID, a device ID, then an area ID, and a value shaped like a device ID is one. The device reader only reads the device functions.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("0123456789abcdef0123456789abcdef", "entity ID, device ID, area ID")
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
)


# Areas, floors and labels: what a registry lookup is handed, as written.
REGISTRY_LOOKUP_ROWS: tuple[Construct, ...] = (
    Construct(
        "area_entities_of_an_area",
        Family.REGISTRY_LOOKUP,
        "{{ area_entities('kitchen') }}",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_entities_as_a_filter",
        Family.REGISTRY_LOOKUP,
        "{{ 'kitchen' | area_entities }}",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_devices_as_a_filter",
        Family.REGISTRY_LOOKUP,
        "{{ 'kitchen' | area_devices }}",
        areas=right("kitchen"),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_entities_of_a_name",
        Family.REGISTRY_LOOKUP,
        "{{ area_entities('Living room') }}",
        areas=right("Living room"),
        lookups=miss(
            today=[],
            right=[("Living room", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_entities_of_nothing",
        Family.REGISTRY_LOOKUP,
        "{{ area_entities('') }}",
        areas=right(""),
        lookups=miss(
            today=[],
            right=[("", "area ID, area name, area alias")],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_entities_of_a_looked_up_area",
        Family.REGISTRY_LOOKUP,
        "{{ area_entities(area_id('light.kitchen')) }}",
        entities=right("light.kitchen"),
        lookups=miss(
            today=[],
            right=[("light.kitchen", "area name, area alias, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "area_name_of_an_area",
        Family.REGISTRY_LOOKUP,
        "{{ area_name('kitchen') }}",
        areas=miss(
            today=[],
            right=["kitchen"],
            note="Plan 5.5: `area_name('id')`. Takes an area ID first (`AreaExtension.area_name`).",
        ),
        lookups=miss(
            today=[],
            right=[("kitchen", "area ID, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "area_id_of_an_area_name",
        Family.REGISTRY_LOOKUP,
        "{{ area_id('Kitchen') }}",
        areas=miss(
            today=[],
            right=["Kitchen"],
            note="Takes an area name or alias first (`resolve_area_id`). Not on plan 5.5's list.",
        ),
        lookups=miss(
            today=[],
            right=[("Kitchen", "area name, area alias, entity ID, device ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "floor_areas_of_a_floor",
        Family.REGISTRY_LOOKUP,
        "{{ floor_areas('upstairs') }}",
        floors=right("upstairs"),
        lookups=miss(
            today=[],
            right=[
                (
                    "upstairs",
                    "floor ID, floor name, floor alias",
                )
            ],
            note=_FLOOR_MEMBERS,
        ),
    ),
    Construct(
        "floor_entities_of_a_floor",
        Family.REGISTRY_LOOKUP,
        "{{ floor_entities('upstairs') }}",
        floors=right("upstairs"),
        lookups=miss(
            today=[],
            right=[
                (
                    "upstairs",
                    "floor ID, floor name, floor alias",
                )
            ],
            note=_FLOOR_MEMBERS,
        ),
    ),
    Construct(
        "floor_entities_as_a_filter",
        Family.REGISTRY_LOOKUP,
        "{{ 'upstairs' | floor_entities }}",
        floors=right("upstairs"),
        lookups=miss(
            today=[],
            right=[
                (
                    "upstairs",
                    "floor ID, floor name, floor alias",
                )
            ],
            note=_FLOOR_MEMBERS,
        ),
    ),
    Construct(
        "floor_entities_of_a_number",
        Family.REGISTRY_LOOKUP,
        "{{ floor_entities('1') }}",
        floors=right("1"),
        lookups=miss(
            today=[],
            right=[
                (
                    "1",
                    "floor ID, floor name, floor alias",
                )
            ],
            note=_FLOOR_MEMBERS,
        ),
    ),
    Construct(
        "floor_name_of_a_floor",
        Family.REGISTRY_LOOKUP,
        "{{ floor_name('upstairs') }}",
        floors=miss(
            today=[],
            right=["upstairs"],
            note=f"Takes a floor ID, and failing that what `area_id` takes, to give the name of that area's floor (`FloorExtension.floor_name`): an area's name as well, which looks no different from a floor ID. Like `floor_id`, nobody can tell which registry it names, so it is wrong only when no floor and no area has it ({_RULED}). The floor repairs read it apart from `floor_areas` (`floors_or_areas`), and resolve it against both registries.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("upstairs", "floor ID, area name, area alias, entity ID, device ID")
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "floor_id_of_a_name",
        Family.REGISTRY_LOOKUP,
        "{{ floor_id('Upstairs') }}",
        floors=miss(
            today=[],
            right=["Upstairs"],
            note=f"Takes a floor name or alias, and failing that what `area_id` takes (`FloorExtension.floor_id`): an area's name as well, which looks no different from a floor's. People hand it an area to get its floor (corpus: `floor-areas-match-pattern-is-state`). Unlike `area_id`, whose other kinds have a shape of their own, nobody can tell which registry it names, so it is wrong only when no floor and no area has it ({_RULED}). The floor repairs read it apart from `floor_areas` (`floors_or_areas`), and resolve it against both registries.",
        ),
        lookups=miss(
            today=[],
            right=[
                (
                    "Upstairs",
                    "floor name, floor alias, area name, area alias, entity ID, device ID",
                )
            ],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "label_entities_of_a_label",
        Family.REGISTRY_LOOKUP,
        "{{ label_entities('outdoor') }}",
        labels=right("outdoor"),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "label_areas_of_a_label",
        Family.REGISTRY_LOOKUP,
        "{{ label_areas('outdoor') }}",
        labels=right("outdoor"),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "label_devices_as_a_filter",
        Family.REGISTRY_LOOKUP,
        "{{ 'outdoor' | label_devices }}",
        labels=right("outdoor"),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "label_id_of_a_name",
        Family.REGISTRY_LOOKUP,
        "{{ label_id('Outdoor') }}",
        labels=miss(
            today=[],
            right=["Outdoor"],
            note="Plan 5.5: `label_id`. Takes a label name (`LabelExtension.label_id`).",
        ),
        lookups=miss(
            today=[], right=[("Outdoor", "label name")], note=_NO_READER_BY_KIND
        ),
    ),
    Construct(
        "label_name_of_a_label",
        Family.REGISTRY_LOOKUP,
        "{{ label_name('outdoor') }}",
        labels=miss(
            today=[],
            right=["outdoor"],
            note="Plan 5.5: `label_name`. Takes a label ID.",
        ),
        lookups=miss(
            today=[], right=[("outdoor", "label ID")], note=_NO_READER_BY_KIND
        ),
    ),
    Construct(
        "label_description_of_a_label",
        Family.REGISTRY_LOOKUP,
        "{{ label_description('outdoor') }}",
        labels=miss(
            today=[],
            right=["outdoor"],
            note="Takes a label ID, like `label_name`. Not on plan 5.5's list.",
        ),
        lookups=miss(
            today=[], right=[("outdoor", "label ID")], note=_NO_READER_BY_KIND
        ),
    ),
    Construct(
        "labels_of_something_not_an_entity",
        Family.REGISTRY_LOOKUP,
        "{{ labels('kitchen') }}",
        areas=miss(
            today=[],
            right=["kitchen"],
            note=f"`labels` looks up an entity, a device or an area by ID, in that order (`LabelExtension.labels`), and is wrong only when none has it ({_RULED}). An entity or device ID has a shape of its own and is left to those readers; what is left can only be an area, so the area reader reads it.",
        ),
        lookups=miss(
            today=[],
            right=[("kitchen", "entity ID, device ID, area ID")],
            note=_NO_READER_BY_KIND,
        ),
    ),
    Construct(
        "a_registry_lookup_with_a_dotted_filter_name",
        Family.REGISTRY_LOOKUP,
        "{{ 'kitchen' | area_entities.x }}",
    ),
    Construct(
        "a_registry_lookup_used_as_a_test",
        Family.REGISTRY_LOOKUP,
        "{{ 'kitchen' is area_entities }}",
    ),
    Construct(
        "area_entities_of_areas_looped_over",
        Family.REGISTRY_LOOKUP,
        "{% for area in ['kitchen', 'hallway'] %}{{ area_entities(area) | count }}{% endfor %}",
        areas=miss(
            today=[],
            right=["hallway", "kitchen"],
            note="The loop name stands for each literal; the area reader only reads one written in the call.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("hallway", "area ID, area name, area alias"),
                ("kitchen", "area ID, area name, area alias"),
            ],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "area_entities_mapped_over_areas",
        Family.REGISTRY_LOOKUP,
        "{{ ['kitchen', 'hallway'] | map('area_entities') | sum(start=[]) }}",
        areas=miss(
            today=[],
            right=["hallway", "kitchen"],
            note="`map` runs the lookup on each item; the area reader only reads a call or a filter written out.",
        ),
        lookups=miss(
            today=[],
            right=[
                ("hallway", "area ID, area name, area alias"),
                ("kitchen", "area ID, area name, area alias"),
            ],
            note=_AREA_MEMBERS,
        ),
    ),
    Construct(
        "floor_areas_of_a_macro_argument",
        Family.REGISTRY_LOOKUP,
        "{% macro rooms(floor) %}{{ floor_areas(floor) | join(', ') }}{% endmacro %}{{ rooms('upstairs') }}",
        floors=miss(
            today=[],
            right=["upstairs"],
            note="The macro parameter stands for the literal handed to it; the floor reader only reads one written in the call.",
        ),
        lookups=miss(
            today=[],
            right=[("upstairs", "floor ID, floor name, floor alias")],
            note=_FLOOR_MEMBERS,
        ),
    ),
    Construct(
        "label_entities_of_a_variable_of_the_configuration",
        Family.REGISTRY_LOOKUP,
        {
            "variables": {"label": "outdoor"},
            "actions": [
                {
                    "wait_template": "{{ label_entities(label) | select('is_state', 'on') | list | count > 0 }}"
                }
            ],
        },
        labels=miss(
            today=[],
            right=["outdoor"],
            note="The plain value of a variable, looked up by a template; the label reader only reads a literal in the template.",
        ),
        lookups=miss(
            today=[],
            right=[("outdoor", "label ID, label name")],
            note=_NO_READER_BY_KIND,
        ),
    ),
)


# Config entries and integrations: no old reader read these.
CONFIG_ENTRY_ROWS: tuple[Construct, ...] = (
    Construct(
        "config_entry_attr_of_an_entry",
        Family.CONFIG_ENTRY,
        "{{ config_entry_attr('01JABCDEFGHJKMNPQRSTVWXYZ0', 'title') }}",
        config_entries=miss(
            today=[],
            right=["01JABCDEFGHJKMNPQRSTVWXYZ0"],
            note="Plan 5.5: `config_entry_attr`. Takes a config entry ID.",
        ),
    ),
    Construct(
        "config_entry_attr_as_a_filter",
        Family.CONFIG_ENTRY,
        "{{ '01JABCDEFGHJKMNPQRSTVWXYZ0' | config_entry_attr('state') }}",
        config_entries=miss(
            today=[],
            right=["01JABCDEFGHJKMNPQRSTVWXYZ0"],
            note="Plan 5.5: `config_entry_attr`.",
        ),
    ),
    Construct(
        "integration_entities_of_a_domain",
        Family.CONFIG_ENTRY,
        "{{ integration_entities('hue') }}",
        integrations=miss(
            today=[],
            right=["hue"],
            note="Plan 5.5: `integration_entities`. Takes a config entry title, then a domain (`ConfigEntryExtension.integration_entities`).",
        ),
    ),
    Construct(
        "integration_entities_as_a_filter",
        Family.CONFIG_ENTRY,
        "{{ 'hue' | integration_entities }}",
        integrations=miss(
            today=[], right=["hue"], note="Plan 5.5: `integration_entities`."
        ),
    ),
    Construct(
        "integration_entities_compared",
        Family.CONFIG_ENTRY,
        "{{ integration_entities('hue') | select('eq', 'light.kitchen') | list }}",
        entities=right("light.kitchen"),
        integrations=miss(
            today=[], right=["hue"], note="Plan 5.5: `integration_entities`."
        ),
    ),
    Construct(
        "config_entry_attr_with_keywords",
        Family.CONFIG_ENTRY,
        "{{ config_entry_attr(config_entry_id='01JABCDEFGHJKMNPQRSTVWXYZ0', attr_name='title') }}",
        config_entries=miss(
            today=[],
            right=["01JABCDEFGHJKMNPQRSTVWXYZ0"],
            note="Plan 5.5: `config_entry_attr`. Bound by the names of its parameters (`ConfigEntryExtension.config_entry_attr`).",
        ),
    ),
)


# Trigger IDs: what `trigger.id` is compared with.
TRIGGER_ID_ROWS: tuple[Construct, ...] = (
    Construct(
        "trigger_id_equal_to_a_literal",
        Family.TRIGGER_ID,
        "{{ trigger.id == 'motion' }}",
        trigger_ids=right("motion"),
    ),
    Construct(
        "a_literal_equal_to_trigger_id",
        Family.TRIGGER_ID,
        "{{ 'motion' == trigger.id }}",
        trigger_ids=right("motion"),
    ),
    Construct(
        "trigger_id_in_a_list",
        Family.TRIGGER_ID,
        "{{ trigger.id in ['motion', 'door'] }}",
        trigger_ids=right("door", "motion"),
    ),
    Construct(
        "trigger_id_not_equal_to_a_literal",
        Family.TRIGGER_ID,
        "{{ trigger.id != 'motion' }}",
        trigger_ids=right("motion"),
    ),
    Construct(
        "trigger_id_subscripted",
        Family.TRIGGER_ID,
        "{{ trigger['id'] == 'motion' }}",
        trigger_ids=right("motion"),
    ),
    Construct(
        "trigger_id_in_an_if_block",
        Family.TRIGGER_ID,
        "{% if trigger.id == 'motion' %}on{% endif %}",
        trigger_ids=right("motion"),
    ),
    Construct(
        "the_trigger_of_a_wait",
        Family.TRIGGER_ID,
        "{{ wait.trigger.id == 'motion' }}",
    ),
    Construct(
        "trigger_id_filtered_before_the_comparison",
        Family.TRIGGER_ID,
        "{{ trigger.id | lower == 'motion' }}",
        trigger_ids=right(
            note=f"Compared in lower case: a trigger with ID `Motion` matches too. No trigger ID ({_RULED})."
        ),
    ),
    Construct(
        "trigger_id_with_a_prefix",
        Family.TRIGGER_ID,
        "{{ trigger.id.startswith('door_') }}",
    ),
    Construct(
        "trigger_id_compared_with_a_built_literal",
        Family.TRIGGER_ID,
        "{{ trigger.id == 'door_' ~ side }}",
    ),
    Construct(
        "trigger_idx_compared",
        Family.TRIGGER_ID,
        "{{ trigger.idx == '0' }}",
    ),
    Construct(
        "trigger_id_not_in_a_list",
        Family.TRIGGER_ID,
        "{{ trigger.id not in ['motion', 'door'] }}",
        trigger_ids=right("door", "motion"),
    ),
    Construct(
        "trigger_id_in_an_if_and_an_elif",
        Family.TRIGGER_ID,
        "{% if trigger.id == 'motion' %}on{% elif trigger.id == 'door' %}off{% endif %}",
        trigger_ids=right("door", "motion"),
    ),
    Construct(
        "trigger_id_tested_with_eq",
        Family.TRIGGER_ID,
        "{{ trigger.id is eq 'motion' }}",
        trigger_ids=miss(
            today=[],
            right=["motion"],
            note="The test `eq` is `operator.eq`, which `==` is too (`TESTS`, jinja2/tests.py). The old reader only reads the operators.",
        ),
    ),
    Construct(
        "trigger_id_set_to_a_name",
        Family.TRIGGER_ID,
        "{% set id = trigger.id %}{{ id == 'motion' }}",
        trigger_ids=miss(
            today=[],
            right=["motion"],
            note="A `set` holds the trigger ID itself. The old reader only reads the lookup and the comparison written together.",
        ),
    ),
    Construct(
        "trigger_id_in_a_list_set_before",
        Family.TRIGGER_ID,
        "{% set doors = ['front_door', 'back_door'] %}{{ trigger.id in doors }}",
        trigger_ids=miss(
            today=[],
            right=["back_door", "front_door"],
            note="`in` a list a `set` gives. The old reader only reads a list written in the comparison.",
        ),
    ),
    Construct(
        "trigger_id_held_against_a_variable_of_the_automation",
        Family.TRIGGER_ID,
        {
            "variables": {"wanted": "motion"},
            "conditions": [
                {
                    "condition": "template",
                    "value_template": "{{ trigger.id == wanted }}",
                }
            ],
        },
        trigger_ids=miss(
            today=[],
            right=["motion"],
            note="A plain value of the automation's variables, held against the trigger ID (plan 5.3, names the configuration gives). The old reader only reads a literal written in the comparison.",
        ),
    ),
    Construct(
        "trigger_id_in_a_constant_false_branch",
        Family.TRIGGER_ID,
        "{% if false %}{{ trigger.id == 'motion' }}{% endif %}",
        trigger_ids=false_positive(
            today=["motion"],
            right=[],
            note="A branch that never runs compares nothing. The old reader reads every expression.",
        ),
    ),
)


# User IDs: what the user behind a context is compared with.
USER_ID_ROWS: tuple[Construct, ...] = (
    Construct(
        "the_user_of_the_trigger_state",
        Family.USER_ID,
        "{{ trigger.to_state.context.user_id == 'abc123' }}",
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_the_trigger_event",
        Family.USER_ID,
        "{{ trigger.event.context.user_id in ['abc123', 'def456'] }}",
        user_ids=right("abc123", "def456"),
    ),
    Construct(
        "the_user_of_the_run",
        Family.USER_ID,
        "{{ context.user_id != 'abc123' }}",
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_this",
        Family.USER_ID,
        "{{ this.context.user_id == 'abc123' }}",
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_a_state",
        Family.USER_ID,
        "{{ states.light.kitchen.context.user_id == 'abc123' }}",
        entities=miss(
            today=[],
            right=["light.kitchen"],
            note="Plan 5.5: bare `states.sensor.x`; only `.state` and `.attributes` after it are read.",
        ),
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_a_subscripted_state",
        Family.USER_ID,
        "{{ states['light.kitchen'].context.user_id == 'abc123' }}",
        entities=right("light.kitchen"),
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_a_person",
        Family.USER_ID,
        "{{ state_attr('person.alice', 'user_id') == 'abc123' }}",
        entities=right("person.alice"),
        attributes=right(("person.alice", "user_id")),
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_a_person_tested",
        Family.USER_ID,
        "{{ is_state_attr('person.alice', 'user_id', 'abc123') }}",
        entities=right("person.alice"),
        attributes=right(("person.alice", "user_id")),
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_a_person_object",
        Family.USER_ID,
        "{{ states.person.alice.attributes.user_id == 'abc123' }}",
        entities=right("person.alice"),
        attributes=right(("person.alice", "user_id")),
        user_ids=right("abc123"),
    ),
    Construct(
        "a_user_id_in_event_data",
        Family.USER_ID,
        "{{ trigger.event.data.user_id == 'abc123' }}",
        user_ids=right(
            note="What the event's maker put in its data, not a context Home Assistant fills in."
        ),
    ),
    Construct(
        "the_user_of_a_wait",
        Family.USER_ID,
        "{{ wait.trigger.to_state.context.user_id == 'abc123' }}",
        user_ids=right("abc123"),
    ),
    Construct(
        "the_user_of_the_run_set_to_a_name",
        Family.USER_ID,
        "{% set user = context.user_id %}{{ user == 'abc123' }}",
        user_ids=miss(
            today=[],
            right=["abc123"],
            note="A `set` holds the user's ID itself. The old reader only reads the lookup and the comparison written together.",
        ),
    ),
    Construct(
        "the_user_of_the_trigger_state_tested_with_eq",
        Family.USER_ID,
        "{{ trigger.to_state.context.user_id is eq 'abc123' }}",
        user_ids=miss(
            today=[],
            right=["abc123"],
            note="The test `eq` is `operator.eq`, which `==` is too (`TESTS`, jinja2/tests.py). The old reader only reads the operators.",
        ),
    ),
    Construct(
        "the_user_of_a_person_with_get",
        Family.USER_ID,
        "{{ states.person.alice.attributes.get('user_id') == 'abc123' }}",
        entities=right("person.alice"),
        attributes=right(("person.alice", "user_id")),
        user_ids=miss(
            today=[],
            right=["abc123"],
            note="`.get` on the attributes reads the attribute: they are a `ReadOnlyDict` (`State.attributes`, core.py). The old reader only reads it after a dot.",
        ),
    ),
    Construct(
        "the_user_of_a_subscripted_person",
        Family.USER_ID,
        "{{ states['person.alice'].attributes.user_id == 'abc123' }}",
        entities=right("person.alice"),
        attributes=miss(
            today=[],
            right=[("person.alice", "user_id")],
            note="`states['person.alice']` is `states.person.alice` (`AllStates.__getitem__` is `__getattr__`, helpers/template/states.py). The old reader only pairs the entity spelled out as names.",
        ),
        user_ids=miss(
            today=[],
            right=["abc123"],
            note="`states['person.alice']` is `states.person.alice` (`AllStates.__getitem__` is `__getattr__`, helpers/template/states.py). The old reader only reads the person spelled out as names.",
        ),
    ),
    Construct(
        "the_user_of_a_person_as_a_filter",
        Family.USER_ID,
        "{{ 'person.alice' | state_attr('user_id') == 'abc123' }}",
        entities=right("person.alice"),
        attributes=right(("person.alice", "user_id")),
        user_ids=miss(
            today=[],
            right=["abc123"],
            note="`state_attr` is a filter too (`StateExtension`, helpers/template/extensions/state.py). The old reader only reads it called.",
        ),
    ),
    Construct(
        "a_user_id_attribute_of_no_person",
        Family.USER_ID,
        "{{ state_attr('light.kitchen', 'user_id') == 'abc123' }}",
        entities=right("light.kitchen"),
        attributes=right(("light.kitchen", "user_id")),
        user_ids=right(
            note="Only a person keeps the ID of its user under `user_id` (`ATTR_USER_ID`, components/person/__init__.py). On anything else it is whatever its integration put there."
        ),
    ),
)


# What the entity repairs report: the filters after the readers, in a house
# with nothing in it.
REPORTED_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_missing_entity_reported",
        Family.REPORTED,
        "{{ states('light.kitchen') }}",
        entities=right("light.kitchen"),
        reported=right("light.kitchen"),
    ),
    Construct(
        "a_group_never_reported",
        Family.REPORTED,
        "{{ states('group.downstairs') }}",
        entities=right("group.downstairs"),
        reported=right(
            note=f"`group.`, `device_tracker.` and `persistent_notification.` are not reported without evidence the entity existed and is gone, and there is none here (`IGNORED_ENTITY_DOMAINS`). Not part of the reader ({_RULED})."
        ),
    ),
    Construct(
        "an_existing_action_never_reported",
        Family.REPORTED,
        "{{ states('notify.family') }}",
        entities=right("notify.family"),
        reported=right(
            note=f"`notify.family` is an existing action here, so it is dropped (`async_drop_existing_action_names`). Kept as today, and not part of the reader ({_RULED})."
        ),
    ),
    Construct(
        "comma_separated_plain_entity_ids_reported",
        Family.REPORTED,
        "light.kitchen, light.hallway",
        reported=right("light.hallway", "light.kitchen"),
    ),
    Construct(
        "a_placeholder_never_reported",
        Family.REPORTED,
        "this.entity_id",
        reported=right(),
    ),
    Construct(
        "an_action_name_in_a_template_never_reported",
        Family.REPORTED,
        "{{ 'notify.family' }}",
        entities=false_positive(
            today=["notify.family"],
            right=[],
            note="Written out as text in a message. Not a reference (plan 5.3).",
        ),
        reported=right(),
    ),
)


# Robustness: templates core cannot read, and odd ones it can.
ROBUSTNESS_ROWS: tuple[Construct, ...] = (
    Construct(
        "a_template_with_a_syntax_error",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen') }}{{ states('light.hallway' }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=[],
            note="Core cannot compile this (TemplateSyntaxError), so it never looks anything up; the automation or script is not even set up.",
        ),
    ),
    Construct(
        "a_template_with_an_unclosed_block",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen') }} {% if evening %}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Core cannot compile this (TemplateSyntaxError).",
        ),
    ),
    Construct(
        "a_template_with_an_unknown_tag",
        Family.ROBUSTNESS,
        "{% frobnicate %}{{ states('light.kitchen') }}",
        entities=false_positive(
            today=["light.kitchen"],
            right=[],
            note="Core cannot compile this (TemplateSyntaxError).",
        ),
    ),
    Construct(
        "a_template_with_an_unclosed_string",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen) }}",
        entities=right(note="Core cannot compile this (TemplateSyntaxError)."),
    ),
    Construct(
        "a_template_opened_and_never_closed",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen')",
    ),
    Construct(
        "a_plain_string_that_reads_like_a_lookup",
        Family.ROBUSTNESS,
        "states('light.kitchen')",
    ),
    Construct(
        "whitespace_control_around_a_set",
        Family.ROBUSTNESS,
        "{%- set lamp = 'light.kitchen' -%}\n{{- states(lamp) -}}",
        entities=right("light.kitchen"),
    ),
    Construct(
        "whitespace_control_before_a_glued_filter",
        Family.ROBUSTNESS,
        "text   {{- 10 + 'sensor.outdoor_temperature' | states | float }}",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "windows_line_endings",
        Family.ROBUSTNESS,
        "{% set lamp = 1 %}\r\n{{ states('light.kitchen') == 'on' }}\r\n",
        entities=right("light.kitchen"),
        states=right(("light.kitchen", "on")),
    ),
    Construct(
        "a_do_tag_appending_to_a_list",
        Family.ROBUSTNESS,
        "{% set lamps = [] %}{% do lamps.append('light.kitchen') %}{{ expand(lamps) | list }}",
        entities=right(
            "light.kitchen",
            note=f"Core's sandbox refuses `append` on a list (rendered, 2026.11.3: SecurityError), so this never looks anything up. The literal is a reference all the same ({_RULED}).",
        ),
    ),
    Construct(
        "break_and_continue_tags",
        Family.ROBUSTNESS,
        "{% for lamp in ['light.kitchen'] %}{% if loop.first %}{% break %}{% endif %}{% continue %}{% endfor %}{{ states('light.hallway') }}",
        entities=false_positive(
            today=["light.hallway", "light.kitchen"],
            right=["light.hallway"],
            note="The loop never hands `lamp` to anything, so the list is gone over and nothing in it is looked up. Only `light.hallway` is. The reader takes every quoted literal.",
        ),
    ),
    Construct(
        "an_escaped_quote_in_a_literal",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen\\'s') }}",
        not_entity_ids=right("light.kitchen's"),
    ),
    Construct(
        "a_nul_character_in_a_literal",
        Family.ROBUSTNESS,
        "{{ states('light.kitchen\x00') }}",
        not_entity_ids=right("light.kitchen\x00"),
    ),
    Construct(
        "unicode_around_a_lookup",
        Family.ROBUSTNESS,
        "🌡️ {{ states('sensor.outdoor_temperature') }} °C",
        entities=right("sensor.outdoor_temperature"),
    ),
    Construct(
        "many_lookups_in_one_template",
        Family.ROBUSTNESS,
        _lookups(500),
        entities=right(*_rooms("sensor", 500)),
    ),
    Construct(
        "a_long_or_chain_core_compiles",
        Family.ROBUSTNESS,
        _or_chain(150),
        entities=right(*_rooms("light", 150)),
        states=right(*[(entity_id, "on") for entity_id in _rooms("light", 150)]),
    ),
    Construct(
        "an_or_chain_too_long_for_core",
        Family.ROBUSTNESS,
        _or_chain(200),
        entities=false_positive(
            today=_rooms("light", 200),
            right=[],
            note="Core cannot compile this: the Python Jinja makes of it is nested too deep (SyntaxError, Jinja 3.1.6). It never looks anything up.",
        ),
        states=false_positive(
            today=[(entity_id, "on") for entity_id in _rooms("light", 200)],
            right=[],
            note="Core cannot compile this, see the entities.",
        ),
    ),
    Construct(
        "deep_parentheses_core_compiles",
        Family.ROBUSTNESS,
        _parentheses(60),
        entities=right("light.kitchen"),
    ),
    Construct(
        "deep_parentheses_too_deep_for_core",
        Family.ROBUSTNESS,
        _parentheses(90),
    ),
    Construct(
        "deep_lists_core_compiles",
        Family.ROBUSTNESS,
        _nested_lists(50),
        entities=right("light.kitchen"),
    ),
    Construct(
        "deep_lists_too_deep_for_core",
        Family.ROBUSTNESS,
        _nested_lists(1000),
        not_entity_ids=other_wrong(
            today=RecursionError,
            right=[],
            note="Raises RecursionError out of the reader; nothing catches it. Core cannot compile this either (RecursionError), so nothing is the right answer.",
        ),
    ),
    Construct(
        "a_long_text_around_one_lookup",
        Family.ROBUSTNESS,
        "x" * 100_000 + "{{ states('light.kitchen') }}",
        entities=right("light.kitchen"),
    ),
)


# Each construct once, grouped by family as above. The reading of each is the
# reader's own field; one a row leaves out finds nothing, and rightly so.
CONSTRUCTS: tuple[Construct, ...] = (
    *LOOKUP_ARGUMENT_ROWS,
    *FILTER_POSITION_ROWS,
    *TEST_POSITION_ROWS,
    *KEYWORD_ARGUMENT_ROWS,
    *FLOWING_LIST_ROWS,
    *SET_VALUE_ROWS,
    *DEFAULT_ROWS,
    *TERNARY_ROWS,
    *MACRO_ARGUMENT_ROWS,
    *COMPARISON_ROWS,
    *STATES_OBJECT_ROWS,
    *OUTPUT_ROWS,
    *BARE_OUTPUT_CONSTANT_ROWS,
    *TEXT_OUTSIDE_EXPRESSIONS_ROWS,
    *STRING_IN_A_STRING_ROWS,
    *RAW_INCLUDE_EXTENDS_ROWS,
    *SUBSCRIPT_ROWS,
    *STRING_METHOD_ROWS,
    *CONCATENATION_ROWS,
    *DOTTED_LOOKALIKE_ROWS,
    *RESOLUTION_ROWS,
    *DEAD_BRANCH_ROWS,
    *SHADOWING_ROWS,
    *CASE_ROWS,
    *ATTRIBUTE_PAIR_ROWS,
    *STATE_PAIR_ROWS,
    *NOT_AN_ENTITY_ID_ROWS,
    *DEVICE_ROWS,
    *REGISTRY_LOOKUP_ROWS,
    *CONFIG_ENTRY_ROWS,
    *TRIGGER_ID_ROWS,
    *USER_ID_ROWS,
    *REPORTED_ROWS,
    *ROBUSTNESS_ROWS,
)
