# pylint: disable=duplicate-code  # Mirrors test_unknown_area_references by design.
"""Tests for the Lovelace repair's dashboard-level entity extraction.

The repair maps each referenced entity to the view it appears in, for the
issue's edit link. The generic per-node extraction itself is covered by
``tests/dashboards/test_extraction.py``; these tests cover the repair's
view-path bookkeeping on top of it.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any


from homeassistant.exceptions import HomeAssistantError

from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_entity_references import (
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


@pytest.fixture(name="repair")
def repair_fixture(hass: HomeAssistant) -> SpookRepair:
    """Return a ``SpookRepair`` instance wired up to the test ``hass``."""
    return SpookRepair(hass)


def _extract(repair: SpookRepair, config: dict[str, Any]) -> dict[str, int | str]:
    """Return what the dashboard references, keyed by their first view path."""
    return repair._references_by_view_path(config)  # noqa: SLF001


def test_dashboard_with_no_views_returns_empty(repair: SpookRepair) -> None:
    """A dashboard with no ``views`` key yields no entities."""
    assert _extract(repair, {}) == {}


def test_dashboard_non_dict_returns_empty(repair: SpookRepair) -> None:
    """A non-dict config yields no entities."""
    assert _extract(repair, "not a dict") == {}  # type: ignore[arg-type]


def test_dashboard_full_walk(repair: SpookRepair) -> None:
    """Views, badges, cards, and sections are all walked with their view path."""
    config = {
        "views": [
            {
                "title": "Home",
                "path": "home",
                "badges": [{"entity": "sensor.outside_temperature"}],
                "cards": [{"type": "entity", "entity": "light.kitchen"}],
                "sections": [{"cards": [{"type": "entity", "entity": "switch.lamp"}]}],
            }
        ]
    }
    assert _extract(repair, config) == {
        "sensor.outside_temperature": "home",
        "light.kitchen": "home",
        "switch.lamp": "home",
    }


def test_dashboard_uses_view_index_when_path_is_missing(repair: SpookRepair) -> None:
    """A view without a path falls back to its index."""
    config = {
        "views": [
            {"title": "Home", "cards": [{"type": "entity", "entity": "light.kitchen"}]},
            {"title": "Second", "cards": [{"type": "entity", "entity": "switch.lamp"}]},
        ]
    }
    assert _extract(repair, config) == {
        "light.kitchen": 0,
        "switch.lamp": 1,
    }


def test_dashboard_uses_view_index_when_path_is_empty(repair: SpookRepair) -> None:
    """An empty view path falls back to its index."""
    config = {
        "views": [
            {
                "path": "",
                "cards": [{"type": "entity", "entity": "light.kitchen"}],
            },
            "not a view",
            {
                "path": None,
                "cards": [{"type": "entity", "entity": "switch.lamp"}],
            },
        ]
    }
    assert _extract(repair, config) == {
        "light.kitchen": 0,
        "switch.lamp": 2,
    }


def test_dashboard_keeps_first_view_for_duplicate_entity(repair: SpookRepair) -> None:
    """A duplicate entity keeps the first view path by dashboard order."""
    config = {
        "views": [
            {"path": "first", "cards": [{"type": "entity", "entity": "light.kitchen"}]},
            {
                "path": "second",
                "cards": [{"type": "entity", "entity": "light.kitchen"}],
            },
        ]
    }
    assert _extract(repair, config) == {"light.kitchen": "first"}


def test_dashboard_splits_comma_separated_entities_per_view(
    repair: SpookRepair,
) -> None:
    """Comma-separated entity IDs keep the source view path."""
    config = {
        "views": [
            {
                "path": "home",
                "cards": [
                    {"type": "entity", "entity": "light.kitchen, switch.lamp"},
                ],
            }
        ]
    }
    assert _extract(repair, config) == {
        "light.kitchen": "home",
        "switch.lamp": "home",
    }


async def test_inspect_sorts_unknown_entities_in_issue_placeholder(
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The repair message lists unknown entities in a stable order."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Load the dashboard config."""
        del force
        return {
            "views": [
                {
                    "path": "home",
                    "cards": [
                        {"type": "entity", "entity": "switch.z"},
                        {"type": "entity", "entity": "light.a"},
                    ],
                }
            ]
        }

    captured: dict[str, Any] = {}

    def async_create_issue(**kwargs: Any) -> None:
        """Capture the created issue."""
        captured.update(kwargs)

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace",
            config={"title": "Overview"},
            async_load=async_load,
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert captured["translation_placeholders"]["entities"] == (
        "- `light.a`\n- `switch.z`"
    )


