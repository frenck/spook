# pylint: disable=duplicate-code  # Mirrors test_unknown_floor_references by design.
"""Tests for the Lovelace unknown label references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.dashboards.extraction import (
    extract_targeted_labels_from_dashboard_node,
)
from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_label_references import (
    SpookRepair,
)
from homeassistant.setup import async_setup_component
import pytest
from tests.ectoplasms.lovelace.repairs.dashboard_helpers import stored
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir, label_registry as lr

_GHOST = "night_lights"
_OTHER_GHOST = "holiday"
_ISSUE = "lovelace_unknown_label_references_lovelace"


async def test_an_unknown_label_in_a_target_reaches_nothing(
    hass: HomeAssistant,
) -> None:
    """Test the premise: a target with a label nobody knows reaches no entity.

    Home Assistant resolves a target to entities before performing the action
    on them. A label ID it does not know resolves to none, so the action runs
    on nothing, and nobody is told. What the same call does with an entity
    shows the call itself works.
    """
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"hallway": {"initial": False}}}
    )

    await hass.services.async_call(
        "input_boolean",
        "turn_on",
        target={"label_id": _GHOST},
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
        pytest.param(lambda value: _perform({"label_id": value}), id="perform-action"),
        pytest.param(
            lambda value: {
                "type": "button",
                "hold_action": {
                    "action": "call-service",
                    "service": "light.turn_on",
                    "target": {"label_id": value},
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
                        "target": {"label_id": value},
                    },
                ],
            },
            id="service-button element",
        ),
        pytest.param(
            lambda value: {
                "type": "service-button",
                "service": "light.turn_on",
                "data": {"label_id": value},
            },
            id="service-button element without a target",
        ),
        pytest.param(
            lambda value: {"type": "logbook", "target": {"label_id": value}},
            id="logbook card",
        ),
        pytest.param(
            lambda value: _perform(
                {"floor_id": "upstairs", "exclude": {"label_id": value}}
            ),
            id="perform-action exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "logbook",
                "target": {
                    "entity_id": "light.kitchen",
                    "exclude": {"label_id": value},
                },
            },
            id="logbook card exclude",
        ),
        pytest.param(
            lambda value: {
                "sections": [
                    {"strategy": {"type": "entities", "target": {"label_id": value}}}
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
                                "exclude": {"label_id": value},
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
                    {"condition": "location", "target": {"label_id": value}}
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
                                    "exclude": {"label_id": value},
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
    """Test a label is found in every target the frontend reads one from."""
    assert extract_targeted_labels_from_dashboard_node(node(value)) == {_GHOST}


def test_only_the_targets_the_frontend_reads_are_read() -> None:
    """Test a `label_id` anywhere the frontend does not read a target is left alone.

    The data of an action goes to it as is. The call-service row passes its
    data only, so a `target` on one goes nowhere. A custom card's own option
    is its own business.
    """
    view = {
        "cards": [
            _perform({"entity_id": "light.kitchen"}, data={"label_id": _GHOST}),
            {
                "type": "entities",
                "entities": [
                    {
                        "type": "call-service",
                        "action": "light.turn_on",
                        "target": {"label_id": _GHOST},
                    },
                ],
            },
            {"type": "custom:some-card", "label_id": _GHOST},
            {"type": "custom:some-card", "target": {"label_id": _GHOST}},
        ],
    }

    assert extract_targeted_labels_from_dashboard_node(view) == set()


def test_templates_and_placeholders_are_no_labels() -> None:
    """Test what is filled in later, or is a pattern, is not looked up."""
    placeholders = ["[[label]]", "[[[ return 'x' ]]]", "${label}", "{{ label }}"]

    assert (
        extract_targeted_labels_from_dashboard_node(
            {"cards": [_perform({"label_id": placeholders})]}
        )
        == set()
    )


async def _labels_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, config: dict[str, Any]
) -> dict[str, str] | None:
    """Inspect a dashboard with this config, and return the issue's placeholders."""
    repair = SpookRepair(hass)
    repair._dashboards = {"lovelace": stored(config)}  # noqa: SLF001

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(issue_registry, _ISSUE)
    return issue.translation_placeholders if issue else None


