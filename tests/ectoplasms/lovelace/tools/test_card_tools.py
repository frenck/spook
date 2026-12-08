"""Tests for spook__delete_card and spook__move_card."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.dashboards.tools import fingerprint
import pytest

from tests.tool_helpers import async_call_tool

from .house import (
    CLOCK,
    EMPTY_SECTION,
    HEADING,
    HOME,
    KITCHEN,
    LIGHT,
    SECTION,
    STACK,
    async_saved,
    async_set_up_house,
    kitchen,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_DELETE = "spook__delete_card"
_MOVE = "spook__move_card"


@pytest.fixture(autouse=True)
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up the house with its dashboards."""
    await async_set_up_house(hass, hass_storage)


async def test_delete_a_card(hass: HomeAssistant, hass_admin_user: MockUser) -> None:
    """Test a card goes, the cards after it move up, and nothing else changes."""
    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(LIGHT),
    )

    assert not result.error, result.data
    assert result.data["action"] == "deleted"
    assert result.data["type"] == "tile"
    saved = await async_saved(hass)
    assert saved["views"][0]["cards"] == [CLOCK, STACK]
    assert saved["views"][1:] == kitchen()["views"][1:]


@pytest.mark.parametrize(
    ("card", "taken_from", "left"),
    [
        ("cards.2.cards.0", ["views", 0, "cards", 2, "cards"], []),
        ("sections.0.cards.0", ["views", 1, "sections", 0, "cards"], [LIGHT]),
    ],
)
async def test_delete_a_card_in_a_stack_or_section(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    card: str,
    taken_from: list[Any],
    left: list[Any],
) -> None:
    """Test a card in a stack or section leaves only that stack or section."""
    view = "home" if card.startswith("cards") else "cooking"
    before = await async_saved(hass)
    node: Any = before
    for key in [*taken_from, int(card.rsplit(".", 1)[1])]:
        node = node[key]

    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view=view,
        card=card,
        expected_hash=fingerprint(node),
    )

    assert not result.error, result.data
    saved: Any = await async_saved(hass)
    for key in taken_from:
        saved = saved[key]
    assert saved == left