def test_dashboard_covers_custom_card_structures(repair: SpookRepair) -> None:
    """Entities buried in a custom card structure are now reached.

    The old per-card walker only recursed into known shapes; the generic
    walker finds references anywhere.
    """
    config = {
        "views": [
            {
                "path": "home",
                "cards": [
                    {
                        "type": "custom:fancy-card",
                        "rows": [{"widget": {"entity": "sensor.custom"}}],
                    },
                ],
            }
        ]
    }
    assert _extract(repair, config) == {"sensor.custom": "home"}


async def test_one_unreadable_dashboard_does_not_stop_the_rest(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A dashboard that will not load must not take the inspection down.

    Home Assistant turns a missing file into `ConfigNotFound`, but a dashboard
    whose YAML does not parse raises straight out of the loader. Letting that
    out left every dashboard after it unchecked, and the repair erroring on
    every pass from then on.
    """
    hass.states.async_set("light.known", "on")

    async def _will_not_load(**_kwargs: Any) -> dict[str, Any]:
        msg = "mapping values are not allowed here"
        raise HomeAssistantError(msg)

    async def _loads_fine(**_kwargs: Any) -> dict[str, Any]:
        return {
            "views": [
                {"path": "home", "cards": [{"type": "entity", "entity": "light.gone"}]}
            ]
        }

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "broken": SimpleNamespace(
            url_path="broken", config=None, async_load=_will_not_load
        ),
        "fine": SimpleNamespace(
            url_path="fine", config={"title": "Fine"}, async_load=_loads_fine
        ),
    }

    await repair.async_inspect()

    assert async_issue_about(
        issue_registry, "lovelace_unknown_entity_references_fine"
    ), "the dashboard after the broken one was never checked"
    assert "could not read dashboard broken" in caplog.text


async def test_a_dashboard_added_mid_round_does_not_end_it(
    repair: SpookRepair,
) -> None:
    """Test the round survives the dashboards changing while it loads one.

    Loading a dashboard hands the event loop a turn, and somebody creating
    or deleting a dashboard in that turn changed the very dictionary being
    walked. The whole round ended in a `RuntimeError`.
    """
    dashboards: dict[str, Any] = {}

    async def _loads_while_another_arrives(*, force: bool) -> dict[str, Any]:
        """Load, while somebody adds a dashboard."""
        del force
        dashboards["new"] = SimpleNamespace(
            url_path="new", config={"title": "New"}, async_load=_loads_fine
        )
        return {"title": "First"}

    async def _loads_fine(*, force: bool) -> dict[str, Any]:
        del force
        return {"title": "Fine"}

    dashboards["first"] = SimpleNamespace(
        url_path="first",
        config={"title": "First"},
        async_load=_loads_while_another_arrives,
    )
    repair._dashboards = dashboards  # noqa: SLF001

    await repair.async_inspect()


def _dashboard_with(url_path: str | None, entity_id: str) -> SimpleNamespace:
    """Return a stored dashboard with one card showing this entity."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {
            "views": [
                {"path": "home", "cards": [{"type": "entity", "entity": entity_id}]}
            ]
        }

    return SimpleNamespace(url_path=url_path, config=None, async_load=_loads)


