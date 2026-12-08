"""Tests for Spook's tool that tells all of one action, trigger or condition."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import condition, config_validation as cv, trigger
from homeassistant.util.yaml import parse_yaml

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook.search.catalog_detail import (
    _field as field_row,
    async_example,
)
from custom_components.spook.search.catalog_search import (
    DATA_CATALOG_SEARCH,
    CatalogItem,
    Field,
)
from custom_components.spook.const import DOMAIN
import pytest

from ....search.catalog_search_catalog import async_load_catalog

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import ToolResult

    from .conftest import CallTool

# A few of the integrations poll their entities on an interval.
pytestmark = pytest.mark.parametrize("expected_lingering_timers", [True])

_TOOL = "spook__catalog_detail"

# Fewer examples than this in the whole catalog, and something is off.
_SOME_EXAMPLES = 50


@pytest.fixture
async def catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> AsyncIterator[None]:
    """Set up the real catalog, Spook's own actions, triggers and conditions too.

    The tools are found as if Spook were set up, which it is not yet: so
    it is, for real, or its triggers and conditions never load. And the
    search stops after the test, the way Spook unloading does.
    """
    hass.config.components.remove(DOMAIN)
    stop = await async_load_catalog(hass, monkeypatch)
    yield
    if (catalog_search := hass.data.get(DATA_CATALOG_SEARCH)) is not None:
        catalog_search.async_stop()
    stop()


def _data(result: ToolResult) -> dict[str, Any]:
    """Return what the tool answered, which is no error."""
    assert not result.error, result.data
    return result.data


def _field(answer: dict[str, Any], key: str) -> dict[str, Any]:
    """Return one field, or option, of an answer."""
    rows = answer.get("fields") or answer["options"]
    return next(row for row in rows if row["key"] == key)


@pytest.mark.usefixtures("catalog")
async def test_an_action_with_its_fields_in_full(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test light.turn_on comes with ranges, choices, sections and filters."""
    answer = _data(await call(_TOOL, hass_admin_user, id="light.turn_on"))

    assert answer["kind"] == "action"
    assert answer["name"] == "Turn on light"
    assert answer["integration"] == "Light"
    assert answer["response"] == "none"
    assert answer["target"]["entity"] == [{"domain": ["light"]}]
    assert "area_id" in answer["target"]["keys"]

    # In the order Home Assistant describes them.
    keys = [row["key"] for row in answer["fields"]]
    assert keys.index("transition") < keys.index("brightness_pct")

    brightness = _field(answer, "brightness_pct")
    assert brightness["name"] == "Brightness"
    assert brightness["required"] is False
    assert brightness["selector"] == {
        "number": {
            "min": 0,
            "max": 100,
            "step": 1,
            "unit_of_measurement": "%",
            "mode": "slider",
        }
    }
    assert "supported_color_modes" in brightness["filter"]["attribute"]

    transition = _field(answer, "transition")
    assert transition["filter"] == {
        "supported_features": ["light.LightEntityFeature.TRANSITION"]
    }

    flash = _field(answer, "flash")
    assert flash["selector"]["select"]["options"] == [
        {"value": "long", "label": "Long"},
        {"value": "short", "label": "Short"},
    ]
    assert flash["section"] == "additional_fields"
    assert answer["sections"] == [
        {"key": "additional_fields", "name": "Additional options", "collapsed": True}
    ]

    # Nothing is required, so the example is the action alone.
    assert answer["example_yaml"].splitlines()[1:] == [
        "action: light.turn_on",
        "# Add a target: entity_id, device_id, area_id, floor_id or label_id.",
    ]
    assert "homeassistant__call_action" in answer["next"]


