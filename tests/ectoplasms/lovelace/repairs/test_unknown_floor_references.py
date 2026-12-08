# pylint: disable=duplicate-code  # Mirrors test_unknown_device_references by design.
"""Tests for the Lovelace unknown floor references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.dashboards.extraction import (
    extract_targeted_floors_from_dashboard_node,
)
from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_floor_references import (
    SpookRepair,
)
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
)
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry
from tests.ectoplasms.lovelace.repairs.dashboard_helpers import stored
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

_GHOST = "attic"
_OTHER_GHOST = "basement"
_ISSUE = "lovelace_unknown_floor_references_lovelace"


async def test_an_unknown_floor_in_a_target_reaches_nothing(
    hass: HomeAssistant,
) -> None:
    """Test the premise: a target with a floor nobody knows reaches no entity.

    Home Assistant resolves a target to entities before performing the action
    on them. A floor ID it does not know resolves to none, so the action runs
    on nothing, and nobody is told. What the same call does with an entity
    shows the call itself works.
    """
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"hallway": {"initial": False}}}
    )

    await hass.services.async_call(
        "input_boolean",
        "turn_on",
        target={"floor_id": _GHOST},
        blocking=True,
    )
    assert hass.states.get("input_boolean.hallway").state == "off"

    await hass.services.async_call(
        "input_boolean",
        "turn_on",
        target={"entity_id": "input_boolean.hallway"},
        blocking=True,
    )
    assert hass.states.get("input_boolean.hallway").state == "on"


def _perform(target: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a button that performs an action on this target."""
    return {
        "type": "button",
        "tap_action": {
            "action": "perform-action",
            "perform_action": "light.turn_on",
            "target": target,
            **extra,
        },
    }


@pytest.mark.parametrize("value", [_GHOST, [_GHOST]], ids=["string", "list"])
@pytest.mark.parametrize(
    "node",
    [
        pytest.param(lambda value: _perform({"floor_id": value}), id="perform-action"),
        pytest.param(
            lambda value: {
                "type": "button",
                "hold_action": {
                    "action": "call-service",
                    "service": "light.turn_on",
                    "target": {"floor_id": value},
                },
            },
            id="call-service under another key",
        ),
        pytest.param(
            lambda value: {
                "type": "picture-elements",
                "elements": [
                    {
                        "type": "service-button",
                        "service": "light.turn_on",
                        "target": {"floor_id": value},
                    },
                ],
            },
            id="service-button element",
        ),
        pytest.param(
            lambda value: {
                "type": "service-button",
                "service": "light.turn_on",
                "data": {"floor_id": value},
            },
            id="service-button element without a target",
        ),
        pytest.param(
            lambda value: {"type": "logbook", "target": {"floor_id": value}},
            id="logbook card",
        ),
        pytest.param(
            lambda value: _perform(
                {"label_id": "lights", "exclude": {"floor_id": value}}
            ),
            id="perform-action exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "logbook",
                "target": {
                    "entity_id": "light.kitchen",
                    "exclude": {"floor_id": value},
                },
            },
            id="logbook card exclude",
        ),
        pytest.param(
            lambda value: {
                "sections": [
                    {"strategy": {"type": "entities", "target": {"floor_id": value}}}
                ],
            },
            id="entities section strategy",
        ),
        pytest.param(
            lambda value: {
                "sections": [
                    {
                        "strategy": {
                            "type": "entities",
                            "target": {
                                "area_id": "kitchen",
                                "exclude": {"floor_id": value},
                            },
                        },
                    },
                ],
            },
            id="entities section strategy exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "tile",
                "entity": "light.kitchen",
                "visibility": [
                    {"condition": "location", "target": {"floor_id": value}}
                ],
            },
            id="location condition",
        ),
        pytest.param(
            lambda value: {
                "type": "conditional",
                "conditions": [
                    {
                        "condition": "or",
                        "conditions": [
                            {
                                "condition": "location",
                                "target": {
                                    "area_id": "home",
                                    "exclude": {"floor_id": value},
                                },
                            },
                        ],
                    },
                ],
                "card": {"type": "markdown", "content": "Away"},
            },
            id="location condition exclude, nested",
        ),
    ],
)
def test_every_target_the_frontend_reads_is_read(node: Any, value: Any) -> None:
    """Test a floor is found in every target the frontend reads one from."""
    assert extract_targeted_floors_from_dashboard_node(node(value)) == {_GHOST}