async def test_unknown_label_creates_issue(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard targeting a label nobody knows is reported, and where."""
    known = label_registry.async_create("Outdoor")

    placeholders = await _labels_reported(
        hass,
        issue_registry,
        {
            "views": [
                {"path": "home", "cards": [_perform({"label_id": known.label_id})]},
                {
                    "path": "garden",
                    "cards": [
                        _perform({"label_id": [known.label_id, _GHOST]}),
                        {"type": "logbook", "target": {"label_id": _OTHER_GHOST}},
                    ],
                },
            ],
        },
    )

    assert placeholders == {
        "labels": f"- `{_OTHER_GHOST}`\n- `{_GHOST}`",
        "dashboard": "Overview",
        "edit": "/lovelace/garden?edit=1",
    }


async def test_issue_goes_once_the_label_is_there(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue is cleaned up when the label it names exists again."""
    config = {"views": [{"cards": [_perform({"label_id": _GHOST})]}]}

    assert await _labels_reported(hass, issue_registry, config)

    label_registry.async_create("Night lights")

    assert await _labels_reported(hass, issue_registry, config) is None


async def test_a_strategy_dashboard_opens_its_first_view(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a label in the options of a dashboard strategy points at view 0.

    A dashboard run by a strategy stores no views to point at; the views it
    makes open from the first one.
    """
    placeholders = await _labels_reported(
        hass,
        issue_registry,
        {
            "strategy": {
                "type": "custom:my-strategy",
                "sections": [
                    {"strategy": {"type": "entities", "target": {"label_id": _GHOST}}}
                ],
            },
        },
    )

    assert placeholders
    assert placeholders["labels"] == f"- `{_GHOST}`"
    assert placeholders["edit"] == "/lovelace/0?edit=1"


def _markdown(content: str) -> dict[str, Any]:
    """Return a markdown card with this template."""
    return {"type": "markdown", "content": content}


@pytest.mark.parametrize(
    "content",
    [
        "{{ label_areas('Night lights') | count }}",
        "{{ label_devices('Night lights') | count }}",
        "{{ label_entities('Night lights') | count }}",
        "{{ label_id('Night lights') }}",
        "{{ label_name('Night lights') }}",
        "{{ label_description('Night lights') }}",
        "{{ 'Night lights' | label_entities | count }}",
    ],
    ids=[
        "label-areas",
        "label-devices",
        "label-entities",
        "label-id",
        "label-name",
        "label-description",
        "filter",
    ],
)
async def test_a_missing_label_in_a_markdown_card_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test a label the markdown card's template looks up, gone, is reported.

    As written, on the view that holds the card, nested in a stack.
    """
    placeholders = await _labels_reported(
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
    assert placeholders["labels"] == "- `Night lights`"
    assert placeholders["edit"] == "/lovelace/hall?edit=1"


@pytest.mark.parametrize(
    "content",
    [
        "{{ labels('Night lights') }}",
        "{{ label_entities(config.label) }}",
        "{{ label_entities('Night' ~ ' lights') }}",
        "{{ label_entities('[[label]]') }}",
        "{% raw %}{{ label_entities('Night lights') }}{% endraw %}",
        "No template, just Night lights",
    ],
    ids=[
        "labels",
        "config",
        "worked-out",
        "placeholder",
        "raw",
        "plain",
    ],
)
async def test_what_a_markdown_card_is_not_sure_of_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test only a label typed whole into a lookup that wants a label is judged.

    `labels` hands back the labels of an entity, a device or an area, so
    what it is handed is no label.
    """
    assert (
        await _labels_reported(
            hass, issue_registry, {"views": [{"cards": [_markdown(content)]}]}
        )
        is None
    )


async def test_a_label_by_name_in_a_markdown_card_is_fine(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template finds a label by its ID or name, in any case."""
    label_registry.async_create("Night lights")

    content = (
        "{{ label_entities('night_lights') }}"
        "{{ label_entities('night lights') }}"
        "{{ label_entities('NIGHT LIGHTS') }}"
    )

    assert (
        await _labels_reported(
            hass, issue_registry, {"views": [{"cards": [_markdown(content)]}]}
        )
        is None
    )


async def test_a_name_fine_in_a_template_is_still_no_label_id(
    hass: HomeAssistant,
    label_registry: lr.LabelRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a target takes a label ID only, where a template takes a name too.

    The edit link opens the view where it fails: the target on the second
    view, not the template on the first, which finds the label.
    """
    label_registry.async_create("Night lights")

    placeholders = await _labels_reported(
        hass,
        issue_registry,
        {
            "views": [
                {
                    "path": "home",
                    "cards": [_markdown("{{ label_entities('Night lights') }}")],
                },
                {"path": "night", "cards": [_perform({"label_id": "Night lights"})]},
            ],
        },
    )

    assert placeholders
    assert placeholders["labels"] == "- `Night lights`"
    assert placeholders["edit"] == "/lovelace/night?edit=1"


async def test_a_draft_is_checked_for_labels(hass: HomeAssistant) -> None:
    """Test a draft card gets the same answer as the repair."""
    found = await async_check_draft(
        hass,
        "dashboard",
        {
            "type": "vertical-stack",
            "cards": [
                _perform({"label_id": _GHOST}),
                _markdown("{{ label_entities('Holiday') }}"),
            ],
        },
    )

    assert found["labels"] == ["Holiday", _GHOST]


@pytest.mark.parametrize(
    "root",
    [
        {"views": [{"path": "home", "cards": []}]},
        {"strategy": {"type": "original-states"}},
    ],
    ids=["views", "strategy"],
)
async def test_a_draft_dashboard_reads_only_its_views_for_markdown_labels(
    hass: HomeAssistant, root: dict[str, Any]
) -> None:
    """Test a markdown card kept at the root of a draft dashboard is not judged there.

    Like decluttering-card's `decluttering_templates`: only drawn, and read,
    where a view uses it.
    """
    template = _markdown("{{ label_entities('Night lights') }}")

    found = await async_check_draft(
        hass,
        "dashboard",
        {"decluttering_templates": {"hall": {"card": template}}, **root},
    )

    assert "labels" not in found