async def test_the_old_default_dashboard_left_behind_is_not_read(
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The default dashboard moved to an entry of its own; the old one is left.

    Home Assistant keeps the old default under no name, reading a file that
    can outlive the move. Read, it was reported as the Overview with entities
    nobody could find on any dashboard they can open. #1593.
    """
    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {  # noqa: SLF001
        None: _dashboard_with(None, "light.from_february"),
        "lovelace": _dashboard_with("lovelace", "light.porch"),
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert {"light.from_february"} not in reported
    assert reported == [{"light.porch"}]


async def test_the_default_dashboard_is_still_read_before_the_move(
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Without an entry called `lovelace`, the one under no name is the default."""
    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {None: _dashboard_with(None, "light.porch")}  # noqa: SLF001
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert reported == [{"light.porch"}]


def _dashboard(url_path: str, config: dict[str, Any]) -> SimpleNamespace:
    """Return a stored dashboard with this config."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return config

    return SimpleNamespace(
        url_path=url_path, config={"title": url_path}, async_load=_loads
    )


async def test_areas_strategy_hides_and_orders_entities(
    hass: HomeAssistant,
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the entities an areas dashboard hides or orders per area are checked.

    The frontend stores the areas dashboard as its strategy alone, no views,
    and keeps these under each area's `groups_options`, in `hidden` and
    `order`. An entity removed since stays in those lists, and was never
    reported.
    """
    hass.states.async_set("light.office_desk_lamp", "on")
    captured: dict[str, Any] = {}

    def async_create_issue(**kwargs: Any) -> None:
        captured.update(kwargs)

    repair._dashboards = {  # noqa: SLF001
        "dashboard-areas": _dashboard(
            "dashboard-areas",
            {
                "strategy": {
                    "type": "areas",
                    "areas_options": {
                        "office": {
                            "card_size": "small",
                            "groups_options": {
                                "lights": {
                                    "hidden": ["light.office_night_light"],
                                    "order": [
                                        "light.office_ceiling",
                                        "light.office_desk_lamp",
                                    ],
                                },
                            },
                        },
                    },
                },
            },
        ),
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert set(captured["references"]) == {
        "light.office_night_light",
        "light.office_ceiling",
    }
    assert captured["translation_placeholders"]["edit"] == ("/dashboard-areas/0?edit=1")


async def test_hidden_and_order_mean_entities_only_in_groups_options(
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test `hidden` and `order` are not read as entities anywhere else.

    The areas and floors display hide and order areas and floors, an area's
    own options hold no entity list outside its groups, and the same keys on
    any other card are that card's business.
    """
    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {  # noqa: SLF001
        "dashboard-areas": _dashboard(
            "dashboard-areas",
            {
                "strategy": {
                    "type": "areas",
                    "areas_display": {"hidden": ["light.garage"]},
                    "floors_display": {"order": ["sensor.ground_floor"]},
                    "areas_options": {"office": {"hidden": ["light.office_lamp"]}},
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
                                "areas_options": {
                                    "office": {
                                        "groups_options": {
                                            "lights": {"hidden": ["light.lamp"]},
                                        },
                                    },
                                },
                            },
                        ],
                    },
                ],
            },
        ),
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert not reported


async def test_area_view_strategy_hides_and_orders_entities(
    hass: HomeAssistant,
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the entities the view of a single area hides or orders are checked.

    The `area` view strategy carries its `groups_options` directly, not keyed
    by area like the areas dashboard does. An entity removed since stays in
    those lists, and was never reported.
    """
    hass.states.async_set("light.office_desk_lamp", "on")
    captured: dict[str, Any] = {}

    def async_create_issue(**kwargs: Any) -> None:
        captured.update(kwargs)

    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {"path": "home", "cards": []},
                    {
                        "path": "office",
                        "strategy": {
                            "type": "area",
                            "area": "office",
                            "groups_options": {
                                "lights": {
                                    "hidden": ["light.office_night_light"],
                                    "order": [
                                        "light.office_ceiling",
                                        "light.office_desk_lamp",
                                    ],
                                },
                            },
                        },
                    },
                ],
            },
        ),
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert set(captured["references"]) == {
        "light.office_night_light",
        "light.office_ceiling",
    }
    assert captured["translation_placeholders"]["edit"] == "/lovelace/office?edit=1"