def test_only_the_targets_the_frontend_reads_are_read() -> None:
    """Test a `floor_id` anywhere the frontend does not read a target is left alone.

    The data of an action goes to it as is. The call-service row passes its
    data only, so a `target` on one goes nowhere. A custom card's own option
    is its own business. The areas strategy only orders the floors it shows
    by their ID: one it does not find there only moves.
    """
    view = {
        "cards": [
            _perform({"entity_id": "light.kitchen"}, data={"floor_id": _GHOST}),
            {
                "type": "entities",
                "entities": [
                    {
                        "type": "call-service",
                        "action": "light.turn_on",
                        "target": {"floor_id": _GHOST},
                    },
                ],
            },
            {"type": "custom:some-card", "floor_id": _GHOST},
            {"type": "custom:some-card", "target": {"floor_id": _GHOST}},
        ],
        "strategy": {
            "type": "areas",
            "floors_display": {"order": [_GHOST], "hidden": [_OTHER_GHOST]},
        },
    }

    assert extract_targeted_floors_from_dashboard_node(view) == set()


def test_templates_and_placeholders_are_no_floors() -> None:
    """Test what is filled in later, or is a pattern, is not looked up."""
    placeholders = ["[[floor]]", "[[[ return 'x' ]]]", "${floor}", "{{ floor }}"]

    assert (
        extract_targeted_floors_from_dashboard_node(
            {"cards": [_perform({"floor_id": placeholders})]}
        )
        == set()
    )


async def _floors_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, config: dict[str, Any]
) -> dict[str, str] | None:
    """Inspect a dashboard with this config, and return the issue's placeholders."""
    repair = SpookRepair(hass)
    repair._dashboards = {"lovelace": stored(config)}  # noqa: SLF001

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(issue_registry, _ISSUE)
    return issue.translation_placeholders if issue else None


async def test_unknown_floor_creates_issue(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard targeting a floor nobody knows is reported, and where."""
    known = floor_registry.async_create("Ground floor")

    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "views": [
                {"path": "home", "cards": [_perform({"floor_id": known.floor_id})]},
                {
                    "path": "upstairs",
                    "cards": [
                        _perform({"floor_id": [known.floor_id, _GHOST]}),
                        {"type": "logbook", "target": {"floor_id": _OTHER_GHOST}},
                    ],
                },
            ],
        },
    )

    assert placeholders == {
        "floors": f"- `{_GHOST}`\n- `{_OTHER_GHOST}`",
        "dashboard": "Overview",
        "edit": "/lovelace/upstairs?edit=1",
    }


async def test_issue_goes_once_the_floor_is_there(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue is cleaned up when the floor it names exists again."""
    config = {"views": [{"cards": [_perform({"floor_id": _GHOST})]}]}

    assert await _floors_reported(hass, issue_registry, config)

    floor_registry.async_create("Attic")

    assert await _floors_reported(hass, issue_registry, config) is None


async def test_a_strategy_dashboard_opens_its_first_view(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a floor in the options of a dashboard strategy points at view 0.

    A dashboard run by a strategy stores no views to point at; the views it
    makes open from the first one.
    """
    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "strategy": {
                "type": "custom:my-strategy",
                "sections": [
                    {"strategy": {"type": "entities", "target": {"floor_id": _GHOST}}}
                ],
            },
        },
    )

    assert placeholders
    assert placeholders["floors"] == f"- `{_GHOST}`"
    assert placeholders["edit"] == "/lovelace/0?edit=1"


def _markdown(content: str) -> dict[str, Any]:
    """Return a markdown card with this template."""
    return {"type": "markdown", "content": content}


@pytest.mark.parametrize(
    "content",
    [
        "{{ floor_areas('Attic') | count }}",
        "{{ floor_entities('Attic') | count }}",
        "{{ 'Attic' | floor_areas | count }}",
        "{{ floor_id('Attic') }}",
        "{{ floor_name('Attic') }}",
        "{{ 'Attic' | floor_name }}",
    ],
    ids=[
        "floor-areas",
        "floor-entities",
        "filter",
        "floor-id",
        "floor-name",
        "floor-name-filter",
    ],
)
async def test_a_missing_floor_in_a_markdown_card_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test a floor the markdown card's template looks up, gone, is reported.

    As written, on the view that holds the card, nested in a stack.
    """
    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "views": [
                {"path": "home", "cards": []},
                {
                    "path": "hall",
                    "cards": [
                        {"type": "vertical-stack", "cards": [_markdown(content)]}
                    ],
                },
            ],
        },
    )

    assert placeholders
    assert placeholders["floors"] == "- `Attic`"
    assert placeholders["edit"] == "/lovelace/hall?edit=1"


