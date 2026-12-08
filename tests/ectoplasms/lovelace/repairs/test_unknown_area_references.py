# pylint: disable=duplicate-code  # Mirrors test_unknown_entity_references by design.
"""Tests for the Lovelace unknown area references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_area_references import (
    SpookRepair,
)
from custom_components.spook.repairs import LookOutcome
import pytest
from tests.ectoplasms.lovelace.repairs.dashboard_helpers import (
    NOTHING_TO_LOOK_AT,
    ONLY_UNREADABLE,
    async_last_look_on,
    stored,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar, issue_registry as ir


def _extract(repair: SpookRepair, config: dict[str, Any]) -> dict[str, int | str]:
    """Return what the dashboard references, keyed by their first view path."""
    return repair._references_by_view_path(config)  # noqa: SLF001


def test_extract_areas_keeps_first_view_path(hass: HomeAssistant) -> None:
    """Test each area is mapped to the first view it appears in."""
    repair = SpookRepair(hass)
    config = {
        "views": [
            {"path": "home", "cards": [{"type": "area", "area": "kitchen"}]},
            {"path": "second", "cards": [{"type": "area", "area": "kitchen"}]},
        ],
    }

    assert _extract(repair, config) == {"kitchen": "home"}


async def test_unknown_area_creates_issue(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard referencing a nonexistent area is reported."""
    known = area_registry.async_create("Living Room")

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return {
            "views": [
                {
                    "path": "home",
                    "cards": [
                        {"type": "area", "area": known.id},
                        {"type": "area", "area": "ghost_area"},
                    ],
                },
            ],
        }

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace",
            config={"title": "Overview"},
            async_load=async_load,
        ),
    }

    await repair.async_inspect()

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_area_references_lovelace"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["areas"] == "- `ghost_area`"
    assert issue.translation_placeholders["edit"] == "/lovelace/home?edit=1"


async def test_known_areas_create_no_issue(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard referencing only existing areas is not reported."""
    known = area_registry.async_create("Kitchen")

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return {"views": [{"cards": [{"type": "area", "area": known.id}]}]}

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace",
            config=None,
            async_load=async_load,
        ),
    }

    await repair.async_inspect()

    assert (
        async_issue_about(issue_registry, "lovelace_unknown_area_references_lovelace")
        is None
    )


def _dashboard(url_path: str, config: dict[str, Any]) -> SimpleNamespace:
    """Return a stored dashboard with this config."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return config

    return SimpleNamespace(
        url_path=url_path, config={"title": url_path}, async_load=async_load
    )


async def test_areas_strategy_options_name_their_areas(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the areas dashboard's per-area options are checked by area ID.

    The frontend stores the areas dashboard as its strategy alone, no views,
    and keeps options per area under `areas_options`, keyed by area ID. An
    area removed since stays in there, and was never reported.
    """
    kitchen = area_registry.async_create("Kitchen")

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "dashboard-areas": _dashboard(
            "dashboard-areas",
            {
                "strategy": {
                    "type": "areas",
                    "areas_display": {"hidden": ["garage"], "order": [kitchen.id]},
                    "areas_options": {
                        kitchen.id: {"card_size": "small"},
                        "office": {"card_size": "small"},
                    },
                },
            },
        ),
    }

    await repair.async_inspect()

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_area_references_dashboard-areas"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["areas"] == "- `garage`\n- `office`"
    assert issue.translation_placeholders["edit"] == "/dashboard-areas/0?edit=1"


async def test_only_areas_strategies_key_options_by_area(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test nothing else near the areas options is read as an area.

    Floors are not areas, a card size is not one, and `areas_options` on
    anything but the areas strategies is somebody else's config.
    """
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "dashboard-areas": _dashboard(
            "dashboard-areas",
            {
                "strategy": {
                    "type": "areas",
                    "floors_display": {"order": ["ground_floor"]},
                    "areas_options": {},
                },
            },
        ),
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {
                        "cards": [
                            {
                                "type": "custom:some-card",
                                "areas_options": {"not_an_area": {}},
                            },
                        ],
                    },
                ],
            },
        ),
    }

    await repair.async_inspect()

    for url_path in ("dashboard-areas", "lovelace"):
        assert (
            async_issue_about(
                issue_registry, f"lovelace_unknown_area_references_{url_path}"
            )
            is None
        )


def _home_area_view(area_id: str) -> dict[str, Any]:
    """Return an area view as the Home dashboard writes it on taking control."""
    return {
        "title": area_id,
        "path": f"areas-{area_id}",
        "subview": True,
        "strategy": {"type": "home-area", "area": area_id, "home_panel": True},
    }


