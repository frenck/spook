# pylint: disable=duplicate-code  # Mirrors test_unknown_attribute_references by design.
"""Tests for the Lovelace unknown state references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.components.recorder.common import (
    async_wait_recording_done,
)

from homeassistant.components.light import LightEntity
from homeassistant.components.switch import SwitchEntity

from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_state_references import (
    SpookRepair,
)
from custom_components.spook.repairs import LookOutcome
from tests.entity_objects import NumericSensor, give_entity_objects
from tests.ectoplasms.lovelace.repairs.dashboard_helpers import (
    NOTHING_TO_LOOK_AT,
    ONLY_UNREADABLE,
    async_assert_waits_for_the_recorder,
    async_last_look_on,
    dashboard,
    stored,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

ISSUE = "lovelace_unknown_state_references_lovelace"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(
    recorder_db_url: str,
    enable_custom_integrations: None,
) -> None:
    """Prepare the recorder's database before Home Assistant starts."""
    _ = recorder_db_url, enable_custom_integrations


async def _states_found(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, *cards: Any, **view: Any
) -> str | None:
    """Inspect a dashboard with these cards, and return the states reported."""
    repair = SpookRepair(hass)
    repair._dashboards = {"lovelace": dashboard(*cards, **view)}  # noqa: SLF001
    await repair.async_inspect()

    if (issue := async_issue_about(issue_registry, ISSUE)) is None:
        return None
    assert issue.translation_placeholders
    return issue.translation_placeholders["states"]


def _kitchen_light(hass: HomeAssistant) -> None:
    """Make a light its domain holds, which is off right now."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")


def _visible_when(**condition: Any) -> dict[str, Any]:
    """Return a card shown only when a condition passes."""
    return {
        "type": "button",
        "entity": "light.kitchen",
        "visibility": [condition],
    }


async def test_visibility_condition_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a visibility condition checking a state never had is reported."""
    _kitchen_light(hass)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": dashboard(
            _visible_when(condition="state", entity="light.kitchen", state="On")
        )
    }
    await repair.async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_key == "lovelace_unknown_state_references"
    assert issue.translation_placeholders == {
        "dashboard": "Overview",
        "edit": "/lovelace/kitchen?edit=1",
        "states": "- `On` for `light.kitchen` (did you mean `on`?)",
    }