@pytest.mark.usefixtures("catalog")
async def test_a_target_with_supported_features(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a target that filters on a feature names it, and no example is made.

    Seeking needs a position, which Home Assistant gives no example of.
    """
    answer = _data(await call(_TOOL, hass_admin_user, id="media_player.media_seek"))

    assert answer["target"]["entity"] == [
        {
            "domain": ["media_player"],
            "supported_features": ["media_player.MediaPlayerEntityFeature.SEEK"],
        }
    ]
    assert _field(answer, "seek_position")["required"] is True
    assert "example_yaml" not in answer


@pytest.mark.usefixtures("catalog")
async def test_an_action_that_only_answers(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an action that returns a response says so, and asks for it.

    Getting events needs an end or a duration, which its description does
    not say: Home Assistant turns the example down, so there is none.
    """
    answer = _data(await call(_TOOL, hass_admin_user, id="calendar.get_events"))
    assert answer["response"] == "only"
    assert _field(answer, "start_date_time")["selector"] == {"datetime": {}}
    assert _field(answer, "start_date_time")["example"] == "2022-03-22 20:00:00"
    assert "example_yaml" not in answer

    answer = _data(await call(_TOOL, hass_admin_user, id="todo.get_items"))
    assert answer["response"] == "only"
    assert "response_variable: response" in answer["example_yaml"]


@pytest.mark.usefixtures("catalog")
async def test_a_trigger_and_a_condition_with_their_options(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the newer ones come with options, their choices, and an example.

    Their options go under `options:`, unlike a classic one.
    """
    trigger = _data(await call(_TOOL, hass_admin_user, id="light.turned_on"))
    assert trigger["kind"] == "trigger"
    behavior = _field(trigger, "behavior")
    assert behavior["default"] == "each"
    assert behavior["selector"]["automation_behavior"]["options"] == [
        "first",
        "all",
        "each",
    ]
    assert trigger["example_yaml"].splitlines()[1:4] == [
        "trigger: light.turned_on",
        "options:",
        "  behavior: each",
    ]
    assert "'options:'" in trigger["next"]
    assert "'target:'" in trigger["next"]

    condition = _data(
        await call(_TOOL, hass_admin_user, id="select.is_option_selected")
    )
    assert condition["kind"] == "condition"
    assert condition["target"]["entity"] == [
        {"domain": ["select"]},
        {"domain": ["input_select"]},
    ]
    option = _field(condition, "option")
    assert option["required"] is True
    assert option["selector"]["state"]["multiple"] is True
    assert _field(condition, "behavior")["selector"]["automation_behavior"][
        "options"
    ] == ["all", "any"]

    sunset = _data(await call(_TOOL, hass_admin_user, id="sun.sunset"))
    assert _field(sunset, "offset")["selector"]["duration"]["mode"] == "offset"


@pytest.mark.usefixtures("catalog")
async def test_a_time_in_an_example_is_quoted(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a time in an example goes in quotes, the way the style guide writes it.

    Unquoted, YAML 1.1 can read one as a number of seconds.
    """
    trigger = _data(await call(_TOOL, hass_admin_user, id="light.turned_on"))

    assert '  for: "00:00:00"' in trigger["example_yaml"].splitlines()
    assert parse_yaml(trigger["example_yaml"])["options"]["for"] == "00:00:00"


@pytest.mark.usefixtures("catalog")
async def test_a_classic_trigger_and_a_building_block(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a classic one comes with the keys the hand-kept list knows.

    `state` is a trigger and a condition, so the kind says which.
    """
    result = await call(_TOOL, hass_admin_user, id="state")
    assert result.error
    assert "trigger and a condition" in result.data["error"]

    answer = _data(await call(_TOOL, hass_admin_user, id="state", kind="trigger"))
    assert answer["name"] == "State"
    assert _field(answer, "entity_id") == {"key": "entity_id", "required": True}
    assert "example_yaml" not in answer
    assert "next to it" in answer["next"]

    delay = _data(await call(_TOOL, hass_admin_user, id="delay"))
    assert delay["building_block"] is True
    assert "response" not in delay


@pytest.mark.usefixtures("catalog")
async def test_a_device_trigger_points_to_what_the_device_offers(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a device trigger is not written from its keys, but copied."""
    answer = _data(await call(_TOOL, hass_admin_user, id="device", kind="trigger"))

    assert "spook__device_automations" in answer["next"]


@pytest.mark.usefixtures("catalog")
async def test_spook_own_action_trigger_and_condition(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test Spook's own come from its own descriptions, the same way."""
    action = _data(await call(_TOOL, hass_admin_user, id="automation.get_traces"))
    assert action["integration"] == "Automation"
    limit = _field(action, "limit")
    assert limit["selector"] == {"number": {"min": 1, "mode": "box", "step": 1}}
    assert limit["example"] == 3  # noqa: PLR2004
    assert _field(action, "only_failed")["default"] is False
    assert action["target"]["entity"] == [{"domain": ["automation"]}]

    cron = _data(await call(_TOOL, hass_admin_user, id="spook.cron"))
    assert _field(cron, "schedule")["example"] == "0 7 * * 1-5"
    assert "  schedule: 0 7 * * 1-5" in cron["example_yaml"]

    chance = _data(await call(_TOOL, hass_admin_user, id="spook.chance"))
    assert chance["kind"] == "condition"
    assert _field(chance, "percentage")["selector"]["number"]["max"] == 100  # noqa: PLR2004
    # It has no target, and its validator turns a 'target:' key down.
    assert "'options:'" in chance["next"]
    assert "'target:'" not in chance["next"]


@pytest.mark.usefixtures("catalog")
async def test_an_unknown_id_names_the_closest(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an ID that is not there points at what comes closest."""
    result = await call(_TOOL, hass_admin_user, id="light.turn_onn")

    assert result.error
    assert "spook__search_catalog" in result.data["error"]
    assert {"kind": "action", "id": "light.turn_on"} in result.data["closest"]

    result = await call(_TOOL, hass_admin_user, id="light.turn_on", kind="trigger")
    assert result.error
    assert "no trigger 'light.turn_on'" in result.data["error"]


@pytest.mark.usefixtures("catalog")
async def test_the_house_language(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a Dutch house gets the names and the labels of choices in Dutch."""
    hass.config.language = "nl"

    answer = _data(await call(_TOOL, hass_admin_user, id="light.turn_on"))

    assert answer["name"] == "Lamp aanzetten"
    assert _field(answer, "brightness_pct")["name"] == "Helderheid"
    assert _field(answer, "flash")["selector"]["select"]["options"] == [
        {"value": "long", "label": "Lang"},
        {"value": "short", "label": "Kort"},
    ]


@pytest.mark.usefixtures("catalog")
async def test_every_search_row_points_here(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test each row of a search names this tool, with arguments it takes."""
    result = await call(
        "spook__search_catalog", hass_admin_user, queries=["state"], limit=50
    )
    rows = result.data["results"]
    assert {row["kind"] for row in rows} >= {"trigger", "condition"}

    tool = next(
        tool for tool in llm_tools.async_get_spook_tools(hass) if tool.name == _TOOL
    )
    for row in rows:
        assert row["next"]["tool"] == _TOOL
        arguments = tool.parameters(row["next"]["arguments"])
        answer = _data(await call(_TOOL, hass_admin_user, **arguments))
        assert (answer["kind"], answer["id"]) == (row["kind"], row["id"])


@pytest.mark.usefixtures("catalog")
async def test_an_example_home_assistant_turns_down_is_left_out(
    call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test an example is only shown when Home Assistant takes it.

    A time pattern needs one of hours, minutes or seconds, and creating a
    scene needs entities or a snapshot of them: neither rule is in the
    description, so neither example is made. The documented entities of
    applying a scene are a block of YAML, shown as the mapping it is.
    """
    pattern = _data(
        await call(_TOOL, hass_admin_user, id="time_pattern", kind="trigger")
    )
    assert "example_yaml" not in pattern

    create = _data(await call(_TOOL, hass_admin_user, id="scene.create"))
    assert "example_yaml" not in create
    assert _field(create, "scene_id")["required"] is True

    apply = _data(await call(_TOOL, hass_admin_user, id="scene.apply"))
    written = parse_yaml(apply["example_yaml"])
    assert written["data"]["entities"]["light.ceiling"] == {
        "state": "on",
        "brightness": 80,
    }

    assert "example_yaml" in _data(
        await call(_TOOL, hass_admin_user, id="light.turn_on")
    )


async def _async_home_assistant_takes(
    hass: HomeAssistant, item: CatalogItem, written: dict[str, Any]
) -> None:
    """Check an example the way an automation or a script would, or raise.

    With a stand-in area for what wants a target: the example leaves the
    target to the model.
    """
    stand_in = {"area_id": "kitchen"}
    if item.kind == "trigger":
        if item.target is not None:
            written = {**written, "target": stand_in}
        await trigger.async_validate_trigger_config(hass, cv.TRIGGER_SCHEMA([written]))
    elif item.kind == "condition":
        if item.target is not None:
            written = {**written, "target": stand_in}
        await condition.async_validate_condition_config(
            hass, cv.CONDITION_SCHEMA(written)
        )
    else:
        cv.script_action(written)
        domain, _, action = written["action"].partition(".")
        schema = hass.services.async_services_for_domain(domain)[action].schema
        if schema is not None:
            data = written.get("data", {})
            if item.target is not None:
                data = {**data, **stand_in}
            schema(data)


@pytest.mark.usefixtures("catalog")
async def test_every_example_is_taken_by_home_assistant(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every example of the whole catalog, read back, passes Home Assistant.

    Read back from the YAML a model gets to see, so what is written down
    is what is checked.
    """
    await call(_TOOL, hass_admin_user, id="light.turn_on")
    index = await hass.data[DATA_CATALOG_SEARCH].async_index()

    checked = 0
    for item in index.items:
        if (example := await async_example(hass, item)) is None:
            continue
        written = parse_yaml(example)
        await _async_home_assistant_takes(hass, item, written)
        checked += 1

    # Most of the catalog has an example: this is not a check of nothing.
    assert checked > _SOME_EXAMPLES


def test_a_choose_spells_out_the_selectors_it_holds() -> None:
    """Test a behavior inside a choose gets its choices, like one on its own.

    And a default is kept as written: a supported_features key in it is a
    value, not a filter to decode.
    """
    item = CatalogItem(
        kind="action",
        id="script.wake_up",
        domain="script",
        integration="Script",
        name="Wake up",
    )
    row = field_row(
        Field(
            key="how",
            config={
                "default": {"supported_features": 1},
                "selector": {
                    "choose": {
                        "choices": {
                            "behavior": {
                                "selector": {"automation_behavior": {"mode": "trigger"}}
                            }
                        }
                    }
                },
            },
        ),
        item,
        {},
        ["script"],
    )
    nested = row["selector"]["choose"]["choices"]["behavior"]["selector"]
    assert nested["automation_behavior"]["options"] == ["first", "all", "each"]
    assert row["default"] == {"supported_features": 1}