async def test_home_area_view_of_a_removed_area_is_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a taken-over Home dashboard's view of a removed area is reported.

    Taking control of the Home dashboard writes out a view per area, each
    with its area under `strategy`. Once that area is removed, the view only
    says "Unknown area".
    """
    kitchen = area_registry.async_create("Kitchen")

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "home": _dashboard(
            "home",
            {
                "views": [
                    {"path": "home", "strategy": {"type": "home-overview"}},
                    _home_area_view(kitchen.id),
                    _home_area_view("garage"),
                ],
            },
        ),
    }

    await repair.async_inspect()

    issue = async_issue_about(issue_registry, "lovelace_unknown_area_references_home")
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["areas"] == "- `garage`"
    assert issue.translation_placeholders["edit"] == "/home/areas-garage?edit=1"


async def test_home_area_view_of_an_existing_area_is_not_reported(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a Home dashboard area view is fine while its area exists.

    The `area` on anything else is still nobody's area ID: a caption on a
    custom card, or an `area` on the Home overview, which takes none.
    """
    kitchen = area_registry.async_create("Kitchen")

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "home": _dashboard(
            "home",
            {
                "views": [
                    {
                        "path": "home",
                        "strategy": {"type": "home-overview", "area": "Garaj"},
                    },
                    _home_area_view(kitchen.id),
                    {
                        "path": "gauges",
                        "cards": [
                            {"type": "custom:flex-horseshoe-card", "area": "Garaj"},
                        ],
                    },
                ],
            },
        ),
    }

    await repair.async_inspect()

    assert (
        async_issue_about(issue_registry, "lovelace_unknown_area_references_home")
        is None
    )


async def test_card_placeholders_are_no_areas(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a card's own placeholders are left alone, a missing area is not.

    decluttering-card fills in `[[area_id]]`, button-card runs `[[[ ]]]` and
    config-template-card fills in `${ }`, all before the card sees the value.
    Each was reported as an area literally named after the placeholder.
    """
    placeholders = ["[[area_id]]", "[[[ return 'kitchen' ]]]", "${area}"]

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {
                        "cards": [
                            *(
                                {"type": "area", "area": placeholder}
                                for placeholder in placeholders
                            ),
                            {
                                "type": "button",
                                "tap_action": {
                                    "action": "perform-action",
                                    "perform_action": "light.turn_on",
                                    "target": {"area_id": placeholders},
                                },
                            },
                            {"type": "area", "area": "ghost_area"},
                        ],
                    },
                ],
            },
        ),
        "dashboard-areas": _dashboard(
            "dashboard-areas",
            {
                "strategy": {
                    "type": "areas",
                    "areas_display": {"hidden": placeholders},
                    "areas_options": {key: {} for key in placeholders},
                },
            },
        ),
    }

    await repair.async_inspect()

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_area_references_lovelace"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["areas"] == "- `ghost_area`"

    assert (
        async_issue_about(
            issue_registry, "lovelace_unknown_area_references_dashboard-areas"
        )
        is None
    )


@pytest.mark.parametrize(
    "dashboards", NOTHING_TO_LOOK_AT.values(), ids=NOTHING_TO_LOOK_AT.keys()
)
async def test_dashboards_without_anything_are_nothing_to_look_at(
    hass: HomeAssistant, dashboards: dict[str | None, SimpleNamespace]
) -> None:
    """Test a home whose dashboards hold no views or the options of a strategy has nothing to judge."""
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


async def test_a_strategy_given_options_is_something_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a dashboard run by a strategy with options of its own looks fine.

    The repair reads those options, like the areas a strategy shows.
    """
    dashboards = {
        "areas": stored(
            {"strategy": {"type": "areas", "areas_display": {"hidden": []}}},
            url_path="areas",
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


def _markdown(content: str) -> dict[str, Any]:
    """Return a markdown card with this template."""
    return {"type": "markdown", "content": content}


async def _areas_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, views: list[dict[str, Any]]
) -> dict[str, str] | None:
    """Inspect a dashboard with these views, and return the issue's placeholders."""
    repair = SpookRepair(hass)
    repair._dashboards = {"lovelace": _dashboard("lovelace", {"views": views})}  # noqa: SLF001

    await repair.async_inspect()

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_area_references_lovelace"
    )
    return issue.translation_placeholders if issue else None


@pytest.mark.parametrize(
    "content",
    [
        "{{ area_entities('living_room') }}",
        "{{ area_entities('Living Room') }}",
        "{{ area_entities('living ROOM') }}",
        "{{ area_devices('Lounge') }}",
        "{{ area_entities(config.area) }}",
        "{{ area_entities('Living' ~ ' Room') }}",
        "No area in sight, Attic or not",
    ],
    ids=["id", "name", "name-any-case", "alias", "config", "worked-out", "plain"],
)
async def test_an_area_a_markdown_card_finds_is_fine(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
    content: str,
) -> None:
    """Test a template finds an area by its ID, name or alias, like Home Assistant.

    And a name the card fills in, or a value worked out, is not judged.
    """
    area_registry.async_create("Living Room", aliases={"Lounge"})

    assert (
        await _areas_reported(hass, issue_registry, [{"cards": [_markdown(content)]}])
        is None
    )


async def test_a_missing_area_in_a_markdown_card_is_reported_as_written(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template naming an area nobody has is reported, on its own view."""
    area_registry.async_create("Living Room")

    placeholders = await _areas_reported(
        hass,
        issue_registry,
        [
            {
                "path": "home",
                "cards": [_markdown("{{ area_entities('Living Room') }}")],
            },
            {
                "path": "upstairs",
                "cards": [
                    {
                        "type": "vertical-stack",
                        "cards": [_markdown("{{ area_entities('Attic') }}")],
                    }
                ],
            },
        ],
    )

    assert placeholders
    assert placeholders["areas"] == "- `Attic`"
    assert placeholders["edit"] == "/lovelace/upstairs?edit=1"


async def test_the_edit_link_opens_the_first_view_with_any_missing_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a template's area on an earlier view wins over a card's on a later one.

    And a name a template finds is still an unknown area ID on an area card.
    """
    area_registry.async_create("Living Room")

    placeholders = await _areas_reported(
        hass,
        issue_registry,
        [
            {"path": "first", "cards": [_markdown("{{ area_entities('Attic') }}")]},
            {"path": "second", "cards": [{"type": "area", "area": "Living Room"}]},
        ],
    )

    assert placeholders
    assert placeholders["areas"] == "- `Attic`\n- `Living Room`"
    assert placeholders["edit"] == "/lovelace/first?edit=1"


async def test_the_edit_link_skips_a_view_where_the_template_finds_the_area(
    hass: HomeAssistant,
    area_registry: ar.AreaRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a name a template finds does not point the edit link at its view.

    `Living Room` is fine in the template on the first view, and unknown as
    an area ID on the card of the second. That is the view to open.
    """
    area_registry.async_create("Living Room")

    placeholders = await _areas_reported(
        hass,
        issue_registry,
        [
            {
                "path": "first",
                "cards": [_markdown("{{ area_entities('Living Room') }}")],
            },
            {"path": "second", "cards": [{"type": "area", "area": "Living Room"}]},
        ],
    )

    assert placeholders
    assert placeholders["areas"] == "- `Living Room`"
    assert placeholders["edit"] == "/lovelace/second?edit=1"


async def test_a_markdown_card_outside_the_views_is_not_read(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a card kept at the root for another card to fill in is not read.

    Like decluttering-card's `decluttering_templates`: only drawn where a
    view uses it, so there is nothing to open and edit.
    """
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "decluttering_templates": {
                    "unused": {"card": _markdown("{{ area_entities('Attic') }}")}
                },
                "views": [{"cards": []}],
            },
        )
    }

    await repair.async_inspect()

    assert (
        async_issue_about(issue_registry, "lovelace_unknown_area_references_lovelace")
        is None
    )