@pytest.mark.parametrize(
    "content",
    [
        "{{ floor_areas(config.floor) }}",
        "{{ floor_name(config.floor) }}",
        "{{ floor_areas('Att' ~ 'ic') }}",
        "{{ floor_areas('[[floor]]') }}",
        "{% raw %}{{ floor_areas('Attic') }}{% endraw %}",
        "No template, just Attic",
    ],
    ids=[
        "config",
        "floor-name-config",
        "worked-out",
        "placeholder",
        "raw",
        "plain",
    ],
)
async def test_what_a_markdown_card_is_not_sure_of_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test only a floor typed whole into a floor lookup is judged."""
    assert (
        await _floors_reported(
            hass, issue_registry, {"views": [{"cards": [_markdown(content)]}]}
        )
        is None
    )


async def test_a_floor_by_name_in_a_markdown_card_is_fine(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template finds a floor by its name or alias, in any case."""
    floor_registry.async_create("Attic", aliases={"Loft"})

    content = (
        "{{ floor_areas('attic') }}{{ floor_areas('ATTIC') }}{{ floor_areas('Loft') }}"
    )

    assert (
        await _floors_reported(
            hass, issue_registry, {"views": [{"cards": [_markdown(content)]}]}
        )
        is None
    )


async def test_a_name_fine_in_a_template_is_still_no_floor_id(
    hass: HomeAssistant,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a target takes a floor ID only, where a template takes a name too.

    The edit link opens the view where it fails: the target on the second
    view, not the template on the first, which finds the floor.
    """
    floor_registry.async_create("Attic")

    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "views": [
                {"path": "home", "cards": [_markdown("{{ floor_areas('Attic') }}")]},
                {"path": "top", "cards": [_perform({"floor_id": "Attic"})]},
            ],
        },
    )

    assert placeholders
    assert placeholders["floors"] == "- `Attic`"
    assert placeholders["edit"] == "/lovelace/top?edit=1"


async def test_an_area_name_shadows_a_floor_in_a_markdown_card(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    floor_registry: fr.FloorRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a floor name that an area on a floor has too finds nothing.

    Home Assistant tries the value as an area first, and takes the ID of the
    floor that area is on, which no floor has.
    """
    floor_registry.async_create("Attic")
    ground = floor_registry.async_create("Ground floor")
    area_registry.async_create("Attic", floor_id=ground.floor_id)

    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {"views": [{"cards": [_markdown("{{ floor_areas('Attic') }}")]}]},
    )

    assert placeholders
    assert placeholders["floors"] == "- `Attic`"


async def _build_house(hass: HomeAssistant) -> str:
    """Build a house for `floor_id` and `floor_name` to find something in.

    Upstairs, also called Boven, holds the living room, also called the
    lounge. A lamp and its device are in the living room. The hallway sits
    on no floor.

    Returns the ID of the lamp's device.
    """
    upstairs = fr.async_get(hass).async_create("Upstairs", aliases={"Boven"})

    area_registry = ar.async_get(hass)
    living_room = area_registry.async_create(
        "Living Room", aliases={"Lounge"}, floor_id=upstairs.floor_id
    )
    area_registry.async_create("Hallway")

    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "lamp")}
    )
    dr.async_get(hass).async_update_device(device.id, area_id=living_room.id)
    er.async_get(hass).async_get_or_create(
        "light", "test", "lamp", device_id=device.id, suggested_object_id="lamp"
    )
    return device.id


