"""Tests for generic dashboard entity reference extraction."""

from __future__ import annotations

from typing import Any

import pytest

from custom_components.spook.dashboards.extraction import (
    extract_actions_from_dashboard_node,
    extract_areas_from_dashboard_node,
    extract_entities_from_dashboard_node,
    extract_floors_from_dashboard_node,
    extract_labels_from_dashboard_node,
    extract_markdown_areas_from_dashboard_node,
    extract_markdown_entities_from_dashboard_node,
    extract_markdown_not_entity_ids_from_dashboard_node,
    extract_markdown_registry_lookups_from_dashboard_node,
    read_markdown_templates,
)


def test_full_dashboard_walk() -> None:
    """Test entities are collected from views, badges, cards, and sections."""
    config = {
        "views": [
            {
                "path": "home",
                "badges": [
                    "sensor.bare_badge",
                    {"type": "entity", "entity": "sensor.dict_badge"},
                ],
                "cards": [
                    {"type": "entity", "entity": "light.kitchen"},
                    {
                        "type": "entities",
                        "entities": [
                            "switch.a",
                            {"entity": "switch.b", "name": "B"},
                        ],
                    },
                ],
                "sections": [
                    {"cards": [{"type": "entity", "entity": "climate.hvac"}]},
                ],
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "sensor.bare_badge",
        "sensor.dict_badge",
        "light.kitchen",
        "switch.a",
        "switch.b",
        "climate.hvac",
    }


def test_actions_targets_and_service_data() -> None:
    """Test entity references inside actions are collected."""
    config = {
        "type": "button",
        "entity": "light.button",
        "tap_action": {
            "action": "perform-action",
            "target": {"entity_id": ["light.a", "light.b"]},
        },
        "hold_action": {
            "action": "call-service",
            "service_data": {"entity_id": "switch.hold"},
        },
        "double_tap_action": {
            "action": "perform-action",
            "data": {"entity_id": "fan.double"},
        },
    }

    assert extract_entities_from_dashboard_node(config) == {
        "light.button",
        "light.a",
        "light.b",
        "switch.hold",
        "fan.double",
    }


def test_picture_elements_and_nested_stacks() -> None:
    """Test deeply nested elements and stacked cards are reached."""
    config = {
        "type": "vertical-stack",
        "cards": [
            {
                "type": "picture-elements",
                "camera_image": "camera.front",
                "image_entity": "image.map",
                "elements": [
                    {"type": "state-badge", "entity": "sensor.temp"},
                    {
                        "type": "conditional",
                        "conditions": [{"entity": "binary_sensor.cond"}],
                        "elements": [{"type": "icon", "entity": "light.nested"}],
                    },
                ],
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "camera.front",
        "image.map",
        "sensor.temp",
        "binary_sensor.cond",
        "light.nested",
    }


def test_custom_card_structure_is_covered() -> None:
    """Test references in an unknown card structure are still found.

    A generic walk reaches entity keys the old per-card walker never knew
    about.
    """
    config = {
        "type": "custom:my-fancy-card",
        "header": {"widgets": [{"entity": "sensor.custom_nested"}]},
        "extra": {"deeply": {"nested": {"entity_id": "switch.custom"}}},
    }

    assert extract_entities_from_dashboard_node(config) == {
        "sensor.custom_nested",
        "switch.custom",
    }


def test_markdown_and_area_card_keys() -> None:
    """Test markdown entity_ids and area card exclude_entities are collected."""
    config = {
        "views": [
            {
                "cards": [
                    {
                        "type": "markdown",
                        "entity_ids": ["sensor.md_a", "sensor.md_b"],
                    },
                    {
                        "type": "area",
                        "area": "living_room",
                        "exclude_entities": ["light.excluded"],
                    },
                ],
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "sensor.md_a",
        "sensor.md_b",
        "light.excluded",
    }


def test_comma_separated_values_are_split() -> None:
    """Test comma-separated entity IDs are split into individual references."""
    config = {"entity_id": "light.a, light.b ,light.c"}

    assert extract_entities_from_dashboard_node(config) == {
        "light.a",
        "light.b",
        "light.c",
    }


def test_non_reference_keys_and_sources_are_ignored() -> None:
    """Test unrelated keys and geo location sources are not collected."""
    config = {
        "type": "map",
        "theme": "some-theme",
        "title": "My Map",
        "geo_location_sources": ["all", "nws"],
    }

    assert extract_entities_from_dashboard_node(config) == set()


@pytest.mark.parametrize("node", [None, [], {}, "string", 42, {"entity": 5}])
def test_degenerate_nodes_yield_nothing(node: Any) -> None:
    """Test scalar, empty, and malformed nodes produce no references."""
    assert extract_entities_from_dashboard_node(node) == set()


def test_area_references_from_cards_and_strategy() -> None:
    """Test area references are collected from area cards and strategies."""
    config = {
        "views": [
            {
                "strategy": {
                    "type": "areas",
                    "areas_display": {
                        "hidden": ["attic"],
                        "order": ["kitchen", "hallway"],
                    },
                },
            },
            {
                "cards": [
                    {"type": "area", "area": "living_room"},
                    {
                        "type": "button",
                        "tap_action": {
                            "action": "perform-action",
                            "target": {"area_id": ["garage", "shed"]},
                        },
                    },
                ],
            },
        ],
    }

    assert extract_areas_from_dashboard_node(config) == {
        "attic",
        "kitchen",
        "hallway",
        "living_room",
        "garage",
        "shed",
    }


def test_areas_overview_view_strategy_options() -> None:
    """Test the overview view the areas dashboard makes reads the same options."""
    view = {
        "strategy": {
            "type": "areas-overview",
            "areas_options": {
                "office": {
                    "groups_options": {"lights": {"hidden": ["light.office"]}},
                },
            },
        },
    }

    assert extract_areas_from_dashboard_node(view) == {"office"}
    assert extract_entities_from_dashboard_node(view) == {"light.office"}


def test_area_extraction_ignores_unrelated_keys() -> None:
    """Test non-area keys are not collected as area references."""
    config = {"type": "entity", "entity": "sensor.x", "name": "kitchen"}

    assert extract_areas_from_dashboard_node(config) == set()


def test_an_area_on_anything_but_an_area_card_is_a_label() -> None:
    """A custom card is free to call a caption `area`, and one does.

    flex-horseshoe-card prints whatever is under `area` beneath the gauge.
    Only the area card and the area view strategy take `area` as a reference,
    so only a node of that type has one. #1609.
    """
    config = {
        "views": [
            {
                "strategy": {"type": "area", "area": "kitchen"},
            },
            {
                "cards": [
                    {
                        "type": "custom:flex-horseshoe-card",
                        "entities": [
                            {"entity": "sensor.garage_temperature", "area": "Garaj"},
                        ],
                    },
                    {"type": "custom:area-ish-card", "area": "Not an ID"},
                ],
            },
        ],
    }

    assert extract_areas_from_dashboard_node(config) == {"kitchen"}


def test_bubble_card_keys_of_its_own_are_read() -> None:
    """Bubble Card names entities under keys no other card uses.

    A pop-up can open on an entity's state, and a horizontal buttons stack
    numbers its buttons, each with an entity and a motion sensor.
    """
    config = {
        "cards": [
            {
                "type": "custom:bubble-card",
                "card_type": "pop-up",
                "hash": "#kitchen",
                "trigger_entity": "binary_sensor.kitchen_motion",
            },
            {
                "type": "custom:bubble-card",
                "card_type": "horizontal-buttons-stack",
                "1_link": "#kitchen",
                "1_entity": "light.kitchen",
                "1_pir_sensor": "binary_sensor.kitchen_motion_2",
                "12_entity": "light.attic",
                "2_name": "light.not_an_entity_key",
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "binary_sensor.kitchen_motion",
        "binary_sensor.kitchen_motion_2",
        "light.kitchen",
        "light.attic",
    }


def test_bubble_card_paths_that_already_worked_stay_working() -> None:
    """Sub-buttons, in both the old list and the newer groups, are found."""
    config = {
        "cards": [
            {
                "type": "custom:bubble-card",
                "card_type": "button",
                "entity": "light.living_room",
                "sub_button": [{"entity": "sensor.old_style"}],
            },
            {
                "type": "custom:bubble-card",
                "card_type": "button",
                "sub_button": {
                    "main": [{"entity": "sensor.new_style"}],
                    "bottom": [{"entity": "sensor.bottom_row"}],
                },
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "light.living_room",
        "sensor.old_style",
        "sensor.new_style",
        "sensor.bottom_row",
    }


def test_bubble_card_motion_sensors_are_only_bubble_cards() -> None:
    """A key shaped like `1_pir_sensor` is only Bubble Card's on Bubble Card.

    Its numbered `1_entity` ends in `_entity`, and that is read on any custom
    card.
    """
    config = {
        "type": "custom:some-other-card",
        "1_entity": "light.kitchen",
        "1_pir_sensor": "binary_sensor.kitchen_motion",
    }

    assert extract_entities_from_dashboard_node(config) == {"light.kitchen"}


def test_air_quality_card_keys_of_its_own_are_read() -> None:
    """Custom cards name entities under keys ending in `_entity`. #2184."""
    config = {
        "cards": [
            {
                "type": "custom:air-quality-card",
                "co2_entity": "sensor.living_room_co2",
                "pm25_entity": "sensor.living_room_pm25",
                "humidity_entity": "sensor.living_room_humidity",
                "outdoor_pm25_entity": "sensor.outdoor_pm25",
            },
            {
                "type": "custom:air-monitor-card",
                "status_entity": "binary_sensor.purifier_running",
                "battery_entity": "Sensor.Monitor_Battery",
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {
        "sensor.living_room_co2",
        "sensor.living_room_pm25",
        "sensor.living_room_humidity",
        "sensor.outdoor_pm25",
        "binary_sensor.purifier_running",
        "Sensor.Monitor_Battery",
    }


@pytest.mark.parametrize(
    "value",
    [
        "{{ states('sensor.living_room_co2') }}",
        "[[[ return entity.entity_id ]]]",
        "[[co2_sensor]]",
        "config.entity",
        "ppm.co2",
        "carbon_dioxide",
        True,
        400,
        None,
    ],
)
def test_a_custom_card_entity_key_without_an_entity_is_left_alone(
    value: Any,
) -> None:
    """Only something under a known domain counts, the rest is never reported.

    A template, a placeholder, a word or a dotted name under an unknown domain
    is what a card's own key holds just as often as an entity ID.
    """
    config = {"type": "custom:air-quality-card", "co2_entity": value}

    assert extract_entities_from_dashboard_node(config) == set()


def test_entity_keys_are_read_on_the_custom_card_itself_only() -> None:
    """A core card's key, or a key in a dict below a custom card, is not read.

    button-card's `variables` holds whatever somebody named it, and a
    `light_entity` in there is no field of the card.
    """
    config = {
        "cards": [
            {"type": "entity", "co2_entity": "sensor.living_room_co2"},
            {
                "type": "custom:button-card",
                "entity": "light.kitchen",
                "variables": {"light_entity": "light.attic"},
            },
        ],
    }

    assert extract_entities_from_dashboard_node(config) == {"light.kitchen"}


def test_the_mushroom_template_card_area_is_an_area() -> None:
    """Its `area` is the card's area, handed to its templates as an ID."""
    config = {
        "cards": [
            {
                "type": "custom:mushroom-template-card",
                "area": "kitchen",
                "primary": "{{ area_name(area) }}",
            },
            # A template is not an area ID, whatever card it is on.
            {"type": "custom:mushroom-template-card", "area": "{{ 'kitchen' }}"},
        ],
    }

    assert extract_areas_from_dashboard_node(config) == {"kitchen"}


@pytest.mark.parametrize("card_type", [[], {"kind": "gauge"}, None, 42])
def test_a_type_that_is_not_a_string_does_not_stop_the_walk(card_type: Any) -> None:
    """The walk goes into any dict, and some configs have a `type` of their own.

    One that is a list or a dict cannot be looked up by name, and used to end
    the whole search for areas with an error.
    """
    config = {
        "cards": [
            {"type": card_type, "area": "garage"},
            {"type": "area", "area": "kitchen"},
        ],
    }

    assert extract_areas_from_dashboard_node(config) == {"kitchen"}


def test_actions_are_read_off_the_action_not_its_key() -> None:
    """Test every tap, hold and custom card action that performs one is read."""
    node = {
        "cards": [
            {
                "type": "button",
                "tap_action": {
                    "action": "perform-action",
                    "perform_action": "script.goodnight",
                },
                "hold_action": {"action": "call-service", "service": "light.toggle"},
            },
            {
                "type": "custom:mushroom-entity-card",
                "icon_tap_action": {
                    "action": "perform-action",
                    "perform_action": "scene.turn_on",
                },
            },
            {"type": "tile", "tap_action": {"action": "more-info"}},
        ],
    }

    assert extract_actions_from_dashboard_node(node) == {
        "script.goodnight",
        "light.toggle",
        "scene.turn_on",
    }


def test_an_action_is_named_like_the_frontend_reads_it() -> None:
    """Test `perform_action` wins, and `service` is read when it is missing.

    The frontend runs `perform_action || service` for both kinds, so a
    `call-service` written with the new key performs that one.
    """
    node = [
        {
            "action": "perform-action",
            "perform_action": "script.new",
            "service": "script.old",
        },
        {"action": "call-service", "perform_action": "script.migrated"},
        {"action": "perform-action", "service": "script.legacy_key"},
    ]

    assert extract_actions_from_dashboard_node(node) == {
        "script.new",
        "script.migrated",
        "script.legacy_key",
    }


@pytest.mark.parametrize("empty", [None, "", 0, False])
def test_what_the_frontend_passes_over_falls_back_to_service(empty: Any) -> None:
    """Test `service` is read when `perform_action` is empty to JavaScript."""
    node = {
        "action": "perform-action",
        "perform_action": empty,
        "service": "script.fallback",
    }

    assert extract_actions_from_dashboard_node(node) == {"script.fallback"}


@pytest.mark.parametrize("not_empty", [[], {}, ["script.a_list"]])
def test_what_the_frontend_stops_at_does_not_fall_back(not_empty: Any) -> None:
    """Test an empty list or dict stops the lookup, as it does in JavaScript.

    Python calls those empty, JavaScript does not: the frontend takes them,
    fails to perform them, and never gets to `service`.
    """
    node = {
        "action": "perform-action",
        "perform_action": not_empty,
        "service": "script.never_reached",
    }

    assert extract_actions_from_dashboard_node(node) == set()


@pytest.mark.parametrize(
    "name",
    [
        "",
        None,
        "[[[ return 'script.' + entity.state ]]]",
        "{{ 'script.' ~ states('input_select.mode') }}",
        "not_an_action",
        ["script.a_list"],
    ],
)
def test_what_is_not_an_action_name_is_left_alone(name: Any) -> None:
    """Test templates, half-filled editors and other shapes are not names."""
    node = {"action": "perform-action", "perform_action": name}

    assert extract_actions_from_dashboard_node(node) == set()


def test_an_action_key_on_something_else_is_not_an_action() -> None:
    """Test `service` only counts on an action that performs one."""
    node = {"type": "custom:some-card", "service": "script.not_performed"}

    assert extract_actions_from_dashboard_node(node) == set()


def test_actions_a_card_runs_itself_are_not_looked_up() -> None:
    """Test ha-floorplan's own actions are left to the card. #1843."""
    node = {
        "type": "custom:floorplan-card",
        "config": {
            "rules": [
                {
                    "entity": "sensor.clockface",
                    "state_action": [
                        {
                            "action": "call-service",
                            "service": "floorplan.style_set",
                            "service_data": {"element": "hour", "style": "..."},
                        },
                        {
                            "action": "call-service",
                            "service": "light.turn_on",
                            "service_data": {"entity_id": "light.hallway"},
                        },
                    ],
                }
            ]
        },
    }

    assert extract_actions_from_dashboard_node(node) == {"light.turn_on"}


def test_a_card_only_answers_for_its_own_actions() -> None:
    """Test a floorplan action outside ha-floorplan is still looked up."""
    node = {
        "type": "button",
        "tap_action": {
            "action": "call-service",
            "service": "floorplan.style_set",
        },
    }

    assert extract_actions_from_dashboard_node(node) == {"floorplan.style_set"}


@pytest.mark.parametrize("action_type", [["perform-action"], {"type": "x"}])
def test_an_action_that_is_not_a_string_does_not_stop_the_walk(
    action_type: Any,
) -> None:
    """Test an odd `action` is passed over, and the walk carries on."""
    node = [
        {"action": action_type, "perform_action": "script.odd"},
        {"action": "perform-action", "perform_action": "script.after"},
    ]

    assert extract_actions_from_dashboard_node(node) == {"script.after"}


def _markdown(content: Any) -> dict[str, Any]:
    """Return a markdown card with this content."""
    return {"type": "markdown", "content": content}


def test_markdown_cards_are_read_at_any_depth() -> None:
    """A markdown card is read in a view, a section, a stack and a custom card."""
    config = {
        "views": [
            {"cards": [_markdown("{{ states('sensor.in_view') }}")]},
            {
                "sections": [
                    {
                        "cards": [
                            {
                                "type": "vertical-stack",
                                "cards": [_markdown("{{ states('sensor.in_stack') }}")],
                            },
                            {
                                "type": "conditional",
                                "conditions": [],
                                "card": _markdown("{{ states('sensor.conditional') }}"),
                            },
                            {
                                "type": "custom:expander-card",
                                "cards": [_markdown("{{ states('sensor.custom') }}")],
                            },
                        ]
                    }
                ]
            },
        ],
    }

    assert extract_markdown_entities_from_dashboard_node(config) == {
        "sensor.in_view",
        "sensor.in_stack",
        "sensor.conditional",
        "sensor.custom",
    }


def test_markdown_templates_are_read_once() -> None:
    """The views share one reading of the templates in a node."""
    card = _markdown("{{ states('sensor.a') }} {{ area_entities('Attic') }}")

    assert read_markdown_templates(card) is read_markdown_templates(card)
    assert len(read_markdown_templates(card)) == 1


@pytest.mark.parametrize(
    "content",
    [
        "Just text about sensor.temperature",
        "Half a template {{ states('sensor.a')",
        None,
        ["{{ states('sensor.a') }}"],
    ],
)
def test_markdown_without_a_template_reads_nothing(content: Any) -> None:
    """Plain text, a template half written, or no text at all, reads nothing."""
    card = _markdown(content)

    assert not read_markdown_templates(card)
    assert extract_markdown_entities_from_dashboard_node(card) == set()


def test_only_a_markdown_card_content_is_a_template() -> None:
    """Some other card's `content`, or a markdown card's other keys, are not."""
    config = [
        {"type": "custom:some-card", "content": "{{ states('sensor.other') }}"},
        {
            "type": "markdown",
            "content": "Nothing here",
            "title": "{{ states('sensor.title') }}",
        },
    ]

    assert extract_markdown_entities_from_dashboard_node(config) == set()


def test_markdown_finds_only_literals_looked_up_whole() -> None:
    """A name the card fills in, or an ID worked out, is not found."""
    card = _markdown(
        "{{ states('Sensor.Temperature') }}"
        " {{ states(config.entity) }}"
        " {{ states('sensor.' ~ 'built') }}"
        " {{ state_attr('climate.living', 'temperature') }}"
        " {{ 'button.written' }}"
    )

    assert extract_markdown_entities_from_dashboard_node(card) == {
        "sensor.temperature",
        "climate.living",
    }


def test_markdown_not_entity_ids() -> None:
    """A literal looked up as an entity that is no entity ID is found as written."""
    card = _markdown(
        "{{ states('cover.blind.current_position') }}"
        " {{ states('cover.' ~ 'blind.position') }}"
        " {{ states('sensor.fine') }}"
    )

    assert extract_markdown_not_entity_ids_from_dashboard_node(card) == {
        "cover.blind.current_position"
    }


def test_markdown_areas_are_as_written() -> None:
    """What a markdown card hands the area lookups is kept as written."""
    card = _markdown(
        "{{ area_entities('Attic') }} {{ area_devices('living_room') }}"
        " {{ area_entities(config.area) }} {{ area_name('light.kitchen') }}"
    )

    assert extract_markdown_areas_from_dashboard_node(card) == {
        "Attic",
        "living_room",
    }


def test_card_placeholders_in_markdown_are_nothing_to_look_up() -> None:
    """What a custom card fills in before the template runs is not judged.

    decluttering-card fills in `[[name]]`, config-template-card `${...}`. Neither
    is an entity ID, an area, or no entity ID: what it turns into is not known.
    """
    card = _markdown(
        "{{ states('[[entity]]') }} {{ states('${vars[0]}') }}"
        " {{ states('sensor.[[name]]') }} {{ area_entities('[[area]]') }}"
        " {{ area_entities('${area}') }}"
    )

    assert extract_markdown_entities_from_dashboard_node(card) == set()
    assert extract_markdown_not_entity_ids_from_dashboard_node(card) == set()
    assert extract_markdown_areas_from_dashboard_node(card) == set()


def test_markdown_registry_lookups_by_kind() -> None:
    """Every area, floor and label lookup of a markdown card, by kind of lookup.

    A floor lookup takes an area too. A card's own placeholder is left out,
    like it is for the areas.
    """
    card = _markdown(
        "{{ area_entities('Attic') }} {{ floor_name('Loft') }}"
        " {{ floor_areas('upstairs') }} {{ label_entities('Christmas') }}"
        " {{ label_entities('[[label]]') }}"
    )

    assert extract_markdown_registry_lookups_from_dashboard_node(card) == {
        "areas": {"Attic"},
        "floors": {"upstairs"},
        "floors_or_areas": {"Loft"},
        "labels": {"Christmas"},
    }


def test_floors_and_labels_anywhere_in_a_dashboard() -> None:
    """Test a floor or label any target names is found, wherever it nests.

    A tap action, the entities section strategy and a location condition all
    take a target. The areas strategy orders its floors by ID.
    """
    config = {
        "strategy": {"type": "areas", "floors_display": {"order": ["ground"]}},
        "views": [
            {
                "type": "sections",
                "sections": [
                    {
                        "strategy": {
                            "type": "entities",
                            "target": {"floor_id": "upstairs", "label_id": "cosy"},
                        }
                    }
                ],
                "cards": [
                    {
                        "type": "button",
                        "tap_action": {
                            "action": "perform-action",
                            "perform_action": "light.turn_on",
                            "target": {"floor_id": ["attic"], "label_id": "party"},
                        },
                        "visibility": [
                            {
                                "condition": "location",
                                "target": {"label_id": "away", "floor_id": "cellar"},
                            }
                        ],
                    }
                ],
            }
        ],
    }

    assert extract_floors_from_dashboard_node(config) == {
        "ground",
        "upstairs",
        "attic",
        "cellar",
    }
    assert extract_labels_from_dashboard_node(config) == {"cosy", "party", "away"}


def test_floors_and_labels_filled_in_later_are_left_alone() -> None:
    """Test a template or a card's own placeholder is not taken for an ID."""
    config = {
        "target": {
            "floor_id": "{{ floor }}",
            "label_id": ["[[label_id]]", "KG/*"],
        }
    }

    assert extract_floors_from_dashboard_node(config) == set()
    assert extract_labels_from_dashboard_node(config) == set()
