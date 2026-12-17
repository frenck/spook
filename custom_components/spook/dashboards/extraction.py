"""Spook - Your homie. Entity reference extraction from dashboard configs.

The Lovelace repair used to hand-walk a fixed set of known card shapes,
missing references in custom cards and any structure it did not explicitly
recurse into. This module walks a dashboard configuration generically: it
recurses through every container and collects entity references from
reference-shaped keys wherever they appear, so custom cards are covered
for free.

Only recognized keys are read; arbitrary strings are never collected. The
downstream ``async_filter_known_entity_ids`` still validates every value,
so a benign string under a recognized key is dropped rather than reported.
"""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any

from ..base.configuration_cache import per_dashboard_node
from ..references.entity_filtering import (
    FILLED_IN_LATER,
    KNOWN_DOMAINS,
    is_not_an_entity_id,
    split_comma_separated_entity_ids,
)
from ..references.extraction import is_pattern_reference
from ..templates.doubt import unsure_in_template
from ..templates.reading import (
    device_ids_in_reading,
    entity_ids_in_reading,
    is_template_string,
    not_entity_ids_in_reading,
    read_template,
    registry_lookups_in_reading,
    whole_literal_lookups,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from ..templates.reading import TemplateReading


@dataclass(slots=True)
class _WhereRead:
    """Where each reference a walk took was written, see `noting_where_read`."""

    read: dict[str, list[str]] = field(default_factory=dict)
    # What a walk takes in passing and then lets go, like an entity under a
    # domain nobody has on a custom card: only what passes all of these is
    # noted.
    keep: list[Callable[[str], bool]] = field(default_factory=list)


# Who wants to know, while the walks run. Held per task, like the readings
# themselves (`base.configuration_cache`).
_WHERE_READ: ContextVar[_WhereRead | None] = ContextVar(
    "spook_dashboard_where_read", default=None
)


@contextmanager
def noting_where_read() -> Iterator[dict[str, list[str]]]:
    """Note the text each reference the walks in here take was read from.

    By the reference, as the walk returns it: the very strings of the
    configuration it was taken from, one for each place. A comma list is
    one string with more than one reference in it. For the code editor,
    whose configuration knows where each of its strings is written: so it
    marks exactly what the repairs read, and nothing they pass over.

    Only for a configuration read once (`read_once`): a walk remembered
    from before is not walked again, and notes nothing.
    """
    notes = _WhereRead()
    token = _WHERE_READ.set(notes)
    try:
        yield notes.read
    finally:
        _WHERE_READ.reset(token)


def _note(reference: str, written: str) -> None:
    """Note where a walk took a reference from, if anybody asked."""
    if (notes := _WHERE_READ.get()) is None:
        return
    if all(keep(reference) for keep in notes.keep):
        notes.read.setdefault(reference, []).append(written)


@contextmanager
def _noted_only_if(keep: Callable[[str], bool]) -> Iterator[None]:
    """Note only what passes ``keep`` in here, the way the walk keeps it."""
    if (notes := _WHERE_READ.get()) is None:
        yield
        return

    notes.keep.append(keep)
    try:
        yield
    finally:
        notes.keep.pop()


# Keys whose value holds one or more entity references, anywhere in a
# dashboard configuration. Values may be a single entity ID, a
# comma-separated list, or a list of entity IDs; entity IDs nested inside
# dicts (like entities-card rows) are reached by the recursion instead.
ENTITY_REFERENCE_KEYS = frozenset(
    {
        "badges",
        "camera_image",
        "entities",
        "entity",
        "entity_id",
        "entity_ids",
        "exclude_entities",
        "favorite_entities",
        "image_entity",
        "include_entities",
    },
)


# Keys whose subtree says which entities to pick rather than naming any.
# `filter` is what auto-entities and the cards that copy it use, and what is
# under one describes a selection: a domain, an area, a state, a pattern. None
# of it names a particular entity, so reading it as a reference produces
# repairs about dashboards that work perfectly well. #1514 was `area: KG/*`,
# meaning every area under KG, reported as an area that had gone missing.
MATCHER_KEYS = frozenset({"filter"})

# Except for this one. `options` is not a matcher: it is card configuration
# handed to whatever matched, and it can name entities of its own, a nested
# card with fixed rows among them. Those are on the dashboard and worth
# checking, so the walk goes back in there.
#
# It is also where #1468 was found, `entity: this.entity_id` standing for
# whichever entity matched. That one is turned away at the gate rather than
# here, by not being an entity anybody could have.
NOT_A_MATCHER = "options"


def _options_within(node: Any) -> Iterator[Any]:
    """Yield the `options` blocks inside a matcher subtree."""
    if isinstance(node, list):
        for item in node:
            yield from _options_within(item)
        return

    if not isinstance(node, dict):
        return

    for key, value in node.items():
        if key == NOT_A_MATCHER:
            if isinstance(value, (dict, list)):
                yield value
        else:
            yield from _options_within(value)


def _worth_descending_into(node: dict[str, Any]) -> Iterator[Any]:
    """Yield the subtrees of a node that can hold references."""
    for key, value in node.items():
        if key in MATCHER_KEYS:
            yield from _options_within(value)
        elif isinstance(value, (dict, list)):
            yield value


# Placeholders a custom card hands to whatever it renders, standing for the
# row's own entity. `template-entity-row` and the Mushroom templates both use
# `config.entity`. Shaped exactly like an entity ID, so everything downstream
# takes it for one.
#
# Kept here rather than in the shared `NEVER_AN_ENTITY`, which nine repairs
# read. This is meaningless in a dashboard and could be a real dangling
# reference in a scene or a customization, and only this walk knows which it
# is looking at.
_CARD_PLACEHOLDERS = frozenset({"config.entity"})


def _collect_strings(value: Any, entities: set[str]) -> None:
    """Collect entity IDs from a recognized key's string or list value."""
    written = [value] if isinstance(value, str) else value
    if not isinstance(written, list):
        return

    for item in written:
        if not isinstance(item, str):
            continue
        for entity_id in split_comma_separated_entity_ids(item):
            if entity_id not in _CARD_PLACEHOLDERS:
                entities.add(entity_id)
                _note(entity_id, item)


_CUSTOM_PREFIX = "custom:"


def _is_custom(node: dict[str, Any]) -> bool:
    """Return whether a dashboard node is a custom one."""
    return isinstance(node_type := node.get("type"), str) and node_type.startswith(
        _CUSTOM_PREFIX
    )


def _under_a_known_domain(entity_id: str) -> bool:
    """Return whether an entity ID is under a domain Home Assistant knows.

    Any case: one with capitals is still meant as that entity, and the
    dashboard repair reports how it is written.
    """
    return entity_id.partition(".")[0].lower() in KNOWN_DOMAINS


# Custom cards name entities under keys of their own, and nearly all of those
# end in `_entity`: `co2_entity` and `pm25_entity` on the air quality cards
# (#2184), `sun_entity` on clock-weather-card, `grid_entity` on the Tesla style
# solar card, `trigger_entity` and the numbered `1_entity` on Bubble Card.
#
# Only on the card itself, never in a dict below it: button-card's `variables`
# holds whatever somebody named it, and a key in there is no field of the
# card. And only what is under a domain Home Assistant knows, as a card's own
# key is less of a promise than `entity` is. Whatever passes still has to be
# shaped like an entity ID downstream, so a template or a word is let go.
_CUSTOM_CARD_ENTITY_KEY_SUFFIX = "_entity"


def _collect_custom_card(node: dict[str, Any], entities: set[str]) -> None:
    """Collect the entities a custom card names under keys of its own."""
    found: set[str] = set()
    with _noted_only_if(_under_a_known_domain):
        for key, value in node.items():
            if isinstance(key, str) and key.endswith(_CUSTOM_CARD_ENTITY_KEY_SUFFIX):
                _collect_strings(value, found)

    entities.update(
        entity_id for entity_id in found if _under_a_known_domain(entity_id)
    )


# Bubble Card numbers the buttons of a horizontal buttons stack, each with a
# motion sensor to sort by (`1_pir_sensor`, and so on). Their entities end in
# `_entity` and are read on any custom card; this one is Bubble Card's alone.
_BUBBLE_CARD_TYPE = "custom:bubble-card"
_BUBBLE_CARD_NUMBERED_SENSOR_KEY = re.compile(r"\d+_pir_sensor")


def _collect_bubble_card(node: dict[str, Any], entities: set[str]) -> None:
    """Collect the motion sensors Bubble Card sorts its buttons by."""
    for key, value in node.items():
        if isinstance(key, str) and _BUBBLE_CARD_NUMBERED_SENSOR_KEY.fullmatch(key):
            _collect_strings(value, entities)


# The areas strategies keep per-area options under `areas_options`, keyed by
# area ID: the dashboard strategy, and the overview view it hands them to.
# Each area's `groups_options` hides and orders entities per group, and those
# two lists are entity IDs. The view of a single area, the `area` view
# strategy, carries its `groups_options` directly. `hidden` and `order` mean
# anything elsewhere, so they are only read in exactly these spots.
_AREAS_STRATEGY_TYPES = frozenset({"areas", "areas-overview"})
_AREA_VIEW_STRATEGY_TYPE = "area"
_AREA_GROUP_ENTITY_KEYS = ("hidden", "order")


def _areas_options(node: dict[str, Any]) -> dict[Any, Any]:
    """Return the per-area options of an areas strategy, if this is one."""
    if not isinstance(strategy_type := node.get("type"), str):
        return {}
    if strategy_type not in _AREAS_STRATEGY_TYPES:
        return {}
    if not isinstance(areas_options := node.get("areas_options"), dict):
        return {}
    return areas_options


def _collect_group_entities(groups_options: Any, entities: set[str]) -> None:
    """Collect the entities hidden or ordered in an area's groups."""
    if not isinstance(groups_options, dict):
        return

    for group in groups_options.values():
        if not isinstance(group, dict):
            continue
        for key in _AREA_GROUP_ENTITY_KEYS:
            _collect_strings(group.get(key), entities)


def _collect_areas_strategy_entities(node: dict[str, Any], entities: set[str]) -> None:
    """Collect the entities the areas strategies hide or order per area."""
    # The area card says `type: area` too, but has no `groups_options`.
    if node.get("type") == _AREA_VIEW_STRATEGY_TYPE:
        _collect_group_entities(node.get("groups_options"), entities)

    for area_options in _areas_options(node).values():
        if isinstance(area_options, dict):
            _collect_group_entities(area_options.get("groups_options"), entities)


# A logbook card filters entries by the entity they are filed under, and
# `logbook.log` files them under any ID of the right shape. People make one up
# to group their own entries, like `log.critical_messages`, and the card shows
# them. One under no entity domain at all is left alone; a `light.kitchen` in
# there is meant to be that light, and stays checked.
_LOGBOOK_CARD_TYPE = "logbook"
_LOGBOOK_FILTER_KEYS = ("entities", "target")


def _walk(node: Any, entities: set[str]) -> None:
    """Recursively collect entity references from a configuration node."""
    if isinstance(node, list):
        for item in node:
            _walk(item, entities)
        return

    if not isinstance(node, dict):
        return

    if node.get("type") == _LOGBOOK_CARD_TYPE:
        # Only its filter. The rest of the card, like a visibility condition,
        # is read as on any other card.
        filters = {key: node[key] for key in _LOGBOOK_FILTER_KEYS if key in node}
        found: set[str] = set()
        with _noted_only_if(_under_a_known_domain):
            _walk_node(filters, found)
        entities.update(
            entity_id for entity_id in found if _under_a_known_domain(entity_id)
        )
        node = {
            key: value for key, value in node.items() if key not in _LOGBOOK_FILTER_KEYS
        }

    _walk_node(node, entities)


def _walk_node(node: dict[str, Any], entities: set[str]) -> None:
    """Collect entity references from one dashboard node and what it holds."""
    for key in ENTITY_REFERENCE_KEYS:
        if key in node:
            _collect_strings(node[key], entities)

    if _is_custom(node):
        _collect_custom_card(node, entities)

    if node.get("type") == _BUBBLE_CARD_TYPE:
        _collect_bubble_card(node, entities)

    _collect_areas_strategy_entities(node, entities)

    for child in _worth_descending_into(node):
        _walk(child, entities)


@per_dashboard_node
def extract_entities_from_dashboard_node(node: Any) -> set[str]:
    """Return the entity references found anywhere in a dashboard node.

    Accepts any part of a dashboard configuration (a whole config, a view,
    a card) and returns every entity reference reachable from it.
    """
    entities: set[str] = set()
    _walk(node, entities)
    return entities


# Core cards whose `entity` takes an entity ID and nothing else, as the
# frontend has them in `src/panels/lovelace/cards/types.ts`. The card looks
# whatever is there up in the states as written, so a value that is no entity
# ID at all, like `cover.blind.current_position`, finds nothing and the card
# stays empty. Nothing else on the dashboard gets this far: what a custom card
# does with its fields is its own business.
#
# Not the statistic card: it takes a statistic ID, and an external one like
# `sensor:energy_total` is no entity ID and works fine.
_CARDS_WITH_ENTITY = frozenset(
    {
        "alarm-panel",
        "alert",
        "button",
        "entity",
        "entity-button",
        "gauge",
        "humidifier",
        "light",
        "media-control",
        "picture-elements",
        "picture-entity",
        "picture-glance",
        "plant-status",
        "sensor",
        "thermostat",
        "tile",
        "todo-list",
        "weather-forecast",
    }
)

# Core cards whose `entities` lists entity IDs, as a string or as the `entity`
# of a row. Not the statistics graph, for the same reason as the statistic
# card. The logbook card has its own rules, further down.
_CARDS_WITH_ENTITIES = frozenset(
    {
        "calendar",
        "distribution",
        "entities",
        "entity-filter",
        "glance",
        "history-graph",
        "map",
        "picture-glance",
        "toggle-group",
    }
)

# The heading card lists its badges under `badges`, and under `entities`
# before that. A badge without a type is an entity badge.
_HEADING_CARD = "heading"
_HEADING_BADGE_KEYS = ("badges", "entities")

# The picture elements that name an entity, and the one that holds more.
_PICTURE_ELEMENTS_CARD = "picture-elements"
_ELEMENTS_WITH_ENTITY = frozenset(
    {"icon", "image", "state-badge", "state-icon", "state-label"}
)
_CONDITIONAL_ELEMENT = "conditional"

# View badges. A string is an entity badge, and so is one without a type.
_BADGES_WITH_ENTITY = frozenset({"entity", "state-label"})
_BADGES_WITH_ENTITIES = frozenset({"entity-filter"})
_ENTITY_BADGE = "entity"


def badge_type(badge: dict[str, Any]) -> Any:
    """Return the type the frontend makes of a badge.

    A type that is nothing to JavaScript is an entity badge, like no type
    at all (`ensureBadgeConfig`). An empty list or mapping is something to
    JavaScript, even though Python holds them false: that stays as it is.
    """
    written = badge.get("type")
    return _ENTITY_BADGE if written in _JAVASCRIPT_FALSY else written


# The view types. Anything else handed over on its own is a card.
# Spook's own badges card holds badges written the way a view writes them,
# and hands them to the frontend as they are.
_SPOOK_BADGES_CARD = "custom:spook-badges-card"

_VIEW_TYPES = frozenset({"masonry", "panel", "sections", "sidebar"})


def _check_value(value: Any, found: set[str]) -> None:
    """Collect a field's value if it is no entity ID."""
    if not isinstance(value, str):
        return

    for item in split_comma_separated_entity_ids(value):
        if is_not_an_entity_id(item):
            found.add(item)
            _note(item, value)


def _check_entity_list(items: Any, found: set[str]) -> None:
    """Collect what in an `entities` list is no entity ID."""
    if not isinstance(items, list):
        return

    for item in items:
        if isinstance(item, str):
            _check_value(item, found)
        elif isinstance(item, dict) and not _is_custom(item):
            _check_value(item.get("entity"), found)


def _check_logbook_card(card: dict[str, Any], found: set[str]) -> None:
    """Collect what a logbook card filters on that is no entity ID.

    Held to the same rule as the entity walk: only under a domain Home
    Assistant knows, since anything else is an ID somebody made up for their
    own entries.
    """
    candidates: set[str] = set()
    with _noted_only_if(_under_a_known_domain):
        _check_entity_list(card.get("entities"), candidates)

        if isinstance(target := card.get("target"), dict):
            entity_ids = target.get("entity_id")
            for entity_id in (
                entity_ids if isinstance(entity_ids, list) else [entity_ids]
            ):
                _check_value(entity_id, candidates)

    found.update(value for value in candidates if _under_a_known_domain(value))


def _check_badges(badges: Any, found: set[str]) -> None:
    """Collect what a view's badges name that is no entity ID."""
    if not isinstance(badges, list):
        return

    for badge in badges:
        if isinstance(badge, str):
            _check_value(badge, found)
            continue

        if not isinstance(badge, dict):
            continue

        # Checked for a string first: a list or a dict cannot be looked up
        # in a set.
        if not isinstance(type_of_badge := badge_type(badge), str):
            continue

        if type_of_badge in _BADGES_WITH_ENTITY:
            _check_value(badge.get("entity"), found)
        elif type_of_badge in _BADGES_WITH_ENTITIES:
            _check_entity_list(badge.get("entities"), found)


def _check_heading_badges(card: dict[str, Any], found: set[str]) -> None:
    """Collect what a heading card's badges name that is no entity ID."""
    for key in _HEADING_BADGE_KEYS:
        if not isinstance(badges := card.get(key), list):
            continue

        for badge in badges:
            if isinstance(badge, dict) and badge.get("type", _ENTITY_BADGE) == (
                _ENTITY_BADGE
            ):
                _check_value(badge.get("entity"), found)


def _check_elements(elements: Any, found: set[str]) -> None:
    """Collect what picture elements name that is no entity ID."""
    if not isinstance(elements, list):
        return

    for element in elements:
        if not isinstance(element, dict):
            continue

        if not isinstance(element_type := element.get("type"), str):
            continue

        if element_type in _ELEMENTS_WITH_ENTITY:
            _check_value(element.get("entity"), found)
        elif element_type == _CONDITIONAL_ELEMENT:
            _check_elements(element.get("elements"), found)


def _check_card(card: Any, found: set[str]) -> None:
    """Collect what a core card, and the cards in it, name that is no entity ID."""
    if not isinstance(card, dict) or not isinstance(card_type := card.get("type"), str):
        return

    if card_type == _SPOOK_BADGES_CARD:
        _check_badges(card.get("badges"), found)
        return

    # Nor what a custom card holds: a stack of its own may hand its cards to
    # the frontend as they are, or fill them in first.
    if card_type.startswith(_CUSTOM_PREFIX):
        return

    if card_type in _CARDS_WITH_ENTITY:
        _check_value(card.get("entity"), found)
    if card_type in _CARDS_WITH_ENTITIES:
        _check_entity_list(card.get("entities"), found)
    if card_type == _LOGBOOK_CARD_TYPE:
        _check_logbook_card(card, found)
    if card_type == _HEADING_CARD:
        _check_heading_badges(card, found)
    if card_type == _PICTURE_ELEMENTS_CARD:
        _check_elements(card.get("elements"), found)

    # The stacks and the grid hold cards, the conditional and the entity
    # filter card hold one.
    _check_cards(card.get("cards"), found)
    _check_card(card.get("card"), found)


def _check_cards(cards: Any, found: set[str]) -> None:
    """Collect what a list of cards names that is no entity ID."""
    if not isinstance(cards, list):
        return

    for card in cards:
        _check_card(card, found)


def _check_view(view: dict[str, Any], found: set[str]) -> None:
    """Collect what a view's cards and badges name that is no entity ID."""
    if _is_custom(view):
        return

    _check_badges(view.get("badges"), found)

    sections = view.get("sections")
    for section in sections if isinstance(sections, list) else []:
        if isinstance(section, dict) and not _is_custom(section):
            _check_cards(section.get("cards"), found)

    _check_cards(view.get("cards"), found)


def is_view_node(node: dict[str, Any]) -> bool:
    """Return whether a dashboard node handed over on its own is a view."""
    return (
        not isinstance(node_type := node.get("type"), str) or node_type in _VIEW_TYPES
    )


@per_dashboard_node
def extract_not_entity_ids_from_dashboard_node(node: Any) -> set[str]:
    """Return what a core card's entity field holds that is no entity ID.

    Accepts a whole dashboard, a view or a single card. Only the core cards,
    and only their fields that take an entity ID and nothing else.
    """
    return _not_entity_ids(node)


def _not_entity_ids(node: Any) -> set[str]:
    """Return what the core cards in a part of a dashboard hold as no entity ID."""
    found: set[str] = set()

    if isinstance(node, list):
        for item in node:
            found |= _not_entity_ids(item)
        return found

    if not isinstance(node, dict):
        return found

    if isinstance(views := node.get("views"), list):
        for view in views:
            if isinstance(view, dict):
                _check_view(view, found)
    elif is_view_node(node):
        _check_view(node, found)
    else:
        _check_card(node, found)

    return found


# `area` is a reference on exactly three things. The area card and the area
# view strategy both say `type: area`. The view the Home dashboard makes for
# each area says `type: home-area`, and a Home dashboard somebody took control
# of keeps those views, each with its area written in. Anywhere else the word
# is up for grabs, and a custom card took it: flex-horseshoe-card prints
# whatever is under `area` as a caption beneath its gauge, so `area: Garaj`
# was reported as an area that had gone missing. #1609.
#
# The Mushroom template card is the exception that earns its place: its `area`
# is the card's area, handed to its templates as a real area ID.
AREA_TYPES = frozenset({"area", "home-area", "custom:mushroom-template-card"})

# `area_id` is a service-call target, and nobody captions with one of those.
_AREA_ID_KEY = "area_id"


def _collect_plain(value: Any, out: set[str]) -> None:
    """Collect plain string IDs from a key's string or list value.

    A pattern is not a name, so `area: KG/*` is left where it is. Neither is
    a template or a card's own placeholder, like decluttering-card's
    `[[area_id]]`: what those turn into is not something to look up ahead of
    time.
    """
    values = [value] if isinstance(value, str) else value
    if not isinstance(values, list):
        return

    for item in values:
        if (
            isinstance(item, str)
            and not is_pattern_reference(item)
            and not any(mark in item for mark in FILLED_IN_LATER)
        ):
            out.add(item)
            _note(item, item)


def _walk_areas(node: Any, areas: set[str]) -> None:
    """Recursively collect area references from a configuration node."""
    if isinstance(node, list):
        for item in node:
            _walk_areas(item, areas)
        return

    if not isinstance(node, dict):
        return

    # Checked for a string first: the walk goes into any dict in a dashboard,
    # and a `type` that is a list or a dict cannot be looked up in a set.
    if isinstance(card_type := node.get("type"), str) and card_type in AREA_TYPES:
        _collect_plain(node.get("area"), areas)
    _collect_plain(node.get(_AREA_ID_KEY), areas)

    # The areas dashboard strategy lists area IDs to hide or order.
    if isinstance(areas_display := node.get("areas_display"), dict):
        for sub_key in ("hidden", "order"):
            _collect_plain(areas_display.get(sub_key), areas)

    # And keys its per-area options by area ID.
    _collect_plain(list(_areas_options(node)), areas)

    for child in _worth_descending_into(node):
        _walk_areas(child, areas)


@per_dashboard_node
def extract_areas_from_dashboard_node(node: Any) -> set[str]:
    """Return the area references found anywhere in a dashboard node."""
    areas: set[str] = set()
    _walk_areas(node, areas)
    return areas


# The markdown card renders its `content` as a template, through the same
# websocket command and the same environment as any other template in Home
# Assistant. It hands the template two names of its own: `config`, the card's
# own configuration, and `user`, the name of whoever looks at it.
_MARKDOWN_CARD = "markdown"
_MARKDOWN_CONTENT = "content"
_MARKDOWN_VARIABLES = frozenset({"config", "user"})


def _walk_cards_of_type(node: Any, card_type: str, cards: list[dict[str, Any]]) -> None:
    """Recursively collect the cards of one type in a node."""
    if isinstance(node, list):
        for item in node:
            _walk_cards_of_type(item, card_type, cards)
        return

    if not isinstance(node, dict):
        return

    if node.get("type") == card_type:
        cards.append(node)

    for child in _worth_descending_into(node):
        _walk_cards_of_type(child, card_type, cards)


def cards_of_type(node: Any, card_type: str) -> list[dict[str, Any]]:
    """Return the cards of one type in a dashboard node.

    Wherever the card sits: a stack, a conditional card, or a card a custom
    card holds and hands to the frontend to draw.
    """
    cards: list[dict[str, Any]] = []
    _walk_cards_of_type(node, card_type, cards)
    return cards


@per_dashboard_node
def read_markdown_card(card: Any) -> TemplateReading | None:
    """Return what one markdown card's template looks up, read once.

    Only the literals it looks up, typed whole, and the attributes and states
    it pairs with them (`template_reading.whole_literal_lookups`). Nothing on
    a dashboard gives the template's names a value, and a value worked out
    while it renders is not known until then. `None` for anything that is
    no markdown card with a template.

    Remembered per card: the repairs about entities, areas, attributes and
    states all read the same one.
    """
    if not isinstance(card, dict) or card.get("type") != _MARKDOWN_CARD:
        return None
    if not isinstance(content := card.get(_MARKDOWN_CONTENT), str):
        return None
    if not is_template_string(content):
        return None

    return whole_literal_lookups(read_template(content, _MARKDOWN_VARIABLES))


@per_dashboard_node
def read_markdown_templates(node: Any) -> tuple[TemplateReading, ...]:
    """Return what the markdown cards in a dashboard node look up.

    One reading per card that has a template, see `read_markdown_card`.
    """
    return tuple(
        reading
        for card in cards_of_type(node, _MARKDOWN_CARD)
        if (reading := read_markdown_card(card)) is not None
    )


@per_dashboard_node
def unsure_in_markdown(node: Any) -> frozenset[str]:
    """Return why part of what the markdown cards in a dashboard node use is not told.

    Their templates read whole, like `states.light | count`, or a lookup of
    an entity a helper holds: see `template_doubt.unsure_in_template`.
    """
    return frozenset().union(
        *(
            unsure_in_template(card[_MARKDOWN_CONTENT], _MARKDOWN_VARIABLES)
            for card in cards_of_type(node, _MARKDOWN_CARD)
            if isinstance(card.get(_MARKDOWN_CONTENT), str)
            and is_template_string(card[_MARKDOWN_CONTENT])
        )
    )


@per_dashboard_node
def extract_markdown_entities_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return the entity IDs the markdown cards in a dashboard node look up.

    Lower cased: the template looks an entity up in any case, unlike the
    rest of the dashboard.
    """
    return frozenset().union(
        *(entity_ids_in_reading(reading) for reading in read_markdown_templates(node))
    )


@per_dashboard_node
def extract_markdown_not_entity_ids_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return what the markdown cards in a dashboard node look up as no entity ID."""
    return frozenset().union(
        *(
            not_entity_ids_in_reading(reading)
            for reading in read_markdown_templates(node)
        )
    )


@per_dashboard_node
def extract_markdown_areas_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return what the markdown cards in a dashboard node hand the area lookups.

    As written: an area ID, a name or an alias. A card's own placeholder,
    like decluttering-card's `[[area]]`, is filled in before the template
    ever runs, so it is nothing to look up ahead of time.
    """
    return frozenset(
        value
        for reading in read_markdown_templates(node)
        for value in registry_lookups_in_reading(reading, "areas")
        if not any(mark in value for mark in FILLED_IN_LATER)
    )


@per_dashboard_node
def extract_markdown_registry_lookups_from_dashboard_node(
    node: Any,
) -> dict[str, frozenset[str]]:
    """Return what the markdown cards in a dashboard node hand each registry lookup.

    By kind of lookup: `areas`, `floors`, `floors_or_areas` and `labels`
    (`template_reading.registry_lookups_in_reading`). As written, without a
    card's own placeholder, like `extract_markdown_areas_from_dashboard_node`.
    For what uses an area, floor or label, where a floor lookup handed an
    area is the area in use too. The unknown area repair reads only what
    must be an area.
    """
    readings = read_markdown_templates(node)
    return {
        kind: frozenset(
            value
            for reading in readings
            for value in registry_lookups_in_reading(reading, kind)
            if not any(mark in value for mark in FILLED_IN_LATER)
        )
        for kind in ("areas", "floors", "floors_or_areas", "labels")
    }


@per_dashboard_node
def extract_markdown_floors_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return what the markdown cards in a dashboard node hand the floor lookups.

    Only `floor_areas` and `floor_entities`, which want a floor. As written:
    a floor ID, a name or an alias. `floor_id` and `floor_name` take an
    area too, see `extract_markdown_floors_or_areas_from_dashboard_node`.
    """
    return extract_markdown_registry_lookups_from_dashboard_node(node)["floors"]


@per_dashboard_node
def extract_markdown_floors_or_areas_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return what the markdown cards in a dashboard node hand `floor_id` and `floor_name`.

    As written. They take a floor, or what `area_id` takes: an area name or
    alias, an entity ID, a device ID. An entity or device ID is told apart
    by its shape and left out, like it is for an automation.
    """
    return extract_markdown_registry_lookups_from_dashboard_node(node)[
        "floors_or_areas"
    ]


@per_dashboard_node
def extract_markdown_labels_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return what the markdown cards in a dashboard node hand the label lookups.

    `label_areas`, `label_devices`, `label_entities` and the others that
    want a label. As written: a label ID or a name.
    """
    return extract_markdown_registry_lookups_from_dashboard_node(node)["labels"]


@per_dashboard_node
def extract_markdown_devices_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return the device IDs the markdown cards in a dashboard node look up.

    Read the way an automation's templates are: as written where a lookup
    takes a device ID and nothing else, like `device_attr`, and only in the
    shape of one where it takes more. A card's own placeholder, like
    decluttering-card's `[[device]]`, is filled in before the template ever
    runs, so it is nothing to look up ahead of time. What `area_name` and
    `labels` are handed is apart, see
    `extract_markdown_devices_or_areas_from_dashboard_node`.
    """
    return _markdown_device_ids(node, "devices")


@per_dashboard_node
def extract_markdown_devices_or_areas_from_dashboard_node(node: Any) -> frozenset[str]:
    """Return the device IDs the markdown cards in a dashboard node hand `area_name` and `labels`.

    Those take an area by its ID too, and an area made before Home
    Assistant named areas after themselves has the shape of a device ID. So
    each is a device only when no area has it. #3260.
    """
    return _markdown_device_ids(node, "devices_or_areas")


def _markdown_device_ids(node: Any, kind: str) -> frozenset[str]:
    """Return the device IDs the markdown cards in a dashboard node look up, by kind."""
    return frozenset(
        device_id
        for reading in read_markdown_templates(node)
        for device_id in device_ids_in_reading(reading, kind)
        if not any(mark in device_id for mark in FILLED_IN_LATER)
    )


def views_and_strategy(config: Any) -> list[Any]:
    """Return the parts of a dashboard config the repairs read.

    Its views, and the strategy that makes them. Not the rest of the root:
    a card kept there for another card to fill in, like decluttering-card's
    `decluttering_templates`, is only drawn where a view uses it, and is
    read there.
    """
    if not isinstance(config, dict):
        return []

    views = config.get("views")
    parts: list[Any] = list(views) if isinstance(views, list) else []
    if isinstance(strategy := config.get("strategy"), dict):
        parts.append(strategy)
    return parts


def is_whole_dashboard(config: Any) -> bool:
    """Return whether a configuration is a whole dashboard, not a view or a card.

    A dashboard root has views or a strategy, and no `type`: a card with
    options of those names is a card.
    """
    return (
        isinstance(config, dict)
        and "type" not in config
        and ("views" in config or "strategy" in config)
    )


def parts_read(config: Any) -> list[Any]:
    """Return the parts of a dashboard, a view or a card the repairs read.

    Of a whole dashboard its views and its strategy (`views_and_strategy`).
    A view or a card is read whole.
    """
    return views_and_strategy(config) if is_whole_dashboard(config) else [config]


# Like `area_id`, a target: of a tap action, of the entities section strategy,
# of a location condition. Only ever the ID, never anything a card captions.
_FLOOR_ID_KEY = "floor_id"
_LABEL_ID_KEY = "label_id"


def _walk_floors(node: Any, floors: set[str]) -> None:
    """Recursively collect floor references from a configuration node."""
    if isinstance(node, list):
        for item in node:
            _walk_floors(item, floors)
        return

    if not isinstance(node, dict):
        return

    _collect_plain(node.get(_FLOOR_ID_KEY), floors)

    # The areas dashboard strategy orders the floors it shows by their ID.
    if isinstance(floors_display := node.get("floors_display"), dict):
        for sub_key in ("hidden", "order"):
            _collect_plain(floors_display.get(sub_key), floors)

    for child in _worth_descending_into(node):
        _walk_floors(child, floors)


@per_dashboard_node
def extract_floors_from_dashboard_node(node: Any) -> set[str]:
    """Return the floor references found anywhere in a dashboard node."""
    floors: set[str] = set()
    _walk_floors(node, floors)
    return floors


def _walk_labels(node: Any, labels: set[str]) -> None:
    """Recursively collect label references from a configuration node."""
    if isinstance(node, list):
        for item in node:
            _walk_labels(item, labels)
        return

    if not isinstance(node, dict):
        return

    _collect_plain(node.get(_LABEL_ID_KEY), labels)

    for child in _worth_descending_into(node):
        _walk_labels(child, labels)


@per_dashboard_node
def extract_labels_from_dashboard_node(node: Any) -> set[str]:
    """Return the label references found anywhere in a dashboard node."""
    labels: set[str] = set()
    _walk_labels(node, labels)
    return labels


# The two kinds of action that call one. `call-service` is the old name for
# `perform-action`, and the frontend runs both the same way: the action named
# under `perform_action`, or failing that under `service`. Read exactly like
# that, so what is reported is what a tap would have tried to run.
_PERFORM_ACTION_TYPES = frozenset({"perform-action", "call-service"})
_PERFORM_ACTION_KEYS = ("perform_action", "service")

# What `||` in JavaScript passes over. Not Python's idea of empty: an empty
# list or dict is truthy over there, so the frontend stops at it and never
# gets to `service`. Compared with `==`, which keeps an unhashable value out
# of trouble and lets `0.0` count as the `0` it is.
_JAVASCRIPT_FALSY = (None, "", 0, False)

# Only a plain `domain.action` is a name to look up. A custom card can put a
# template there, button-card's `[[[ ... ]]]` for one, and a half-filled
# editor leaves it empty; neither is an action that went missing.
_ACTION_NAME = re.compile(r"[a-z0-9_]+\.[a-z0-9_]+")

# Some cards borrow the frontend's action shape for actions they run in the
# browser themselves. ha-floorplan's `floorplan.style_set`, `floorplan.class_set`
# and the rest never reach Home Assistant, so there is nothing to find missing.
# Only inside that card, though: anywhere else nothing would run them, and an
# action nobody runs is exactly what this repair is for.
_CARD_OWN_ACTION_DOMAINS = {"custom:floorplan-card": "floorplan"}

# The picture-elements card's button element names its action at the top
# level, not in a tap action: under `action`, or failing that the older
# `service`. Only on that element, since a bare `service` anywhere else is
# whatever the card says it is. The frontend reads `action ?? service`, so only
# a missing `action` falls through. `action-button` is the name its editor
# gives a new one, and the frontend builds it as the same element.
_BUTTON_ELEMENT_TYPES = frozenset({"service-button", "action-button"})

# The entities card's call-service row names its action at the top level too,
# but reads it as `action || service`, so an empty `action` falls through as
# well. It turns that into a tap action, which a `tap_action` of the row's own
# replaces outright, and a row without a `name` is an error card: neither one
# runs it. The entities card hands a `perform-action` row over as this one.
#
# Only read in the rows of an entities card, the one place the frontend builds
# them, and in a conditional row's `row` there. That one goes to the frontend
# as is, so only under its own name. The same shape anywhere else is whatever
# that card says it is.
_ENTITIES_CARD = "entities"
_CALL_SERVICE_ROW_TYPES = frozenset({"call-service", "perform-action"})
_CALL_SERVICE_ROW_TYPE = "call-service"
_CONDITIONAL_ROW_TYPE = "conditional"


def _collect_action(name: Any, actions: set[str], card_domain: str | None) -> None:
    """Collect an action name, if it is one to look up."""
    if (
        isinstance(name, str)
        and _ACTION_NAME.fullmatch(name)
        and name.split(".", 1)[0] != card_domain
    ):
        actions.add(name)
        _note(name, name)


def _button_element_action(node: dict[str, Any]) -> Any:
    """Return what a button element names as its action."""
    if (name := node.get("action")) is not None:
        return name
    return node.get("service")


def _call_service_row_action(node: dict[str, Any]) -> Any:
    """Return what a call-service row performs, if it performs anything."""
    if "tap_action" in node or node.get("name") in _JAVASCRIPT_FALSY:
        return None
    if (name := node.get("action")) not in _JAVASCRIPT_FALSY:
        return name
    return node.get("service")


def _call_service_rows(card: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """Yield the rows of an entities card the frontend builds as call-service."""
    if not isinstance(rows := card.get("entities"), list):
        return

    for row in rows:
        if not isinstance(row, dict) or not isinstance(
            row_type := row.get("type"), str
        ):
            continue

        if row_type in _CALL_SERVICE_ROW_TYPES:
            yield row
        elif (
            row_type == _CONDITIONAL_ROW_TYPE
            and isinstance(inner := row.get("row"), dict)
            and inner.get("type") == _CALL_SERVICE_ROW_TYPE
        ):
            yield inner


def _top_level_actions(node: dict[str, Any], card_type: str) -> Iterator[Any]:
    """Yield the actions a node names outside a tap action, if it is that kind."""
    if card_type in _BUTTON_ELEMENT_TYPES:
        yield _button_element_action(node)
    elif card_type == _ENTITIES_CARD:
        for row in _call_service_rows(node):
            yield _call_service_row_action(row)


def _walk_actions(node: Any, actions: set[str], card_domain: str | None = None) -> None:
    """Recursively collect the actions a configuration node performs.

    `card_domain` is the domain of the actions the enclosing card runs itself.
    """
    if isinstance(node, list):
        for item in node:
            _walk_actions(item, actions, card_domain)
        return

    if not isinstance(node, dict):
        return

    if isinstance(card_type := node.get("type"), str):
        card_domain = _CARD_OWN_ACTION_DOMAINS.get(card_type, card_domain)

        for name in _top_level_actions(node, card_type):
            _collect_action(name, actions, card_domain)

    # Read off the action itself rather than the key it sits under:
    # `tap_action`, `hold_action` and the rest are the frontend's, and custom
    # cards add their own names for the same shape. Checked for a string
    # first, like the area walk: a list or a dict cannot be looked up in a set.
    if (
        isinstance(action_type := node.get("action"), str)
        and action_type in _PERFORM_ACTION_TYPES
    ):
        for key in _PERFORM_ACTION_KEYS:
            if (name := node.get(key)) in _JAVASCRIPT_FALSY:
                continue
            _collect_action(name, actions, card_domain)
            break

    for child in _worth_descending_into(node):
        _walk_actions(child, actions, card_domain)


@per_dashboard_node
def extract_actions_from_dashboard_node(node: Any) -> set[str]:
    """Return the actions performed anywhere in a dashboard node."""
    actions: set[str] = set()
    _walk_actions(node, actions)
    return actions


# A target names what something works on: entities, and devices, areas,
# floors and labels that resolve to entities. The area walk above takes an
# `area_id` wherever it sits. These walks are stricter, and only read a
# target where the frontend reads one, on the things it reads one from. A
# `device_id` anywhere else is somebody else's: a protocol address in the
# data of an action, an option of a custom card.
#
# Written for any key a target holds, as the floors and labels in there are
# read the same way. An ID that resolves to nothing leaves the target empty
# without a word: an action that reaches no entity, a logbook that shows
# nothing.
_TARGET_KEY = "target"
_EXCLUDE_KEY = "exclude"

# The logbook card resolves its target to entities and shows what happened to
# those, less what its `exclude` takes out. Its type is `_LOGBOOK_CARD_TYPE`,
# further up.

# The location condition of a card's or section's visibility, and of the
# conditional card. Its target picks zones, `exclude` taking some out again
# the way it does for a strategy below. Read off the condition itself, so
# wherever one sits: a `visibility` list, `conditions`, inside `and`, `or`
# and `not`.
_CONDITION_KEY = "condition"
_LOCATION_CONDITION = "location"

# Section strategies. A dict under `strategy` is one, and only that: the
# entities card says `type: entities` too, and takes no target. The entities
# section strategy resolves its target to the entities it shows, and its
# `exclude` like a target, to take those out again.
_STRATEGY_KEY = "strategy"
_ENTITIES_SECTION_STRATEGY = "entities"

# And the strategies that show one thing, named by its ID at the top level.
# The device section strategy looks its `device_id` up as is, so only a
# single string is one; a device it does not find says so in the section.
_SINGLE_REFERENCE_STRATEGIES = {"device": "device_id"}


def _collect_target(target: Any, key: str, found: set[str], *, exclude: bool) -> None:
    """Collect the IDs under ``key`` in a target, and its exclude if read."""
    if not isinstance(target, dict):
        return

    _collect_plain(target.get(key), found)

    if exclude and isinstance(excluded := target.get(_EXCLUDE_KEY), dict):
        _collect_plain(excluded.get(key), found)


def _collect_strategy_targets(
    strategy: dict[str, Any], key: str, found: set[str]
) -> None:
    """Collect the IDs under ``key`` a section strategy reads."""
    if not isinstance(strategy_type := strategy.get("type"), str):
        return

    if strategy_type == _ENTITIES_SECTION_STRATEGY:
        _collect_target(strategy.get(_TARGET_KEY), key, found, exclude=True)
    elif _SINGLE_REFERENCE_STRATEGIES.get(strategy_type) == key and isinstance(
        reference := strategy.get(key), str
    ):
        _collect_plain(reference, found)


def _collect_button_element_target(
    node: dict[str, Any], key: str, found: set[str]
) -> None:
    """Collect the IDs under ``key`` a picture-elements button performs on.

    Its `target`, handed on whole, `exclude` and all. Without one, the
    frontend builds a target out of the IDs at the top of its `service_data`,
    or failing that its `data`, and an `exclude` in there stays behind. A
    JavaScript `??`, so only a missing or null one falls through.
    """
    if (target := node.get(_TARGET_KEY)) is not None:
        _collect_target(target, key, found, exclude=True)
        return

    if (payload := node.get("service_data")) is None:
        payload = node.get("data")
    _collect_target(payload, key, found, exclude=False)


def _logbook_target(node: dict[str, Any]) -> Any:
    """Return the target a logbook card shows, if it uses it.

    Its older `entities` wins: the frontend never looks at the `target` of a
    card that has those, and one with an empty list is an error card.
    """
    if node.get("entities") not in _JAVASCRIPT_FALSY:
        return None

    return node.get(_TARGET_KEY)


def _collect_node_targets(
    node: dict[str, Any], key: str, found: set[str], *, browser_only: bool
) -> None:
    """Collect the IDs under ``key`` in the targets one node holds itself.

    With ``browser_only``, only the targets the browser resolves on its own,
    against the registries it holds. See `extract_devices_the_browser_looks_up`.
    """
    if not browser_only:
        _collect_targets_resolved_elsewhere(node, key, found)
    elif node.get("type") == _LOGBOOK_CARD_TYPE and isinstance(
        target := _logbook_target(node), dict
    ):
        # The logbook card maps the IDs of split devices in its target, but
        # not in its `exclude`: that one it resolves like the rest.
        _collect_target(target.get(_EXCLUDE_KEY), key, found, exclude=False)

    if node.get(_CONDITION_KEY) == _LOCATION_CONDITION:
        _collect_target(node.get(_TARGET_KEY), key, found, exclude=True)

    if isinstance(strategy := node.get(_STRATEGY_KEY), dict):
        _collect_strategy_targets(strategy, key, found)


def _collect_targets_resolved_elsewhere(
    node: dict[str, Any], key: str, found: set[str]
) -> None:
    """Collect the IDs under ``key`` in targets Home Assistant or a card resolves."""
    # A performed action hands its `target` to Home Assistant, which resolves
    # it to the entities to act on, and its `exclude` to take some out again.
    # Its `data` goes to the action as is, and names no target. Read off the
    # action itself, like the actions above. The call-service row of the
    # entities card passes its `data` only, so a `target` on one is never used.
    if (
        isinstance(action_type := node.get("action"), str)
        and action_type in _PERFORM_ACTION_TYPES
    ):
        _collect_target(node.get(_TARGET_KEY), key, found, exclude=True)

    if isinstance(node_type := node.get("type"), str):
        if node_type in _BUTTON_ELEMENT_TYPES:
            _collect_button_element_target(node, key, found)
        elif node_type == _LOGBOOK_CARD_TYPE:
            _collect_target(_logbook_target(node), key, found, exclude=True)


def _walk_targets(
    node: Any, key: str, found: set[str], *, browser_only: bool = False
) -> None:
    """Recursively collect the IDs under ``key`` in the targets the frontend reads."""
    if isinstance(node, list):
        for item in node:
            _walk_targets(item, key, found, browser_only=browser_only)
        return

    if not isinstance(node, dict):
        return

    _collect_node_targets(node, key, found, browser_only=browser_only)

    for child in _worth_descending_into(node):
        _walk_targets(child, key, found, browser_only=browser_only)


@per_dashboard_node
def extract_devices_from_dashboard_node(node: Any) -> set[str]:
    """Return the devices targeted anywhere in a dashboard node."""
    devices: set[str] = set()
    _walk_targets(node, "device_id", devices)
    return devices


# Home Assistant split devices that belonged to several config entries in
# 2026.10, and the ID such a device had still resolves to the new ones in an
# action, until 2027.8. The logbook card looks those up too. The browser does
# not anywhere else: the entities strategy and the location condition resolve
# their target against the devices it holds, and the device strategy looks
# its device up there as is. An old ID finds nothing in those, and the
# section or the condition comes up empty.
@per_dashboard_node
def extract_devices_the_browser_looks_up(node: Any) -> set[str]:
    """Return the devices a dashboard node has the browser look up itself."""
    devices: set[str] = set()
    _walk_targets(node, "device_id", devices, browser_only=True)
    return devices


@per_dashboard_node
def extract_targeted_floors_from_dashboard_node(node: Any) -> set[str]:
    """Return the floors targeted anywhere in a dashboard node.

    Only where the frontend reads a target, unlike
    `extract_floors_from_dashboard_node`, which also takes the floors the
    areas strategy orders: one it does not find there only moves.
    """
    floors: set[str] = set()
    _walk_targets(node, _FLOOR_ID_KEY, floors)
    return floors


@per_dashboard_node
def extract_targeted_labels_from_dashboard_node(node: Any) -> set[str]:
    """Return the labels targeted anywhere in a dashboard node.

    Only where the frontend reads a target, unlike
    `extract_labels_from_dashboard_node`, which takes a `label_id` wherever
    it sits, for finding what uses a label.
    """
    labels: set[str] = set()
    _walk_targets(node, _LABEL_ID_KEY, labels)
    return labels


# A navigate action sends the browser to its `navigation_path`. Read off the
# action itself, like the actions above, so `tap_action`, `hold_action` and
# whatever a custom card calls the same shape are all covered.
_NAVIGATE_ACTION = "navigate"
_NAVIGATION_PATH_KEY = "navigation_path"

# The area card still takes a `navigation_path` of its own, from before it had
# a tap action. The frontend only turns it into one when the card has no
# `tap_action`, so one that does never uses it.
_AREA_CARD_TYPE = "area"

# What a performed action hands to Home Assistant is the action's business,
# not the dashboard's: a `navigation_path` in there navigates nowhere.
_PERFORMED_ACTIONS = frozenset({"call-service", "perform-action"})
_PERFORMED_ACTION_PAYLOAD_KEYS = frozenset({"data", "service_data", "target"})


def _walk_navigation(node: Any, paths: set[str]) -> None:
    """Recursively collect where a configuration node navigates to."""
    if isinstance(node, list):
        for item in node:
            _walk_navigation(item, paths)
        return

    if not isinstance(node, dict):
        return

    navigates = node.get("action") == _NAVIGATE_ACTION or (
        node.get("type") == _AREA_CARD_TYPE
        and node.get("tap_action") in _JAVASCRIPT_FALSY
    )
    if navigates and isinstance(path := node.get(_NAVIGATION_PATH_KEY), str):
        paths.add(path)

    if (
        isinstance(action_type := node.get("action"), str)
        and action_type in _PERFORMED_ACTIONS
    ):
        node = {
            key: value
            for key, value in node.items()
            if key not in _PERFORMED_ACTION_PAYLOAD_KEYS
        }

    for child in _worth_descending_into(node):
        _walk_navigation(child, paths)


@per_dashboard_node
def extract_navigation_paths_from_dashboard_node(node: Any) -> set[str]:
    """Return the paths navigated to anywhere in a dashboard node."""
    paths: set[str] = set()
    _walk_navigation(node, paths)
    return paths


# Every card, row, badge, element and view of the frontend's own takes its
# icon under this one key.
_ICON_KEY = "icon"


def _walk_icons(node: Any, icons: set[str], *, in_custom: bool) -> None:
    """Recursively collect the icons a configuration node shows.

    A third-party card draws its own config, and can do anything with an
    `icon` it is handed, so that is its business. Whatever has a `type` of
    the frontend's own inside one, like a card in a custom stack, is drawn by
    the frontend again and is looked at.
    """
    if isinstance(node, list):
        for item in node:
            _walk_icons(item, icons, in_custom=in_custom)
        return

    if not isinstance(node, dict):
        return

    if isinstance(node_type := node.get("type"), str):
        in_custom = node_type.startswith(_CUSTOM_PREFIX)

    if not in_custom and isinstance(icon := node.get(_ICON_KEY), str):
        icons.add(icon)

    # What a performed action hands to Home Assistant is the action's own
    # data, not something the dashboard draws.
    if (
        isinstance(action_type := node.get("action"), str)
        and action_type in _PERFORMED_ACTIONS
    ):
        node = {
            key: value
            for key, value in node.items()
            if key not in _PERFORMED_ACTION_PAYLOAD_KEYS
        }

    for child in _worth_descending_into(node):
        _walk_icons(child, icons, in_custom=in_custom)


@per_dashboard_node
def extract_icons_from_dashboard_node(node: Any) -> set[str]:
    """Return the icons shown anywhere in a dashboard node."""
    icons: set[str] = set()
    _walk_icons(node, icons, in_custom=False)
    return icons


# Whatever a template or a card's own variables turn into is not known until
# they run. Jinja (a comment too), button-card's `[[[ ]]]`, decluttering-card's
# `[[ ]]` and config-template-card's `${ }`. Only the opening is asked for: a
# half-written one is nothing to judge either.
TEMPLATE_MARKERS = ("{{", "{%", "{#", "[[", "${")

# The core cards that put on the theme their `theme` names, each with its own
# call to `applyThemesOnElement` in `src/panels/lovelace/cards`. The entity
# button and the sensor card are the button and the entity card under another
# name, the shopping list is the to-do list. Every other card leaves the key
# alone, so a name there that is gone changes nothing.
_CARDS_WITH_THEME = frozenset(
    {
        "alarm-panel",
        "button",
        "calendar",
        "entities",
        "entity",
        "entity-button",
        "gauge",
        "glance",
        "humidifier",
        "light",
        "logbook",
        "markdown",
        "media-control",
        "picture",
        "picture-elements",
        "picture-entity",
        "picture-glance",
        "plant-status",
        "sensor",
        "shopping-list",
        "statistic",
        "thermostat",
        "todo-list",
        "weather-forecast",
    }
)

# The core cards that put the cards in their `cards` on the dashboard. Any
# other card leaves such a key alone.
_CARDS_WITH_CARDS = frozenset({"grid", "horizontal-stack", "vertical-stack"})

# The conditional card puts the one card in its `card` on the dashboard.
_CONDITIONAL_CARD = "conditional"

# The entity filter card hands its rows to an entities card, unless its own
# `card` names another type.
_ENTITY_FILTER_CARD = "entity-filter"
_ENTITY_FILTER_DEFAULT_CARD = "entities"

# The two parts of a sections view that each hold a card.
_VIEW_PARTS_WITH_A_CARD = ("header", "footer")

# The view layouts, as the frontend's `getViewType` picks them. The cards of a
# sections view are only shown while editing, to be moved into a section.
_MASONRY_VIEW = "masonry"
_VIEWS_WITH_CARDS = frozenset({_MASONRY_VIEW, "sidebar"})
_PANEL_VIEW = "panel"
_SECTIONS_VIEW = "sections"

# The one section layout the frontend draws. A section without a type gets it,
# any other core type turns into an error card that shows none of its content.
_GRID_SECTION = "grid"


def view_layout(view: dict[str, Any]) -> Any:
    """Return the layout the frontend picks for a view.

    Its `getViewType` asks JavaScript whether each key is set, and to
    JavaScript an empty list is: `sections: []` makes a sections view.
    """
    if (view_type := view.get("type")) not in _JAVASCRIPT_FALSY:
        return view_type
    if view.get("panel") not in _JAVASCRIPT_FALSY:
        return _PANEL_VIEW
    if view.get("sections") not in _JAVASCRIPT_FALSY:
        return _SECTIONS_VIEW
    if view.get("cards") not in _JAVASCRIPT_FALSY:
        return _MASONRY_VIEW
    return _SECTIONS_VIEW


def _collect_theme(node: dict[str, Any], themes: set[str]) -> None:
    """Collect the theme a dashboard node names, if it names one.

    The frontend looks the name up exactly as written, spaces and all. Only
    an empty one is no theme at all, and a template is no name until it runs.
    """
    if (
        isinstance(theme := node.get("theme"), str)
        and theme
        and not any(marker in theme for marker in TEMPLATE_MARKERS)
    ):
        themes.add(theme)


def _collect_card_themes(card: Any, themes: set[str]) -> None:
    """Collect the themes a core card, and the cards in it, put on."""
    if not isinstance(card, dict) or not isinstance(card_type := card.get("type"), str):
        return

    # What a custom card does with a `theme`, or with the cards it holds, is
    # its own business.
    if card_type.startswith(_CUSTOM_PREFIX):
        return

    if card_type in _CARDS_WITH_THEME:
        _collect_theme(card, themes)

    # The stacks and the grid hold cards, the conditional and the entity
    # filter card hold one.
    if card_type in _CARDS_WITH_CARDS:
        _collect_cards_themes(card.get("cards"), themes)
    elif card_type == _CONDITIONAL_CARD:
        _collect_card_themes(card.get("card"), themes)
    elif card_type == _ENTITY_FILTER_CARD and isinstance(
        inner_card := card.get("card"), dict
    ):
        _collect_card_themes(
            {"type": _ENTITY_FILTER_DEFAULT_CARD, **inner_card}, themes
        )


def _collect_cards_themes(cards: Any, themes: set[str]) -> None:
    """Collect the themes a list of cards puts on."""
    if not isinstance(cards, list):
        return

    for card in cards:
        _collect_card_themes(card, themes)


def _collect_section_themes(sections: Any, themes: set[str]) -> None:
    """Collect the themes a list of sections, and what is in them, put on.

    The section wrapper puts on a section's theme whatever its type, so a
    custom section's own theme counts, and the cards and sections in it are
    left to it. Only the grid layout draws what is in it. A strategy section
    makes its config when it opens, so none of it is known up front.
    """
    if not isinstance(sections, list):
        return

    for section in sections:
        if not isinstance(section, dict) or "strategy" in section:
            continue

        _collect_theme(section, themes)
        if (section.get("type") or _GRID_SECTION) == _GRID_SECTION:
            _collect_cards_themes(section.get("cards"), themes)
            _collect_section_themes(section.get("sections"), themes)


@per_dashboard_node
def extract_themes_from_dashboard_view(view: Any) -> set[str]:
    """Return the themes a view, its sections and its core cards put on.

    The view container puts on a view's theme whatever its type, so a custom
    view's own theme counts, and what is in it does not. A strategy view makes
    its config when it opens, so none of it is known up front.
    """
    themes: set[str] = set()
    if not isinstance(view, dict) or "strategy" in view:
        return themes

    _collect_theme(view, themes)
    if _is_custom(view):
        return themes

    # Each layout only draws its own part of the config. Whatever another
    # layout would use is left lying around and changes nothing.
    view_type = view_layout(view)
    if view_type in _VIEWS_WITH_CARDS:
        _collect_cards_themes(view.get("cards"), themes)
    elif view_type == _PANEL_VIEW and isinstance(cards := view.get("cards"), list):
        # A panel view shows its first card, and only warns about the rest.
        _collect_cards_themes(cards[:1], themes)
    elif view_type == _SECTIONS_VIEW:
        _collect_section_themes(view.get("sections"), themes)
        if isinstance(sidebar := view.get("sidebar"), dict):
            _collect_section_themes(sidebar.get("sections"), themes)

        for part in _VIEW_PARTS_WITH_A_CARD:
            if isinstance(holder := view.get(part), dict):
                _collect_card_themes(holder.get("card"), themes)

    return themes


# What `Number()` and `trim()` in JavaScript take for whitespace: tab, line
# and form feeds, the byte order mark, every space separator and the line
# terminators. Python's own `\s` and `strip()` take a few more, like the
# separators `\x1c` to `\x1f`, that JavaScript leaves in place.
_JAVASCRIPT_WHITESPACE_CHARACTERS = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
    "\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)
_JAVASCRIPT_DECIMAL = re.compile(
    r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
)
_JAVASCRIPT_PREFIXED = re.compile(r"0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+")
_JAVASCRIPT_INFINITY = {"Infinity": 1, "+Infinity": 1, "-Infinity": -1}


def javascript_trim(text: str) -> str:
    """Return a string the way `trim()` in JavaScript leaves it."""
    return text.strip(_JAVASCRIPT_WHITESPACE_CHARACTERS)


def javascript_number(text: str) -> float | None:
    """Return what `Number()` in JavaScript makes of a string, None for NaN.

    Python's `float()` is no stand in: it takes `nan`, `inf` in any case and
    underscores, all of which are NaN to JavaScript.
    """
    text = javascript_trim(text)
    if not text:
        return 0.0

    if (sign := _JAVASCRIPT_INFINITY.get(text)) is not None:
        return sign * float("inf")

    if _JAVASCRIPT_PREFIXED.fullmatch(text):
        # Too big for a float is Infinity to JavaScript, an error to Python.
        try:
            return float(int(text, 0))
        except OverflowError:
            return float("inf")

    if _JAVASCRIPT_DECIMAL.fullmatch(text):
        return float(text)

    return None