@pytest.mark.parametrize("function", ["floor_id", "floor_name"])
@pytest.mark.parametrize(
    "value",
    [
        # Floors: a name or alias for `floor_id`, an ID for `floor_name`.
        # Either is left out for both: handed the wrong one finds nothing,
        # but it is no unknown floor.
        "upstairs",
        "Upstairs",
        "UP STAIRS",
        "Boven",
        # Areas: by ID, name or alias, on a floor or on none.
        "living_room",
        "Living Room",
        "Lounge",
        "Hallway",
        # An entity and a device on a floor, and ones nobody knows: those
        # are the entity and device repairs' business.
        "light.lamp",
        "<device>",
        "light.ghost",
        "0123456789abcdef0123456789abcdef",
    ],
)
async def test_what_floor_id_and_floor_name_find_is_fine(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    function: str,
    value: str,
) -> None:
    """Test a markdown card hands `floor_id` and `floor_name` the way automations do.

    Home Assistant finds a floor, or an area, for the value, by every kind
    the lookup takes, in its own order. Only what none of them has is
    reported. A ghost next to it in the same card shows the card is read.
    """
    device_id = await _build_house(hass)
    value = value.replace("<device>", device_id)

    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "views": [
                {
                    "cards": [
                        _markdown(
                            f"{{{{ {function}('{value}') }}}}"
                            f"{{{{ {function}('Basement') }}}}"
                        )
                    ]
                }
            ]
        },
    )

    assert placeholders
    assert placeholders["floors"] == "- `Basement`"


@pytest.mark.parametrize("function", ["floor_id", "floor_name"])
async def test_the_premise_floor_id_and_floor_name_find_nothing(
    hass: HomeAssistant, function: str
) -> None:
    """Test the premise: what is reported renders nothing, without a word.

    The same lookup on a floor that exists shows it would find one.
    """
    await _build_house(hass)

    assert Template(f"{{{{ {function}('Basement') }}}}", hass).async_render() is None
    assert Template(f"{{{{ {function}('Lounge') }}}}", hass).async_render() in (
        "upstairs",
        "Upstairs",
    )


async def test_each_floor_lookup_is_judged_by_what_it_takes(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an area name is fine for `floor_name`, and no floor for `floor_areas`.

    The edit link opens the view where it fails: the `floor_areas` on the
    second view, not the `floor_name` on the first, which finds the area.
    """
    area_registry.async_create("Kitchen")

    placeholders = await _floors_reported(
        hass,
        issue_registry,
        {
            "views": [
                {"path": "home", "cards": [_markdown("{{ floor_name('Kitchen') }}")]},
                {
                    "path": "top",
                    "cards": [
                        _markdown("{{ floor_areas('Kitchen') }}{{ floor_id('Ghost') }}")
                    ],
                },
            ],
        },
    )

    assert placeholders
    assert placeholders["floors"] == "- `Ghost`\n- `Kitchen`"
    assert placeholders["edit"] == "/lovelace/top?edit=1"


async def test_a_draft_is_checked_for_floors(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """Test a draft card gets the same answer as the repair."""
    area_registry.async_create("Hallway")

    found = await async_check_draft(
        hass,
        "dashboard",
        {
            "type": "vertical-stack",
            "cards": [
                _perform({"floor_id": _GHOST}),
                _markdown("{{ floor_areas('Basement') }}"),
                _markdown("{{ floor_name('Cellar') }}{{ floor_id('Hallway') }}"),
            ],
        },
    )

    assert found["floors"] == ["Basement", "Cellar", _GHOST]


@pytest.mark.parametrize(
    "root",
    [
        {"views": [{"path": "home", "cards": []}]},
        {"strategy": {"type": "original-states"}},
    ],
    ids=["views", "strategy"],
)
async def test_a_draft_dashboard_reads_only_its_views_for_markdown_floors(
    hass: HomeAssistant, root: dict[str, Any]
) -> None:
    """Test a markdown card kept at the root of a draft dashboard is not judged there.

    Like decluttering-card's `decluttering_templates`: only drawn, and read,
    where a view uses it.
    """
    template = _markdown("{{ floor_areas('Attic') }}")

    found = await async_check_draft(
        hass,
        "dashboard",
        {"decluttering_templates": {"hall": {"card": template}}, **root},
    )

    assert "floors" not in found