async def test_known_state_is_fine(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state the entity can be in is not reported."""
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            _visible_when(condition="state", entity="light.kitchen", state="on"),
        )
        is None
    )


@pytest.mark.parametrize(
    "condition",
    [
        # Nested in every logical condition, `conditions` a list or one.
        {
            "condition": "or",
            "conditions": [
                {
                    "condition": "and",
                    "conditions": {"entity": "light.kitchen", "state": "On"},
                }
            ],
        },
        {
            "condition": "not",
            "conditions": [{"entity": "light.kitchen", "state": "On"}],
        },
        # `state_not` when there is no `state`.
        {"condition": "state", "entity": "light.kitchen", "state_not": "On"},
        # The core shape, with `entity_id`.
        {"condition": "state", "entity_id": "light.kitchen", "state": ["off", "On"]},
        # The old shape, without `condition`.
        {"entity": "light.kitchen", "state": "On"},
        # No entity: the card's own.
        {"condition": "state", "state": "On"},
        # An empty `entity_id` falls through to `entity`, like `||` does.
        {
            "condition": "state",
            "entity_id": "",
            "entity": "light.kitchen",
            "state": "On",
        },
    ],
)
async def test_every_condition_shape_is_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, condition: dict[str, Any]
) -> None:
    """Test each way the frontend reads a state condition is read the same."""
    _kitchen_light(hass)

    found = await _states_found(
        hass,
        issue_registry,
        {"type": "button", "entity": "light.kitchen", "visibility": [condition]},
    )

    assert found == "- `On` for `light.kitchen` (did you mean `on`?)"


@pytest.mark.parametrize(
    "condition",
    [
        # `state` goes first; `state_not` is not looked at then.
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": "on",
            "state_not": "On",
        },
        # With an attribute, the value is that attribute's.
        {
            "condition": "state",
            "entity": "light.kitchen",
            "attribute": "color_mode",
            "state": "On",
        },
        # Switched off, or switched by a template only core can read.
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": "On",
            "enabled": False,
        },
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": "On",
            "enabled": "{{ true }}",
        },
        # Templates and placeholders are worked out while running.
        {"condition": "state", "entity": "light.kitchen", "state": "{{ 'On' }}"},
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": "[[[ return 'On' ]]]",
        },
        {"condition": "state", "entity": "light.kitchen", "state": "${'On'}"},
        # Two different entities: old frontends read `entity`, new ones
        # `entity_id`.
        {
            "condition": "state",
            "entity_id": "light.kitchen",
            "entity": "light.hallway",
            "state": "On",
        },
        # Not a state condition at all.
        {"condition": "numeric_state", "entity": "light.kitchen", "above": "On"},
        {
            "condition": "template",
            "value_template": "{{ is_state('light.kitchen', 'On') }}",
        },
    ],
)
async def test_what_the_frontend_does_not_compare_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, condition: dict[str, Any]
) -> None:
    """Test a condition that does not compare with that state is not judged."""
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            {"type": "button", "entity": "light.kitchen", "visibility": [condition]},
        )
        is None
    )


async def test_section_hands_nothing_to_its_conditions(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a section's conditions never take an entity, whatever it says."""
    _kitchen_light(hass)
    section = {
        "type": "grid",
        "entity": "light.kitchen",
        "cards": [],
        "visibility": [{"condition": "state", "state": "On"}],
    }

    assert await _states_found(hass, issue_registry, sections=[section]) is None


async def test_conditional_card_hands_nothing_to_its_conditions(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the conditional card's conditions never take an entity."""
    _kitchen_light(hass)
    card = {
        "type": "conditional",
        "entity": "light.kitchen",
        "conditions": [{"condition": "state", "state": "On"}],
        "card": {"type": "tile", "entity": "light.kitchen"},
    }

    assert await _states_found(hass, issue_registry, card) is None


@pytest.mark.parametrize(
    "card",
    [
        {
            "type": "conditional",
            "conditions": [{"entity": "light.kitchen", "state": "On"}],
            "card": {"type": "tile", "entity": "light.kitchen"},
        },
        {
            "type": "entities",
            "entities": [
                {
                    "type": "conditional",
                    "conditions": [{"entity": "light.kitchen", "state_not": "On"}],
                    "row": {"entity": "light.kitchen"},
                }
            ],
        },
        {
            "type": "picture-elements",
            "image": "/local/floorplan.png",
            "elements": [
                {
                    "type": "conditional",
                    "conditions": [
                        {"condition": "state", "entity": "light.kitchen", "state": "On"}
                    ],
                    "elements": [],
                }
            ],
        },
        # The image of a picture card, picked by state.
        {
            "type": "picture-entity",
            "entity": "light.kitchen",
            "state_image": {"on": "/local/on.png", "On": "/local/oops.png"},
        },
        {
            "type": "picture-elements",
            "image": "/local/floorplan.png",
            "elements": [
                {
                    "type": "image",
                    "entity": "light.kitchen",
                    "state_filter": {"On": "brightness(110%)"},
                }
            ],
        },
        # A heading badge hands its entity to its own conditions.
        {
            "type": "heading",
            "badges": [
                {
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        # Spook's badges card holds badges the way a view does.
        {
            "type": "custom:spook-badges-card",
            "badges": [
                {
                    "type": "entity",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        # One condition on its own, which the frontend wraps in a list.
        {
            "type": "custom:spook-badges-card",
            "badges": [
                {
                    "type": "entity",
                    "entity": "light.kitchen",
                    "visibility": {"condition": "state", "state": "On"},
                }
            ],
        },
        # The card reads the visibility of a custom badge in it too, with
        # the badge's entity.
        {
            "type": "custom:spook-badges-card",
            "badges": [
                {
                    "type": "custom:mushroom-template-badge",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        # An entity filter badge in the card is a badge: its conditions go
        # before a state filter an entity has of its own.
        {
            "type": "custom:spook-badges-card",
            "badges": [
                {
                    "type": "entity-filter",
                    "conditions": [{"condition": "state", "state": "On"}],
                    "entities": [{"entity": "light.kitchen", "state_filter": ["on"]}],
                }
            ],
        },
        # The badges card's own conditions, which Home Assistant reads like
        # those of any card.
        {
            "type": "custom:spook-badges-card",
            "badges": ["sun.sun"],
            "visibility": [
                {"condition": "state", "entity": "light.kitchen", "state": "On"}
            ],
        },
        {
            "type": "custom:spook-badges-card",
            "badges": ["sun.sun"],
            "visibility": {
                "condition": "state",
                "entity": "light.kitchen",
                "state": "On",
            },
        },
        # Home Assistant reads the visibility of a custom card like that of
        # any card, with the card's own entity, wherever it puts one.
        {
            "type": "custom:button-card",
            "entity": "light.kitchen",
            "visibility": [{"condition": "state", "state": "On"}],
        },
        {
            "type": "vertical-stack",
            "cards": [
                {
                    "type": "custom:button-card",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        {
            "type": "conditional",
            "conditions": [],
            "card": {
                "type": "custom:button-card",
                "visibility": [
                    {"condition": "state", "entity": "light.kitchen", "state": "On"}
                ],
            },
        },
        # And that of a custom badge in a heading card.
        {
            "type": "heading",
            "badges": [
                {
                    "type": "custom:mushroom-template-badge",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
    ],
)
async def test_every_place_a_state_is_compared_is_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test the conditional cards, rows, elements and state pictures are read."""
    _kitchen_light(hass)

    found = await _states_found(hass, issue_registry, card)

    assert found == "- `On` for `light.kitchen` (did you mean `on`?)"


@pytest.mark.parametrize(
    "card",
    [
        # Only the visibility of a custom card is read, nothing in it.
        {
            "type": "custom:button-card",
            "entity": "light.kitchen",
            "custom_fields": {
                "lamp": {
                    "card": {
                        "type": "conditional",
                        "conditions": [{"entity": "light.kitchen", "state": "On"}],
                        "card": {"type": "tile", "entity": "light.kitchen"},
                    }
                }
            },
        },
        {
            "type": "custom:stack-in-card",
            "cards": [_visible_when(condition="state", state="On")],
        },
        # A custom row or element is in no wrapper that reads its visibility.
        {
            "type": "entities",
            "entities": [
                {
                    "type": "custom:slider-entity-row",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        {
            "type": "picture-elements",
            "image": "/local/floorplan.png",
            "elements": [
                {
                    "type": "custom:hui-element",
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                }
            ],
        },
        # A custom badge in Spook's badges card is still its author's, all
        # but its visibility.
        {
            "type": "custom:spook-badges-card",
            "badges": [
                {
                    "type": "custom:mushroom-template-badge",
                    "entity": "light.kitchen",
                    "state_image": {"On": "/local/on.png"},
                }
            ],
        },
    ],
)
async def test_custom_cards_are_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test a custom card, and anything inside one, is never judged."""
    _kitchen_light(hass)

    assert await _states_found(hass, issue_registry, card) is None


async def test_custom_view_visibility_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the visibility of a custom view is not read as that of a card.

    No wrapper reads the visibility of a view, so it is its author's. The
    same condition on a custom card is read, see above.
    """
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            type="custom:grid-layout",
            visibility=[
                {"condition": "state", "entity": "light.kitchen", "state": "On"}
            ],
        )
        is None
    )


@pytest.mark.parametrize(
    "badge",
    [
        {
            "type": "entity",
            "entity": "light.kitchen",
            "visibility": [{"condition": "state", "state": "On"}],
        },
        # Home Assistant reads the visibility of a custom badge like that of
        # any badge, with the badge's own entity (`hui-badge`).
        {
            "type": "custom:mushroom-template-badge",
            "entity": "light.kitchen",
            "visibility": [{"condition": "state", "state": "On"}],
        },
        # The entity filter badge in a view is known to be the badge.
        {
            "type": "entity-filter",
            "conditions": [{"condition": "state", "state": "On"}],
            "entities": [{"entity": "light.kitchen", "state_filter": ["on"]}],
        },
    ],
)
async def test_view_badges_are_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, badge: dict[str, Any]
) -> None:
    """Test the badges of a view are read as badges, custom ones too."""
    _kitchen_light(hass)

    assert await _states_found(hass, issue_registry, badges=[badge]) == (
        "- `On` for `light.kitchen` (did you mean `on`?)"
    )


@pytest.mark.parametrize(
    "card",
    [
        # What an action hands on is no card, whatever it looks like.
        {
            "type": "button",
            "entity": "light.kitchen",
            "tap_action": {
                "action": "perform-action",
                "perform_action": "browser_mod.popup",
                "data": {
                    "entity": "light.kitchen",
                    "visibility": [{"condition": "state", "state": "On"}],
                },
            },
        },
        {
            "type": "tile",
            "entity": "light.kitchen",
            "icon_tap_action": {
                "action": "fire-dom-event",
                "browser_mod": {
                    "service": "browser_mod.popup",
                    "data": {
                        "content": {
                            "type": "conditional",
                            "conditions": [{"entity": "light.kitchen", "state": "On"}],
                            "card": {"type": "tile", "entity": "light.kitchen"},
                        }
                    },
                },
            },
        },
        # Nor what a row running an action hands on.
        {
            "type": "entities",
            "entities": [
                {
                    "type": "call-service",
                    "name": "Kitchen",
                    "action": "light.turn_on",
                    "data": {
                        "entity": "light.kitchen",
                        "visibility": [{"condition": "state", "state": "On"}],
                    },
                }
            ],
        },
        # A heading card has no entity filter badge: it shows an error.
        {
            "type": "heading",
            "badges": [
                {
                    "type": "entity-filter",
                    "conditions": [{"condition": "state", "state": "On"}],
                    "entities": ["light.kitchen"],
                }
            ],
        },
    ],
)
async def test_what_is_no_card_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test the settings of an action, or of a badge that is not there, are not read."""
    _kitchen_light(hass)

    assert await _states_found(hass, issue_registry, card) is None


async def test_a_badge_with_a_type_that_is_no_text_does_not_stop_the_look(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a broken badge is skipped, and the badge next to it still read."""
    _kitchen_light(hass)

    card = {
        "type": "custom:spook-badges-card",
        "badges": [
            {"type": ["entity"], "entity": "light.kitchen", "state_content": "x"},
            {
                "entity": "light.kitchen",
                "visibility": [{"condition": "state", "state": "On"}],
            },
        ],
    }

    assert await _states_found(hass, issue_registry, card) == (
        "- `On` for `light.kitchen` (did you mean `on`?)"
    )


async def test_entity_that_does_not_exist_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a missing entity is the unknown entity repair's business."""
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            _visible_when(condition="state", entity="light.gone", state="On"),
        )
        is None
    )


def _entity_filter(*entities: Any, **filters: Any) -> dict[str, Any]:
    """Return an entity filter card."""
    return {"type": "entity-filter", "entities": list(entities), **filters}


async def test_shared_filter_is_reported_when_no_entity_can_pass(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a filter for all entities, that none of them can ever pass."""
    _kitchen_light(hass)
    give_entity_objects(hass, "switch.kettle", kind=SwitchEntity)
    hass.states.async_set("switch.kettle", "off")

    found = await _states_found(
        hass,
        issue_registry,
        _entity_filter("light.kitchen", "switch.kettle", state_filter=["On"]),
    )

    assert found == (
        "- `On` for `light.kitchen` (did you mean `on`?)\n"
        "- `On` for `switch.kettle` (did you mean `on`?)"
    )


async def test_shared_filter_one_entity_can_pass_is_fine(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a filter is fine as long as one of its entities can pass it.

    A sensor can be in any state, so `On` is something it might well be.
    """
    _kitchen_light(hass)
    hass.states.async_set("sensor.mode", "On")

    assert (
        await _states_found(
            hass,
            issue_registry,
            _entity_filter(
                "light.kitchen",
                "sensor.mode",
                conditions=[{"condition": "state", "state": "On"}],
            ),
        )
        is None
    )


@pytest.mark.parametrize(
    "card",
    [
        # Its own filter.
        _entity_filter({"entity": "light.kitchen", "state_filter": ["On"]}),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "==", "value": "On"}],
            }
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "not in", "value": ["off", "On"]}],
            }
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "conditions": [{"condition": "state", "state": "On"}],
            }
        ),
    ],
)
async def test_entity_filter_shapes_are_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test each shape of an entity filter is read."""
    _kitchen_light(hass)

    found = await _states_found(hass, issue_registry, card)

    assert found == "- `On` for `light.kitchen` (did you mean `on`?)"


@pytest.mark.parametrize(
    "card",
    [
        # Text with `in` is a substring check.
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "in", "value": "On"}],
            }
        ),
        # Compared by order or pattern, or not at all.
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "regex", "value": "On"}],
            }
        ),
        _entity_filter({"entity": "light.kitchen", "state_filter": [{"value": "On"}]}),
        # The value of an attribute.
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [
                    {"operator": "==", "attribute": "mode", "value": "On"}
                ],
            }
        ),
        # The card takes its own state filter, the badge the conditions.
        _entity_filter(
            {"entity": "light.kitchen", "state_filter": ["On"]},
            conditions=[{"condition": "state", "state": "On"}],
        ),
    ],
)
async def test_entity_filter_not_comparing_the_state_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test a filter that does not compare with the state as written is not read."""
    _kitchen_light(hass)

    assert await _states_found(hass, issue_registry, card) is None


@pytest.mark.parametrize("filter_key", ["conditions", "state_filter"])
@pytest.mark.parametrize("place", ["card", "badge"])
async def test_entity_filter_own_empty_filter_is_not_the_shared_one(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    filter_key: str,
    place: str,
) -> None:
    """Test an entity with an empty filter of its own does not get the shared one.

    The frontend only falls back on a missing filter (`??`), and an empty
    list is no such thing. The shared filter applies to the kettle alone.
    """
    _kitchen_light(hass)
    give_entity_objects(hass, "switch.kettle", kind=SwitchEntity)
    hass.states.async_set("switch.kettle", "off")
    shared = (
        [{"condition": "state", "state": "On"}]
        if filter_key == "conditions"
        else ["On"]
    )
    entity_filter = _entity_filter(
        {"entity": "light.kitchen", filter_key: []},
        "switch.kettle",
        **{filter_key: shared},
    )

    if place == "card":
        found = await _states_found(hass, issue_registry, entity_filter)
    else:
        found = await _states_found(hass, issue_registry, badges=[entity_filter])

    assert found == "- `On` for `switch.kettle` (did you mean `on`?)"


async def _recorded_kitchen_light(hass: HomeAssistant) -> None:
    """Make a light the recorder has the whole history of: on, then off."""
    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.kitchen", "off")
    await async_wait_recording_done(hass)


@pytest.mark.usefixtures("recorder_mock")
async def test_state_never_had_is_reported_from_history(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state outside of the set is reported with the whole history."""
    await _recorded_kitchen_light(hass)

    found = await _states_found(
        hass,
        issue_registry,
        _visible_when(condition="state", entity="light.kitchen", state="dimmed"),
    )

    assert found == "- `dimmed` for `light.kitchen`"


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "condition",
    [
        # Compared with the state of that entity too, whatever its domain.
        {"condition": "state", "entity": "light.kitchen", "state": "sensor.wanted"},
        {"entity": "light.kitchen", "state_not": ["off", "select.Mode"]},
        # A missing entity evaluates as unknown, and every entity can be
        # unknown or unavailable.
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": ["unknown", "unavailable"],
        },
        # What YAML hands over as a number or true is not text, and the
        # frontend and core compare those differently.
        {"condition": "state", "entity": "light.kitchen", "state": 0},
        {"condition": "state", "entity": "light.kitchen", "state": True},
        {"condition": "state", "entity": "light.kitchen", "state": [1, False]},
        # Placeholders of the cards that run JavaScript, and Jinja.
        {
            "condition": "state",
            "entity": "light.kitchen",
            "state": "[[[ return 'x' ]]]",
        },
        {"condition": "state", "entity": "light.kitchen", "state": "${state}"},
        {"condition": "state", "entity": "light.kitchen", "state": "{{ 'x' }}"},
    ],
)
async def test_values_the_frontend_does_not_compare_as_written_are_fine(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, condition: dict[str, Any]
) -> None:
    """Test values that are not a written out state are never reported."""
    await _recorded_kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            {"type": "button", "entity": "light.kitchen", "visibility": [condition]},
        )
        is None
    )


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "value",
    ["1.0", " 12 ", "0x1f", "0o17", "0b101", ".5", "1e3", "-Infinity", "Infinity", 3],
)
@pytest.mark.parametrize(
    "as_filter",
    [
        lambda value: value,
        lambda value: {"operator": "==", "value": value},
        lambda value: {"operator": "!=", "value": value},
    ],
    ids=["bare", "equal", "not_equal"],
)
async def test_state_filter_numbers_are_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    value: Any,
    as_filter: Callable[[Any], Any],
) -> None:
    """Test a state filter that is compared as a number is not read."""
    await _recorded_kitchen_light(hass)

    assert (
        await _states_found(
            hass,
            issue_registry,
            _entity_filter(
                {"entity": "light.kitchen", "state_filter": [as_filter(value)]}
            ),
        )
        is None
    )


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize("value", ["NaN", "infinity", "1_0", "0xzz"])
@pytest.mark.parametrize(
    "as_filter",
    [lambda value: value, lambda value: {"operator": "==", "value": value}],
    ids=["bare", "equal"],
)
async def test_state_filter_text_python_reads_as_a_number_is_a_state(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    value: str,
    as_filter: Callable[[Any], Any],
) -> None:
    """Test text that `Number()` makes NaN of is compared as written, so judged.

    Python's `float()` reads `NaN`, `infinity` and `1_0` as numbers, and
    `0xzz` only starts like one.
    """
    await _recorded_kitchen_light(hass)

    found = await _states_found(
        hass,
        issue_registry,
        _entity_filter({"entity": "light.kitchen", "state_filter": [as_filter(value)]}),
    )

    assert found == f"- `{value}` for `light.kitchen`"


@pytest.mark.usefixtures("recorder_mock")
async def test_state_filter_number_in_a_list_is_a_state(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test `"1.0"` in a list is judged: membership compares text, never numbers.

    In a list with nothing the light can be in, so the list is reported.
    """
    await _recorded_kitchen_light(hass)

    found = await _states_found(
        hass,
        issue_registry,
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "in", "value": ["dimmed", "1.0"]}],
            }
        ),
    )

    assert found == "- `1.0` for `light.kitchen`\n- `dimmed` for `light.kitchen`"


async def test_dashboard_saved_meanwhile_is_left_for_the_next_round(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test nothing is reported for a dashboard that changed while looking.

    The entities are asked about in between reading and reporting, and the
    recorder can take its time. Saving a dashboard starts the next round.
    """
    _kitchen_light(hass)
    configs = [
        {"views": [{"cards": [_visible_when(condition="state", state="On")]}]},
        {"views": [{"cards": [_visible_when(condition="state", state="on")]}]},
    ]

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the next version every time it is read."""
        del force
        return configs.pop(0) if len(configs) > 1 else configs[0]

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=async_load
        )
    }
    await repair.async_inspect()

    assert async_issue_about(issue_registry, ISSUE) is None


async def test_fixed_is_cleared(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the issue goes once the entity turns out to be in that state."""
    _kitchen_light(hass)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": dashboard(_visible_when(condition="state", state="On"))
    }
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(issue_registry, ISSUE)

    hass.states.async_set("light.kitchen", "On")
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(issue_registry, ISSUE) is None


async def test_not_before_the_recorder_settles(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test nothing is looked at until a while after starting."""
    _kitchen_light(hass)

    await async_assert_waits_for_the_recorder(
        hass,
        issue_registry,
        SpookRepair,
        ISSUE,
        _visible_when(condition="state", state="On"),
    )


async def test_draft_card_is_checked_for_states(hass: HomeAssistant) -> None:
    """Test a draft dashboard card gets the same answer as the repair."""
    _kitchen_light(hass)

    found = await async_check_draft(
        hass, "dashboard", _visible_when(condition="state", state="On")
    )

    assert found == {"states": ["light.kitchen:On (did you mean on?)"]}


@pytest.mark.usefixtures("recorder_mock")
async def test_a_number_shaped_like_an_entity_id_is_still_a_state(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test `"1.0"` is judged: the frontend reads it as a number, not an entity.

    It has the shape of an entity ID, but the frontend only looks a value up
    as an entity when it is no number.
    """
    await _recorded_kitchen_light(hass)

    found = await _states_found(
        hass,
        issue_registry,
        _visible_when(condition="state", entity="light.kitchen", state="1.0"),
    )

    assert found == "- `1.0` for `light.kitchen`"


@pytest.mark.parametrize(
    "dashboards", NOTHING_TO_LOOK_AT.values(), ids=NOTHING_TO_LOOK_AT.keys()
)
async def test_dashboards_without_anything_are_nothing_to_look_at(
    hass: HomeAssistant, dashboards: dict[str | None, SimpleNamespace]
) -> None:
    """Test a home whose dashboards hold no views has nothing to judge."""
    outcome = await async_last_look_on(SpookRepair(hass), dashboards)

    assert outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_a_dashboard_with_nothing_wrong_is_fine(hass: HomeAssistant) -> None:
    """Test a dashboard with a view, and nothing wrong on it, looks fine."""
    dashboards = {
        None: stored(None),
        "fine": stored(
            {"views": [{"cards": [{"type": "markdown", "content": "Hi"}]}]},
            url_path="fine",
        ),
    }

    outcome = await async_last_look_on(SpookRepair(hass), dashboards)

    assert outcome is LookOutcome.FINE


async def test_a_dashboard_that_does_not_load_is_something_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a dashboard that will not load still counts as one that is there.

    It could not be read, which is no home without a dashboard. The look goes
    as it did before a rule could say it had nothing to look at.
    """
    outcome = await async_last_look_on(SpookRepair(hass), ONLY_UNREADABLE)

    assert outcome is LookOutcome.FINE


@pytest.mark.parametrize(
    "content",
    [
        "{{ is_state('light.kitchen', 'On') }}",
        "{% if states('light.kitchen') == 'On' %}Lit{% endif %}",
        "{{ is_state('Light.Kitchen', 'On') }}",
    ],
    ids=["is-state", "equal", "entity-any-case"],
)
async def test_a_state_in_a_markdown_template_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test a markdown card's template holding an entity to a state it is never in.

    Home Assistant renders it false, without a word.
    """
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass, issue_registry, {"type": "markdown", "content": content}
        )
        == "- `On` for `light.kitchen` (did you mean `on`?)"
    )


@pytest.mark.parametrize(
    "content",
    [
        "{{ is_state('light.kitchen', 'on') }}",
        "{{ states('light.kitchen') != 'On' }}",
        "{{ states('light.kitchen') in ['On', 'on'] }}",
        "{{ is_state('light.' ~ 'kitchen', 'On') }}",
        "{{ is_state(config.entity, 'On') }}",
        "{% raw %}{{ is_state('light.kitchen', 'On') }}{% endraw %}",
    ],
    ids=["known", "guard", "list", "worked-out", "config", "raw"],
)
async def test_what_a_markdown_template_is_sure_of_is_all_that_is_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test only one state, held to be just that, of a literal entity is judged."""
    _kitchen_light(hass)

    assert (
        await _states_found(
            hass, issue_registry, {"type": "markdown", "content": content}
        )
        is None
    )


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "card",
    [
        _visible_when(condition="state", entity="light.kitchen", state_not="none"),
        _visible_when(
            condition="state", entity="light.kitchen", state_not=["none", "dimmed"]
        ),
        _visible_when(
            condition="not",
            conditions=[{"condition": "state", "state": "none"}],
        ),
        _visible_when(
            condition="not",
            conditions=[
                {
                    "condition": "or",
                    "conditions": [{"condition": "state", "state": ["none", "dimmed"]}],
                }
            ],
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "!=", "value": "none"}],
            }
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "not in", "value": ["none", "dimmed"]}],
            }
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "in", "value": ["on", "dimmed"]}],
            }
        ),
        _entity_filter(
            "light.kitchen",
            conditions=[{"condition": "state", "state_not": "none"}],
        ),
    ],
)
async def test_guards_and_lists_are_fine(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test a guard, or a list with a state that can happen, is no mistake.

    The frontend compares `state ?? state_not`, the latter turned around,
    and a `not` holds when none of its conditions do (`checkStateCondition`
    and `checkNotCondition` in `src/panels/lovelace/common/validate-condition.ts`).
    An entity filter's `!=` and `not in` hold the state to not be what they
    name (`evaluateStateFilter` in `src/panels/lovelace/common/evaluate-filter.ts`).
    """
    await _recorded_kitchen_light(hass)

    assert await _states_found(hass, issue_registry, card) is None


@pytest.mark.usefixtures("recorder_mock")
@pytest.mark.parametrize(
    "card",
    [
        _visible_when(
            condition="not",
            conditions=[
                {
                    "condition": "not",
                    "conditions": [{"condition": "state", "state": ["home", "open"]}],
                }
            ],
        ),
        _visible_when(
            condition="not",
            conditions=[{"condition": "state", "state_not": ["home", "open"]}],
        ),
        _entity_filter(
            {
                "entity": "light.kitchen",
                "state_filter": [{"operator": "in", "value": ["home", "open"]}],
            }
        ),
    ],
)
async def test_a_list_that_can_never_match_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, card: dict[str, Any]
) -> None:
    """Test a list the state must be in, without a state it can be in, is reported.

    Turned around twice is a list the state must be in again.
    """
    await _recorded_kitchen_light(hass)

    found = await _states_found(hass, issue_registry, card)

    assert found == "- `home` for `light.kitchen`\n- `open` for `light.kitchen`"


async def test_the_same_slip_compared_two_ways_is_one_finding(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a state is the state, however it was compared, in the issue too."""
    _kitchen_light(hass)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": dashboard(
            _visible_when(condition="state", state="On"),
            _visible_when(condition="state", state_not="On"),
        )
    }
    await repair.async_inspect()

    issue = async_issue_about(issue_registry, ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["states"] == (
        "- `On` for `light.kitchen` (did you mean `on`?)"
    )
    found = await async_check_draft(
        hass,
        "dashboard",
        {
            "type": "vertical-stack",
            "cards": [
                _visible_when(condition="state", state="On"),
                _visible_when(condition="state", state_not="On"),
            ],
        },
    )
    assert found == {"states": ["light.kitchen:On (did you mean on?)"]}


@pytest.mark.usefixtures("recorder_mock")
async def test_text_for_a_numeric_sensor_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a card waiting for text from a sensor that is always a number."""
    give_entity_objects(hass, "sensor.fans", kind=NumericSensor)
    hass.states.async_set("sensor.fans", "5")
    await async_wait_recording_done(hass)

    def _card(**condition: Any) -> dict[str, Any]:
        return _visible_when(condition="state", entity="sensor.fans", **condition)

    assert (
        await _states_found(
            hass,
            issue_registry,
            _card(state="Henk"),
            _card(state="7"),
            _card(state_not="Ingrid"),
        )
        == "- `Henk` for `sensor.fans` (which is always a number)"
    )
    found = await async_check_draft(hass, "dashboard", _card(state="Henk"))
    assert found["states"] == ["sensor.fans:Henk (which is always a number)"]