async def test_groups_options_mean_entities_only_on_the_area_view_strategy(
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test `groups_options` and its lists are not read anywhere else.

    The area card says `type: area` as well, but `hidden` on it is not one
    of these lists, and `groups_options` on any other card is that card's
    business.
    """
    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {
                        "strategy": {
                            "type": "area",
                            "area": "office",
                            "hidden": ["light.office_lamp"],
                        },
                    },
                    {
                        "cards": [
                            {
                                "type": "custom:some-card",
                                "groups_options": {
                                    "lights": {"hidden": ["light.lamp"]},
                                },
                            },
                        ],
                    },
                ],
            },
        ),
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert not reported


async def _reported_for_card(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> list[set[str]]:
    """Inspect a dashboard holding just this card, and return what is reported."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {"views": [{"path": "home", "cards": [card]}]}

    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()
    return reported


@pytest.mark.parametrize(
    "card",
    [
        {"type": "logbook", "target": {"entity_id": ["log.critical_messages"]}},
        {"type": "logbook", "entities": ["log.critical_messages"]},
    ],
    ids=["target", "entities"],
)
async def test_a_logbook_card_on_a_made_up_entity_is_fine(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> None:
    """Test a logbook card filtering on an ID `logbook.log` made up is not reported.

    The card shows the entries filed under it; no integration has to provide
    the entity for that.
    """
    assert await _reported_for_card(repair, monkeypatch, card) == []


@pytest.mark.parametrize(
    "card",
    [
        {"type": "logbook", "target": {"entity_id": ["light.gone"]}},
        {"type": "logbook", "entities": ["light.gone"]},
    ],
    ids=["target", "entities"],
)
async def test_a_logbook_card_on_a_removed_entity_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> None:
    """Test a logbook card filtering on a real domain still checks the entity."""
    assert await _reported_for_card(repair, monkeypatch, card) == [{"light.gone"}]


async def test_a_made_up_entity_on_another_card_is_still_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an ID under no entity domain is still reported outside a logbook card."""
    card = {"type": "entities", "entities": ["log.critical_messages"]}

    assert await _reported_for_card(repair, monkeypatch, card) == [
        {"log.critical_messages"}
    ]


async def test_a_made_up_entity_elsewhere_on_a_logbook_card_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test only the logbook card's filter is left alone, not the whole card.

    A visibility condition on it is read like on any other card, so a made-up
    ID there is still reported.
    """
    card = {
        "type": "logbook",
        "target": {"entity_id": ["log.critical_messages"]},
        "visibility": [
            {"condition": "state", "entity": "log.visible_when", "state": "on"}
        ],
    }

    assert await _reported_for_card(repair, monkeypatch, card) == [{"log.visible_when"}]


@pytest.mark.parametrize(
    "element",
    [
        {
            "type": "service-button",
            "service": "light.turn_on",
            "service_data": {"entity_id": "light.gone"},
        },
        {
            "type": "service-button",
            "action": "light.turn_on",
            "data": {"entity_id": ["light.gone"]},
        },
        {
            "type": "action-button",
            "action": "light.turn_on",
            "target": {"entity_id": "light.gone"},
        },
    ],
    ids=["service_data", "data", "target"],
)
async def test_an_entity_a_button_element_acts_on_is_checked(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, element: dict[str, Any]
) -> None:
    """Test the entity a picture-elements button hands its action is checked."""
    card = {"type": "picture-elements", "image": "/local/x.png", "elements": [element]}

    assert await _reported_for_card(repair, monkeypatch, card) == [{"light.gone"}]


async def _issue_for_card(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> dict[str, Any]:
    """Inspect a dashboard holding just this card, and return the issue raised."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {"views": [{"path": "home", "cards": [card]}]}

    issue: dict[str, Any] = {}

    def async_create_issue(**kwargs: Any) -> None:
        issue.update(kwargs)

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()
    return issue


async def test_a_missing_entity_written_with_capitals_is_reported_as_written(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entity ID with capitals is reported exactly as the card has it."""
    card = {"type": "tile", "entity": "binary_sensor.Car_Charger_Dispatching"}

    assert await _reported_for_card(repair, monkeypatch, card) == [
        {"binary_sensor.Car_Charger_Dispatching"}
    ]


async def test_an_existing_entity_written_with_capitals_is_reported(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test capitals break a card on an entity that exists, and say which one.

    The frontend looks the entity up exactly as written, so the card shows it
    as unavailable. The repair suggests the lower case one, even when the
    capitals put it too far away for the fuzzy comparison.
    """
    hass.states.async_set("light.kitchen", "on")
    card = {"type": "tile", "entity": "light.KITCHEN"}

    issue = await _issue_for_card(repair, monkeypatch, card)

    assert issue["references"] == {"light.KITCHEN"}
    assert issue["translation_placeholders"]["entities"] == (
        "- `light.KITCHEN` (did you mean `light.kitchen`?)"
    )


async def test_an_existing_entity_written_in_lower_case_is_fine(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the same card naming the entity as Home Assistant has it is clean."""
    hass.states.async_set("light.kitchen", "on")
    card = {"type": "tile", "entity": "light.kitchen"}

    assert await _reported_for_card(repair, monkeypatch, card) == []


@pytest.mark.parametrize(
    "entity",
    ["Kitchen Light", "light.Kitchen-Lamp", "This.Entity_id", "LIGHT.TURN_ON"],
)
async def test_capitals_on_something_that_is_no_entity_id_are_ignored(
    hass: HomeAssistant,
    repair: SpookRepair,
    monkeypatch: pytest.MonkeyPatch,
    entity: str,
) -> None:
    """Test only what is an entity ID once lower cased is read.

    A name, a malformed ID, a placeholder and an action are not entities that
    went missing, whatever their case. On a custom card, since on a core card
    a name or a malformed ID is reported as being no entity ID at all.
    """
    hass.services.async_register("light", "turn_on", lambda _call: None)
    card = {"type": "custom:mushroom-entity-card", "entity": entity}

    assert await _reported_for_card(repair, monkeypatch, card) == []


async def test_a_logbook_card_on_an_entity_with_capitals_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a logbook card filter keeps an entity written with capitals.

    Its domain is a real one once lower cased, so it is no made-up ID, and
    it is reported as written like on any other card.
    """
    card = {"type": "logbook", "target": {"entity_id": ["LIGHT.KITCHEN"]}}

    assert await _reported_for_card(repair, monkeypatch, card) == [{"LIGHT.KITCHEN"}]


# The forum case: an attribute tacked onto the entity ID.
_FORUM_CARD = {
    "type": "entity-filter",
    "entities": ["cover.bedroom_blind.current_position"],
    "state_filter": [0],
    "card": {"type": "entities"},
}


async def test_no_entity_id_in_a_core_card_entity_field_is_reported(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a core card's entity field holding no entity ID at all is reported.

    The frontend looks it up as written, finds nothing, and the card stays
    empty. Said to be no entity ID, without a guess at what was meant, even
    with the cover it starts with right there.
    """
    hass.states.async_set("cover.bedroom_blind", "open")

    issue = await _issue_for_card(repair, monkeypatch, _FORUM_CARD)

    assert issue["references"] == {"cover.bedroom_blind.current_position"}
    assert issue["translation_placeholders"]["entities"] == (
        "- `cover.bedroom_blind.current_position` (not an entity ID)"
    )
    assert issue["translation_placeholders"]["edit"] == "/lovelace/home?edit=1"


@pytest.mark.parametrize(
    "card",
    [
        {"type": "tile", "entity": "Kitchen Light"},
        {"type": "entities", "entities": [{"entity": "light.kitchen.brightness"}]},
        {"type": "glance", "entities": ["light kitchen"]},
        {"type": "logbook", "target": {"entity_id": ["light.kitchen.brightness"]}},
        {
            "type": "heading",
            "badges": [{"type": "entity", "entity": "light.kitchen.brightness"}],
        },
        {
            "type": "picture-elements",
            "image": "/local/x.png",
            "elements": [{"type": "state-label", "entity": "light.Kitchen-Lamp"}],
        },
        {"type": "custom:spook-badges-card", "badges": ["sensor.outside.temperature"]},
        {
            "type": "custom:spook-badges-card",
            "badges": [{"type": "entity", "entity": "sensor.inside temperature"}],
        },
        # A type of nothing makes an entity badge, like no type at all.
        {
            "type": "custom:spook-badges-card",
            "badges": [{"type": None, "entity": "sensor.inside temperature"}],
        },
        {
            "type": "custom:spook-badges-card",
            "badges": [{"type": "", "entity": "sensor.inside temperature"}],
        },
        {
            "type": "vertical-stack",
            "cards": [
                {
                    "type": "conditional",
                    "conditions": [],
                    "card": {"type": "gauge", "entity": "sensor.power.value"},
                }
            ],
        },
    ],
    ids=[
        "tile",
        "entities row",
        "glance",
        "logbook target",
        "heading badge",
        "picture element",
        "badges card, an entity ID on its own",
        "badges card, an entity badge",
        "badges card, a type of null",
        "badges card, an empty type",
        "nested card",
    ],
)
async def test_no_entity_id_in_each_kind_of_core_entity_field_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> None:
    """Test each kind of core entity field is read for one that is no entity ID."""
    issue = await _issue_for_card(repair, monkeypatch, card)

    assert len(issue["references"]) == 1
    assert issue["translation_placeholders"]["entities"].endswith("(not an entity ID)")


async def test_no_entity_id_in_a_view_badge_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a view badge naming no entity ID is reported, as a string or not."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {
            "views": [
                {
                    "path": "home",
                    "badges": [
                        "sensor.outside.temperature",
                        {"entity": "sensor.inside temperature"},
                        # A type of nothing makes an entity badge too.
                        {"type": None, "entity": "sensor.hall temperature"},
                        {"type": "", "entity": "sensor.attic temperature"},
                        # An empty list or mapping is a type to the frontend,
                        # though Python holds them false: no entity badge.
                        {"type": [], "entity": "sensor.cellar temperature"},
                        {"type": {}, "entity": "sensor.shed temperature"},
                    ],
                }
            ]
        }

    reported: list[set[str]] = []

    def async_create_issue(**kwargs: Any) -> None:
        reported.append(set(kwargs["references"]))

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert reported == [
        {
            "sensor.outside.temperature",
            "sensor.inside temperature",
            "sensor.hall temperature",
            "sensor.attic temperature",
        }
    ]


async def test_the_edit_link_opens_the_view_with_the_core_card(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the edit link skips a view where only a custom card has the value.

    The entity walk reads the custom card too, so the first view it sees the
    value on is not the one the issue is about.
    """

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {
            "views": [
                {
                    "path": "custom",
                    "cards": [
                        {
                            "type": "custom:x-card",
                            "entity": "cover.bedroom_blind.current_position",
                        }
                    ],
                },
                {"path": "home", "cards": [_FORUM_CARD]},
            ]
        }

    edits: list[str] = []

    def async_create_issue(**kwargs: Any) -> None:
        edits.append(kwargs["translation_placeholders"]["edit"])

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert edits == ["/lovelace/home?edit=1"]


async def test_the_same_value_on_a_custom_card_is_not_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a custom card's fields are its own business, its cards too."""
    card = {
        "type": "custom:stack-in-card",
        "entity": "cover.bedroom_blind.current_position",
        "cards": [_FORUM_CARD],
    }

    assert await _reported_for_card(repair, monkeypatch, card) == []


@pytest.mark.parametrize(
    "entity",
    [
        "[[entity]]",
        "[[[ return entity ]]]",
        "{{ states('sensor.x') }}",
        "{% if true %}light.a{% endif %}",
        "${entity}",
        "light.*",
        "this.entity_id",
        "this.entity_id.attributes",
        "trigger.entity_id",
        # browser_mod's own dictionary of the browser's entities. #1982.
        "browser_entities.browserID",
        "browser_entities.player",
        "config.entity",
        "all",
        "none",
        "",
        "   ",
        "group.living room",
        "GROUP.living room",
    ],
)
async def test_what_the_dashboard_walk_lets_go_is_not_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, entity: str
) -> None:
    """Test placeholders, templates and patterns are no entity ID gone wrong.

    Something fills them in before a card sees them, or they were never meant
    as one entity.
    """
    card = {"type": "entities", "entities": [entity, {"entity": entity}]}

    assert await _reported_for_card(repair, monkeypatch, card) == []


async def test_a_browser_mod_badge_on_a_view_is_not_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test the badge from issue #1982, as it sits on a view."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {
            "views": [
                {
                    "path": "home",
                    "badges": [
                        {
                            "type": "custom:browser-mod-badge",
                            "entity": "browser_entities.browserID",
                        }
                    ],
                }
            ]
        }

    reported: list[set[str]] = []
    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(
        repair,
        "async_create_issue",
        lambda **kwargs: reported.append(set(kwargs["references"])),
    )

    await repair.async_inspect()

    assert not reported


@pytest.mark.parametrize(
    "card",
    [
        {"type": "statistic", "entity": "sensor:energy_total"},
        {"type": "statistics-graph", "entities": ["sensor:energy_total"]},
        {"type": "logbook", "entities": ["log.critical.messages"]},
        {"type": "entities", "entities": [{"type": "custom:x-row", "entity": "a b"}]},
        {"type": "markdown", "entity_ids": ["not an entity"]},
    ],
    ids=["statistic", "statistics graph", "made up logbook ID", "custom row", "other"],
)
async def test_what_is_no_core_entity_field_is_not_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, card: dict[str, Any]
) -> None:
    """Test fields that take something else, or are not core, are left alone.

    The statistic cards take a statistic ID, and an external one is no entity
    ID. A logbook card's IDs under no domain Home Assistant knows are somebody's
    own.
    """
    assert await _reported_for_card(repair, monkeypatch, card) == []


async def test_a_missing_entity_next_to_one_that_is_no_entity_id(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a missing entity is still reported as before, next to the other."""
    card = {
        "type": "entities",
        "entities": ["light.gone", "cover.bedroom_blind.current_position"],
    }

    issue = await _issue_for_card(repair, monkeypatch, card)

    assert issue["references"] == {
        "light.gone",
        "cover.bedroom_blind.current_position",
    }
    assert issue["translation_placeholders"]["entities"] == (
        "- `light.gone`\n- `cover.bedroom_blind.current_position` (not an entity ID)"
    )


async def test_an_entity_with_capitals_is_not_reported_twice(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entity ID with capitals is reported once, as written."""
    hass.states.async_set("cover.bedroom_blind", "open")
    card = {"type": "tile", "entity": "Cover.Bedroom_Blind"}

    issue = await _issue_for_card(repair, monkeypatch, card)

    assert issue["references"] == {"Cover.Bedroom_Blind"}
    assert issue["translation_placeholders"]["entities"] == (
        "- `Cover.Bedroom_Blind` (did you mean `cover.bedroom_blind`?)"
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


async def test_a_missing_entity_in_a_markdown_template_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an entity the markdown card's template looks up, gone, is reported.

    The card renders `unknown` for it, silently.
    """
    card = _markdown("Outside: {{ states('sensor.outside_temperature') }}")

    assert await _reported_for_card(repair, monkeypatch, card) == [
        {"sensor.outside_temperature"}
    ]


async def test_an_existing_entity_in_a_markdown_template_is_fine(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a markdown card looking up an entity that is there is clean."""
    hass.states.async_set("sensor.outside_temperature", "12")
    card = _markdown("Outside: {{ states('sensor.outside_temperature') }}")

    assert await _reported_for_card(repair, monkeypatch, card) == []


async def test_capitals_in_a_markdown_template_are_fine(
    hass: HomeAssistant, repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a template naming an entity with capitals is neither miscased nor gone.

    Unlike the rest of the dashboard, a template looks the entity up in any
    case, and finds it.
    """
    hass.states.async_set("sensor.temperature", "21")
    card = _markdown("{{ states('Sensor.Temperature') }}")

    assert await _reported_for_card(repair, monkeypatch, card) == []


@pytest.mark.parametrize(
    "content",
    [
        "{{ states(config.entity) }}",
        "{{ states('sensor.' ~ 'outside_temperature') }}",
        "{% raw %}{{ states('sensor.outside_temperature') }}{% endraw %}",
        "{% from 'macros.jinja' import show %}{{ show('sensor.outside_temperature') }}",
        "{{ 'sensor.outside_temperature' }}",
        "The sensor.outside_temperature is plain text",
    ],
    ids=["config", "worked-out", "raw", "macro", "written", "plain-text"],
)
async def test_what_a_markdown_card_does_not_look_up_whole_is_not_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch, content: str
) -> None:
    """Test only a literal looked up whole counts, never an ID worked out."""
    card = _markdown(content)

    assert await _reported_for_card(repair, monkeypatch, card) == []


async def test_no_entity_id_in_a_markdown_template_is_reported(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a template looking up what is no entity ID says so."""
    card = _markdown("{{ states('cover.blind.current_position') }}")

    issue = await _issue_for_card(repair, monkeypatch, card)

    assert issue["references"] == {"cover.blind.current_position"}
    assert issue["translation_placeholders"]["entities"] == (
        "- `cover.blind.current_position` (not an entity ID)"
    )


async def test_the_edit_link_opens_the_view_with_the_markdown_card(
    repair: SpookRepair, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a markdown card deep in a stack on the second view opens that view."""

    async def _loads(*, force: bool) -> dict[str, Any]:
        del force
        return {
            "views": [
                {"path": "home", "cards": [_markdown("Nothing to see")]},
                {
                    "path": "climate",
                    "cards": [
                        {
                            "type": "vertical-stack",
                            "cards": [
                                _markdown("{{ states('sensor.gone') }}"),
                                _markdown("{{ states('sensor.gone.state') }}"),
                            ],
                        }
                    ],
                },
            ]
        }

    issues: list[dict[str, Any]] = []

    def async_create_issue(**kwargs: Any) -> None:
        issues.append(kwargs)

    repair._dashboards = {  # noqa: SLF001
        "lovelace": SimpleNamespace(
            url_path="lovelace", config={"title": "Overview"}, async_load=_loads
        )
    }
    monkeypatch.setattr(repair, "async_create_issue", async_create_issue)

    await repair.async_inspect()

    assert [issue["references"] for issue in issues] == [
        {"sensor.gone", "sensor.gone.state"}
    ]
    assert issues[0]["translation_placeholders"]["edit"] == "/lovelace/climate?edit=1"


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
                    "unused": {
                        "card": _markdown(
                            "{{ states('sensor.gone') }}"
                            "{{ states('cover.blind.current_position') }}"
                        )
                    }
                },
                "views": [{"cards": []}],
            },
        )
    }

    await repair.async_inspect()

    assert (
        async_issue_about(issue_registry, "lovelace_unknown_entity_references_lovelace")
        is None
    )


async def test_a_draft_markdown_card_is_checked_for_entities(
    hass: HomeAssistant,
) -> None:
    """Test a draft markdown card gets the same answer as the repair."""
    found = await async_check_draft(
        hass,
        "dashboard",
        {
            "type": "vertical-stack",
            "cards": [
                _markdown("{{ states('sensor.gone') }}"),
                _markdown("{{ states('cover.blind.current_position') }}"),
            ],
        },
    )

    assert found["entities"] == ["sensor.gone"]
    assert found["not_entity_ids"] == ["cover.blind.current_position"]


async def test_capitals_in_a_draft_markdown_template_are_fine(
    hass: HomeAssistant,
) -> None:
    """Test a draft template naming an entity with capitals is not miscased.

    Only the entity the template cannot find at all is reported, like the
    repair does.
    """
    hass.states.async_set("sensor.temperature", "21")

    found = await async_check_draft(
        hass,
        "dashboard",
        _markdown("{{ states('Sensor.Temperature') }} {{ states('sensor.gone') }}"),
    )

    assert found["entities"] == ["sensor.gone"]


async def test_a_draft_card_with_capitals_is_reported_as_written(
    hass: HomeAssistant,
) -> None:
    """Test a draft card naming an existing entity with capitals is reported.

    The saved dashboard gets a repair for it, so the draft may not pass.
    """
    hass.states.async_set("cover.bedroom_blind", "open")

    found = await async_check_draft(
        hass, "dashboard", {"type": "tile", "entity": "Cover.Bedroom_Blind"}
    )

    assert found["entities"] == ["Cover.Bedroom_Blind"]


@pytest.mark.parametrize(
    "root",
    [
        {"views": [{"path": "home", "cards": []}]},
        {"strategy": {"type": "original-states"}},
    ],
    ids=["views", "strategy"],
)
async def test_a_draft_dashboard_reads_only_its_views_for_markdown_entities(
    hass: HomeAssistant, root: dict[str, Any]
) -> None:
    """Test a markdown card kept at the root of a draft dashboard is not judged there.

    Like decluttering-card's `decluttering_templates`: only drawn, and read,
    where a view uses it. The same card on its own is judged.
    """
    template = _markdown(
        "{{ states('sensor.gone') }}{{ states('cover.blind.current_position') }}"
    )

    found = await async_check_draft(
        hass,
        "dashboard",
        {"decluttering_templates": {"hall": {"card": template}}, **root},
    )

    assert "entities" not in found
    assert "not_entity_ids" not in found
    assert await async_check_draft(hass, "dashboard", template) == {
        "entities": ["sensor.gone"],
        "not_entity_ids": ["cover.blind.current_position"],
    }