async def test_delete_the_header_card(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the card of a header goes, and the header with its badges stays."""
    dashboard = hass.data["lovelace"].dashboards[KITCHEN]
    config = kitchen()
    config["views"][1] = {
        **config["views"][1],
        "header": {"card": HEADING, "badges_position": "bottom"},
    }
    await dashboard.async_save(config)

    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="cooking",
        card="header.card",
        expected_hash=fingerprint(HEADING),
    )

    assert not result.error, result.data
    assert (await async_saved(hass))["views"][1]["header"] == {
        "badges_position": "bottom"
    }


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"card": "cards.0", "expected_hash": "abc"}, "changed since"),
        ({"card": "cards.9", "expected_hash": "abc"}, "no card at cards.9"),
        ({"card": "sections.0", "expected_hash": "abc"}, "not the position"),
        ({"view": "nope", "card": "cards.0", "expected_hash": "abc"}, "no view"),
        ({"dashboard": "dashboard-yaml"}, "YAML"),
        ({"dashboard": "dashboard-map"}, "strategy"),
    ],
)
async def test_delete_card_refusals(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test every refusal says why, and nothing is saved."""
    before = await async_saved(hass)
    call = {
        "dashboard": KITCHEN,
        "view": "home",
        "card": "cards.0",
        "expected_hash": fingerprint(LIGHT),
        **args,
    }

    result = await async_call_tool(hass, _DELETE, hass_admin_user, **call)

    assert result.error
    assert message in result.data["error"]
    assert await async_saved(hass) == before


async def test_delete_the_card_a_card_wraps_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the card of a conditional card stays: it would wrap nothing."""
    conditional = {"type": "conditional", "conditions": [], "card": LIGHT}
    config = kitchen()
    config["views"][0] = {**HOME, "cards": [conditional]}
    await hass.data["lovelace"].dashboards[KITCHEN].async_save(config)

    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0.card",
        expected_hash=fingerprint(LIGHT),
    )

    assert result.error
    assert "wraps nothing" in result.data["error"]


async def test_delete_card_refused_when_saved_meanwhile(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a dashboard saved between the read and the save is not overwritten."""
    dashboard = hass.data["lovelace"].dashboards[KITCHEN]
    loads = 0
    # The first load is the read, the second the look right before the save.
    look_before_saving = 2
    original = dashboard.async_load

    async def _async_load(*, force: bool) -> dict[str, Any]:
        """Hand out what is stored, saving it over once it was read."""
        nonlocal loads
        loads += 1
        if loads == look_before_saving:
            await dashboard.async_save({**kitchen(), "title": "Changed"})
        return await original(force)

    monkeypatch.setattr(dashboard, "async_load", _async_load)

    result = await async_call_tool(
        hass,
        _DELETE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(LIGHT),
    )

    assert result.error
    assert "changed since" in result.data["error"]
    assert (await async_saved(hass))["views"][0]["cards"][0] == LIGHT


async def test_card_tools_refuse_who_is_not_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is no administrator, or no user at all, changes nothing."""
    before = await async_saved(hass)
    for user in (hass_read_only_user, None):
        for name, args in (
            (_DELETE, {}),
            (_MOVE, {"index": 0}),
        ):
            result = await async_call_tool(
                hass,
                name,
                user,
                dashboard=KITCHEN,
                view="home",
                card="cards.1",
                expected_hash=fingerprint(CLOCK),
                **args,
            )
            assert result.error
    assert await async_saved(hass) == before


async def test_move_a_card_within_its_view(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card moves to another spot among the cards it is with."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(LIGHT),
        index=2,
    )

    assert not result.error, result.data
    assert result.data["action"] == "moved"
    assert result.data["to"]["position"] == "cards.2"
    assert result.data["hash"] == fingerprint(LIGHT)
    assert (await async_saved(hass))["views"][0]["cards"] == [CLOCK, STACK, LIGHT]


async def test_move_a_card_into_a_stack_after_it(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a stack after the card moves up as the card leaves, and still gets it."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(LIGHT),
        into="cards.2",
        into_hash=fingerprint(STACK),
    )

    assert not result.error, result.data
    assert result.data["to"]["position"] == "cards.1.cards.1"
    cards = (await async_saved(hass))["views"][0]["cards"]
    assert cards == [CLOCK, {**STACK, "cards": [*STACK["cards"], LIGHT]}]


async def test_move_a_card_between_sections(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card moves from one section to another of the same view."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="cooking",
        card="sections.0.cards.1",
        expected_hash=fingerprint(LIGHT),
        into="sections.1",
        into_hash=fingerprint(EMPTY_SECTION),
    )

    assert not result.error, result.data
    sections = (await async_saved(hass))["views"][1]["sections"]
    assert sections == [
        {**SECTION, "cards": [HEADING]},
        {**EMPTY_SECTION, "cards": [LIGHT]},
    ]


async def test_move_a_card_to_another_view(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card moves into a section of another view, and leaves its own."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.1",
        expected_hash=fingerprint(CLOCK),
        to_view="cooking",
        into="sections.0",
        into_hash=fingerprint(SECTION),
        index=0,
    )

    assert not result.error, result.data
    assert result.data["to"]["view"]["path"] == "cooking"
    assert result.data["to"]["position"] == "sections.0.cards.0"
    views = (await async_saved(hass))["views"]
    assert views[0]["cards"] == [LIGHT, STACK]
    assert views[1]["sections"][0]["cards"] == [CLOCK, HEADING, LIGHT]
    assert views[2] == kitchen()["views"][2]


async def test_move_a_card_to_where_it_is(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card moved to its own spot saves nothing."""
    before = await async_saved(hass)

    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.1",
        expected_hash=fingerprint(CLOCK),
        index=1,
    )

    assert not result.error, result.data
    assert result.data["action"] == "unchanged"
    assert await async_saved(hass) is before


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"expected_hash": "abc"}, "changed since"),
        ({"into": "cards.2", "into_hash": "abc"}, "changed since"),
        ({"into": "cards.2"}, "into_hash"),
        ({"to_view": "cooking"}, "Give into"),
        ({"to_view": "cooking", "into": "sections.0"}, "into_hash"),
        ({"to_view": 2}, "into_hash"),
        ({"to_view": "nope"}, "no view"),
        ({"into": "cards.1"}, "holds no cards"),
        (
            {"card": "cards.2", "expected_hash": "stack", "into": "cards.2.cards.0"},
            "holds no cards",
        ),
    ],
)
async def test_move_card_refusals(
    hass: HomeAssistant,
    hass_admin_user: MockUser,
    args: dict[str, Any],
    message: str,
) -> None:
    """Test every refusal says why, and nothing is saved."""
    before = await async_saved(hass)
    call = {
        "dashboard": KITCHEN,
        "view": "home",
        "card": "cards.0",
        "expected_hash": fingerprint(LIGHT),
        **args,
    }
    if call["expected_hash"] == "stack":
        call["expected_hash"] = fingerprint(STACK)

    result = await async_call_tool(hass, _MOVE, hass_admin_user, **call)

    assert result.error
    assert message in result.data["error"]
    assert await async_saved(hass) == before


async def test_move_a_stack_into_itself_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a stack does not go into itself."""
    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.2",
        expected_hash=fingerprint(STACK),
        into="cards.2",
        into_hash=fingerprint(STACK),
    )

    assert result.error
    assert "into itself" in result.data["error"]


async def test_move_a_card_into_a_strategy_view_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a card does not go into a view a strategy draws: it would never show."""
    config = kitchen()
    config["views"][2] = {"strategy": {"type": "original-states"}}
    await hass.data["lovelace"].dashboards[KITCHEN].async_save(config)

    result = await async_call_tool(
        hass,
        _MOVE,
        hass_admin_user,
        dashboard=KITCHEN,
        view="home",
        card="cards.0",
        expected_hash=fingerprint(LIGHT),
        to_view=2,
    )

    assert result.error
    assert "strategy" in result.data["error"]
