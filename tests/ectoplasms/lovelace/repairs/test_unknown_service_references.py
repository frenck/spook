"""Tests for the Lovelace unknown actions repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_SERVICE_REGISTERED, EVENT_SERVICE_REMOVED

from custom_components.spook.ectoplasms.lovelace.repairs.unknown_service_references import (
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
    from homeassistant.helpers import issue_registry as ir

_ISSUE = "lovelace_unknown_service_references_lovelace"


def _dashboard_performing(*actions: str) -> SimpleNamespace:
    """Return a dashboard whose second view has a button per action."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return {
            "views": [
                {"path": "home", "cards": [{"type": "tile"}]},
                {
                    "path": "bedroom",
                    "cards": [
                        {
                            "type": "button",
                            "tap_action": {
                                "action": "perform-action",
                                "perform_action": action,
                            },
                        }
                        for action in actions
                    ],
                },
            ],
        }

    return SimpleNamespace(
        url_path="lovelace", config={"title": "Overview"}, async_load=async_load
    )


async def test_an_unknown_action_creates_an_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a button performing an action that does not exist is reported."""
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_performing("script.known", "script.renamed_away"),
    }

    await repair.async_inspect()

    issue = async_issue_about(issue_registry, _ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["services"] == "- `script.renamed_away`"
    assert issue.translation_placeholders["dashboard"] == "Overview"
    assert issue.translation_placeholders["edit"] == "/lovelace/bedroom?edit=1"


async def test_known_actions_create_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard performing only existing actions is not reported."""
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_performing("script.known"),
    }

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE) is None


def test_actions_coming_and_going_are_looked_at() -> None:
    """Test the repair looks again when an action is registered or removed.

    Without it, an integration that registers its actions after Spook first
    looked leaves an issue standing about an action that is there.
    """
    assert {
        EVENT_SERVICE_REGISTERED,
        EVENT_SERVICE_REMOVED,
    } <= SpookRepair.inspect_events


async def test_an_action_that_shows_up_late_clears_the_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration registering its action later takes the issue away."""
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_performing("slow_integration.do_it"),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(issue_registry, _ISSUE)

    hass.services.async_register("slow_integration", "do_it", lambda _: None)
    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert async_issue_about(issue_registry, _ISSUE) is None


def _dashboard_with_card(card: dict[str, Any]) -> SimpleNamespace:
    """Return a dashboard holding just this card."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return {"views": [{"path": "home", "cards": [card]}]}

    return SimpleNamespace(
        url_path="lovelace", config={"title": "Overview"}, async_load=async_load
    )


def _picture_elements(*elements: dict[str, Any]) -> dict[str, Any]:
    """Return a picture-elements card holding these elements."""
    return {
        "type": "picture-elements",
        "image": "/local/floorplan.png",
        "elements": list(elements),
    }