async def test_a_draft_markdown_card_is_checked_for_areas(
    hass: HomeAssistant, area_registry: ar.AreaRegistry
) -> None:
    """Test a draft markdown card gets the same answer as the repair.

    A template finds an area by its ID, name or alias, so only the one it
    finds nothing for is reported.
    """
    area_registry.async_create("Living Room", aliases={"Lounge"})

    found = await async_check_draft(
        hass,
        "dashboard",
        {
            "type": "vertical-stack",
            "cards": [
                _markdown("{{ area_entities('living_room') }}"),
                _markdown("{{ area_entities('Living Room') }}"),
                _markdown("{{ area_devices('Lounge') }}"),
                _markdown("{{ area_entities('Attic') }}"),
            ],
        },
    )

    assert found["areas"] == ["Attic"]


@pytest.mark.parametrize(
    "root",
    [
        {"views": [{"path": "home", "cards": []}]},
        {"strategy": {"type": "original-states"}},
    ],
    ids=["views", "strategy"],
)
async def test_a_draft_dashboard_reads_only_its_views_for_markdown_areas(
    hass: HomeAssistant, root: dict[str, Any]
) -> None:
    """Test a markdown card kept at the root of a draft dashboard is not judged there.

    Like decluttering-card's `decluttering_templates`: only drawn, and read,
    where a view uses it. The same card on its own is judged.
    """
    template = _markdown("{{ area_entities('Attic') }}")

    found = await async_check_draft(
        hass,
        "dashboard",
        {"decluttering_templates": {"hall": {"card": template}}, **root},
    )

    assert "areas" not in found
    assert (await async_check_draft(hass, "dashboard", template))["areas"] == ["Attic"]