@pytest.mark.parametrize(
    "element",
    [
        {
            "type": "service-button",
            "title": "Turn on",
            "service": "script.renamed_away",
            "service_data": {"entity_id": "light.kitchen"},
        },
        {
            "type": "service-button",
            "title": "Turn on",
            "action": "script.renamed_away",
            "data": {"entity_id": "light.kitchen"},
        },
        {
            "type": "action-button",
            "title": "Turn on",
            "action": "script.renamed_away",
        },
        {
            "type": "service-button",
            "title": "Turn on",
            "action": "script.renamed_away",
            "service": "script.known",
        },
        {
            "type": "conditional",
            "conditions": [],
            "elements": [
                {
                    "type": "service-button",
                    "title": "Turn on",
                    "service": "script.renamed_away",
                },
            ],
        },
    ],
    ids=["service", "action", "action-button", "action-over-service", "conditional"],
)
async def test_an_unknown_action_in_a_button_element_creates_an_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    element: dict[str, Any],
) -> None:
    """Test a picture-elements button performing a missing action is reported.

    The element names its action at the top level, under `action` or the
    older `service`, rather than in a tap action, and was never read.
    """
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(_picture_elements(element)),
    }

    await repair.async_inspect()

    issue = async_issue_about(issue_registry, _ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["services"] == "- `script.renamed_away`"


async def test_a_known_action_in_a_button_element_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a picture-elements button performing an existing action is fine."""
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(
            _picture_elements(
                {"type": "service-button", "title": "Go", "service": "script.known"},
                {"type": "action-button", "title": "Go", "action": "script.known"},
                # The frontend runs `action` and never looks at `service`.
                {
                    "type": "service-button",
                    "title": "Go",
                    "action": "script.known",
                    "service": "script.renamed_away",
                },
            )
        ),
    }

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE) is None


@pytest.mark.parametrize(
    "card",
    [
        _picture_elements(
            {
                "type": "state-label",
                "entity": "sensor.temperature",
                "service": "script.renamed_away",
            },
        ),
        {
            "type": "custom:some-card",
            "service": "script.renamed_away",
            "action": "script.renamed_away",
        },
    ],
    ids=["other-element", "other-card"],
)
async def test_a_service_key_elsewhere_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    card: dict[str, Any],
) -> None:
    """Test a bare `service` or `action` outside the button element is left alone.

    On anything else the key means whatever that card or element says it
    means, and nothing performs it as an action.
    """
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(card),
    }

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE) is None


def _entities_card(*rows: dict[str, Any]) -> dict[str, Any]:
    """Return an entities card holding these rows."""
    return {"type": "entities", "entities": ["light.kitchen", *rows]}


@pytest.mark.parametrize(
    "row",
    [
        {"type": "call-service", "name": "Go", "service": "script.renamed_away"},
        {"type": "call-service", "name": "Go", "action": "script.renamed_away"},
        {"type": "perform-action", "name": "Go", "action": "script.renamed_away"},
        {
            "type": "call-service",
            "name": "Go",
            "action": "script.renamed_away",
            "service": "script.known",
        },
        {
            "type": "call-service",
            "name": "Go",
            "action": "",
            "service": "script.renamed_away",
        },
        {
            "type": "conditional",
            "conditions": [],
            "row": {
                "type": "call-service",
                "name": "Go",
                "action": "script.renamed_away",
            },
        },
    ],
    ids=[
        "service",
        "action",
        "perform-action",
        "action-over-service",
        "empty-action",
        "conditional",
    ],
)
async def test_an_unknown_action_in_a_call_service_row_creates_an_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    row: dict[str, Any],
) -> None:
    """Test an entities card row performing a missing action is reported.

    The call-service row names its action at the top level, under `action` or
    the older `service`, rather than in a tap action, and was never read.
    """
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(_entities_card(row)),
    }

    await repair.async_inspect()

    issue = async_issue_about(issue_registry, _ISSUE)
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["services"] == "- `script.renamed_away`"


@pytest.mark.parametrize(
    "row",
    [
        {"type": "call-service", "name": "Go", "service": "script.known"},
        {"type": "perform-action", "name": "Go", "action": "script.known"},
        # The frontend runs `action` and never looks at `service`.
        {
            "type": "call-service",
            "name": "Go",
            "action": "script.known",
            "service": "script.renamed_away",
        },
        # A tap action of the row's own replaces the one built from `action`.
        {
            "type": "call-service",
            "name": "Go",
            "action": "script.renamed_away",
            "tap_action": {
                "action": "perform-action",
                "perform_action": "script.known",
            },
        },
        # Without a name the row is an error card and runs nothing.
        {"type": "call-service", "action": "script.renamed_away"},
    ],
    ids=[
        "known",
        "known-perform-action",
        "action-over-service",
        "tap-action",
        "no-name",
    ],
)
async def test_a_call_service_row_running_no_missing_action_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    row: dict[str, Any],
) -> None:
    """Test a call-service row is only read for the action it runs."""
    hass.services.async_register("script", "known", lambda _: None)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(_entities_card(row)),
    }

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE) is None


@pytest.mark.parametrize(
    "card",
    [
        _entities_card(
            {"type": "button", "name": "Go", "action": "script.renamed_away"},
            {
                "entity": "light.kitchen",
                "service": "script.renamed_away",
                "action": "script.renamed_away",
            },
        ),
        {
            "type": "custom:some-card",
            "name": "Go",
            "service": "script.renamed_away",
            "action": "script.renamed_away",
        },
        # The row's shape where no entities card builds it.
        {
            "type": "call-service",
            "name": "Go",
            "action": "script.renamed_away",
        },
        {
            "type": "custom:some-card",
            "items": [
                {
                    "type": "call-service",
                    "name": "Go",
                    "service": "script.renamed_away",
                },
                {
                    "type": "perform-action",
                    "name": "Go",
                    "action": "script.renamed_away",
                },
            ],
        },
        # A conditional row hands its `row` over as is, and the frontend
        # knows no `perform-action` row.
        _entities_card(
            {
                "type": "conditional",
                "conditions": [],
                "row": {
                    "type": "perform-action",
                    "name": "Go",
                    "action": "script.renamed_away",
                },
            },
        ),
    ],
    ids=[
        "other-rows",
        "other-card",
        "card-level",
        "in-custom-card",
        "perform-action-in-conditional",
    ],
)
async def test_an_action_key_outside_a_call_service_row_creates_no_issue(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    card: dict[str, Any],
) -> None:
    """Test a bare `service` or `action` outside a call-service row is left alone."""
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard_with_card(card),
    }

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE) is None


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
