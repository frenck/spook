"""Tests for what two versions do differently at the same moment."""

from __future__ import annotations

import threading
from typing import TYPE_CHECKING, Any, Final

import pytest

from homeassistant.setup import async_setup_component

from custom_components.spook.dry_run import editor
from custom_components.spook.dry_run.editor import Question, async_editor_dry_run

from .conftest import automation

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("house")

HALL: Final = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}
COFFEE: Final = {"action": "switch.turn_on", "target": {"entity_id": "switch.coffee"}}
BOO: Final = {"action": "notify.phone", "data": {"message": "Boo"}}
WAIT: Final = {"delay": 5}
PARALLEL: Final = {"parallel": [HALL]}


def _is(entity_id: str, state: str) -> dict[str, Any]:
    """Return a state condition."""
    return {"condition": "state", "entity_id": entity_id, "state": state}


DOOR_OPEN: Final = _is("binary_sensor.door", "on")
DOOR_CLOSED: Final = _is("binary_sensor.door", "off")


async def _compared(
    hass: HomeAssistant, saved: dict[str, Any], draft: dict[str, Any], **more: Any
) -> dict[str, Any]:
    """Return the two versions compared."""
    answer = await async_editor_dry_run(
        hass, Question(kind="automation", config=draft, saved=saved, **more)
    )
    return answer["compared"]


@pytest.mark.parametrize(
    ("saved", "draft"),
    [
        ([HALL], [HALL]),
        # A name does nothing.
        ([HALL], [{**HALL, "alias": "The hall"}]),
        # Nor does a condition around a step that holds.
        ([HALL], [{"if": [DOOR_OPEN], "then": [HALL]}]),
        ([HALL], [DOOR_OPEN, HALL]),
        # Or an option above the one it takes, that it does not take.
        (
            [{"choose": [{"conditions": [DOOR_OPEN], "sequence": [HALL]}]}],
            [
                {
                    "choose": [
                        {"conditions": [DOOR_CLOSED], "sequence": [BOO]},
                        {"conditions": [DOOR_OPEN], "sequence": [HALL]},
                    ]
                }
            ],
        ),
        # A step that is new, and disabled.
        ([HALL], [{**BOO, "enabled": False}, HALL]),
        # What is not known is the same in both, further down in one of them.
        ([WAIT, HALL], [{"variables": {"level": 1}}, WAIT, HALL]),
    ],
)
async def test_both_do_the_same(
    hass: HomeAssistant, saved: list[Any], draft: list[Any]
) -> None:
    """Test what is written another way, and does the same with these values."""
    answer = await _compared(hass, automation(*saved), automation(*draft))

    assert answer["same"] is True
    assert answer["differences"] == []


@pytest.mark.parametrize(
    ("saved", "draft", "differences"),
    [
        # One step at the top, and nothing below it is different.
        (
            [HALL, BOO],
            [COFFEE, HALL, BOO],
            [{"what": "only", "in": "draft", "draft": "action/0"}],
        ),
        (
            [HALL, COFFEE],
            [HALL],
            [{"what": "only", "in": "saved", "saved": "action/1"}],
        ),
        (
            [HALL],
            [{**HALL, "enabled": False}],
            [{"what": "only", "in": "saved", "saved": "action/0"}],
        ),
        (
            [HALL],
            [{**HALL, "data": {"brightness_pct": 50}}],
            [
                {
                    "what": "step",
                    "saved": "action/0",
                    "draft": "action/0",
                    "different": ["data", "effect"],
                }
            ],
        ),
        (
            [HALL],
            [
                {
                    "action": "light.turn_on",
                    "target": {"entity_id": ["light.hall", "light.lounge"]},
                }
            ],
            [
                {
                    "what": "step",
                    "saved": "action/0",
                    "draft": "action/0",
                    "different": ["entities"],
                }
            ],
        ),
        (
            [{"if": [DOOR_OPEN], "then": [HALL], "else": [BOO]}],
            [{"if": [DOOR_CLOSED], "then": [HALL], "else": [BOO]}],
            [
                {"what": "branch", "saved": "action/0", "draft": "action/0"},
                {"what": "only", "in": "saved", "saved": "action/0/then/0"},
                {"what": "only", "in": "draft", "draft": "action/0/else/0"},
            ],
        ),
        (
            [HALL, BOO],
            [BOO, HALL],
            [{"what": "order", "saved": "action/1", "draft": "action/0"}],
        ),
        (
            [WAIT],
            [{"delay": 10}],
            [
                {
                    "what": "step",
                    "saved": "action/0",
                    "draft": "action/0",
                    "different": ["delay"],
                }
            ],
        ),
        (
            [{"wait_template": "{{ is_state('light.hall', 'on') }}"}],
            [{"wait_template": "{{ is_state('light.hall', 'blue') }}"}],
            [
                {
                    "what": "step",
                    "saved": "action/0",
                    "draft": "action/0",
                    "different": ["wait"],
                }
            ],
        ),
        (
            [DOOR_OPEN],
            [DOOR_CLOSED],
            [{"what": "end"}],
        ),
    ],
)
async def test_what_is_different(
    hass: HomeAssistant,
    saved: list[Any],
    draft: list[Any],
    differences: list[dict[str, Any]],
) -> None:
    """Test each kind of difference, and that nothing else is one."""
    answer = await _compared(hass, automation(*saved), automation(*draft))

    assert answer["same"] is False
    assert answer["differences"] == differences
    assert answer["until"] is None


async def test_conditions_at_the_top(hass: HomeAssistant) -> None:
    """Test one version runs and the other does not."""
    answer = await _compared(
        hass,
        automation(HALL, conditions=[DOOR_CLOSED]),
        automation(HALL, conditions=[DOOR_OPEN]),
    )

    assert answer["differences"] == [
        {"what": "conditions", "saved": False, "draft": True},
        {"what": "only", "in": "draft", "draft": "action/0"},
    ]


async def test_it_ends_where_one_cannot_tell(hass: HomeAssistant) -> None:
    """Test nothing is said of what comes after a step Spook cannot tell."""
    answer = await _compared(
        hass, automation(HALL, PARALLEL, BOO), automation(HALL, COFFEE)
    )

    # The switch is only in the draft, and the other can turn it on too, for
    # all Spook knows.
    assert answer["same"] is None
    assert answer["differences"] == []
    assert answer["until"] == {"saved": "action/1", "draft": None}

    # What came before it still counts.
    answer = await _compared(
        hass, automation(HALL, PARALLEL), automation(BOO, HALL, PARALLEL)
    )
    assert answer["same"] is False
    assert answer["until"] == {"saved": "action/1", "draft": "action/2"}


async def test_a_condition_at_the_top_that_cannot_be_told(hass: HomeAssistant) -> None:
    """Test nothing is compared when a condition reads what is not known."""
    unknown = {"condition": "template", "value_template": "{{ trigger.id == 'x' }}"}

    answer = await _compared(
        hass, automation(HALL), automation(HALL, conditions=[unknown])
    )

    assert answer["same"] is None
    assert answer["until"] == {"saved": None, "draft": "condition"}


@pytest.mark.parametrize(
    ("saved", "draft"),
    [
        ("{{ trigger.one }}", "{{ trigger.other }}"),
        ("{{ trigger.one }}", "Boo"),
    ],
)
async def test_what_is_not_known_is_not_the_same(
    hass: HomeAssistant, saved: str, draft: str
) -> None:
    """Test two things that are not known are not called the same."""
    answer = await _compared(
        hass,
        automation({"action": "notify.phone", "data": {"message": saved}}),
        automation({"action": "notify.phone", "data": {"message": draft}}),
    )

    assert answer["same"] is None
    assert answer["not_known"] == [
        {
            "what": "step",
            "saved": "action/0",
            "draft": "action/0",
            "different": ["data"],
        }
    ]


async def test_a_variable_each_version_sets_is_not_the_same(
    hass: HomeAssistant,
) -> None:
    """Test a step written the same can still say something else."""
    says = {"action": "notify.phone", "data": {"message": "{{ text }}"}}

    answer = await _compared(
        hass,
        automation(says, variables={"text": "{{ trigger.one }}"}),
        automation(says, variables={"text": "{{ trigger.other }}"}),
    )

    assert answer["same"] is None


async def test_identical_versions_are_the_same_whatever_happens(
    hass: HomeAssistant,
) -> None:
    """Test a version that only has another name is no question at all."""
    answer = await _compared(
        hass, automation(PARALLEL), automation(PARALLEL, alias="Another name")
    )

    assert answer["same"] is True
    assert answer["identical"] is True


def _fires(**data: Any) -> dict[str, Any]:
    """Return a step that fires an event with this data."""
    return {"event": "meeting", "event_data": data}


@pytest.mark.parametrize(
    ("saved", "draft"),
    [
        # A name in the data of somebody is no name of the step.
        *(
            (_fires(**{key: "one"}), _fires(**{key: "other"}))
            for key in ("id", "alias", "note", "description")
        ),
        (_fires(more={"id": 1}), _fires(more={"id": 2})),
        ({**BOO, "data": {"id": 1}}, {**BOO, "data": {"id": 2}}),
        # Python takes these for the same, and who gets them does not.
        (_fires(ok=True), _fires(ok=1)),
        (_fires(level=1), _fires(level=1.0)),
        # Further on than an answer shows of it.
        (_fires(said="x" * 1000 + "a"), _fires(said="x" * 1000 + "b")),
    ],
)
async def test_data_that_is_different(
    hass: HomeAssistant, saved: dict[str, Any], draft: dict[str, Any]
) -> None:
    """Test every difference in what a step sends counts."""
    answer = await _compared(hass, automation(saved), automation(draft))

    assert "identical" not in answer
    assert answer["same"] is False
    assert answer["differences"] == [
        {
            "what": "step",
            "saved": "action/0",
            "draft": "action/0",
            "different": ["data"],
        }
    ]


@pytest.mark.parametrize("key", ["id", "alias", "note", "description"])
async def test_data_that_is_not_known(hass: HomeAssistant, key: str) -> None:
    """Test two things under a name are not called the same without knowing it."""
    answer = await _compared(
        hass,
        automation(_fires(**{key: "{{ trigger.one ~ 'a' }}"})),
        automation(_fires(**{key: "{{ trigger.one ~ 'b' }}"})),
    )

    assert answer["same"] is None


async def test_variables_in_another_order(hass: HomeAssistant) -> None:
    """Test a variable reads the ones that are before it."""
    says = {"action": "notify.phone", "data": {"message": "{{ second }}"}}
    one = {"first": "Boo", "second": "{{ first | default('Nobody') }}"}
    other = dict(reversed(one.items()))

    for saved, draft in (
        (automation({"variables": one}, says), automation({"variables": other}, says)),
        (automation(says, variables=one), automation(says, variables=other)),
    ):
        answer = await _compared(hass, saved, draft)

        assert answer["same"] is False
        assert [found["different"] for found in answer["differences"]] == [["data"]]


async def test_the_order_of_other_keys_does_nothing(hass: HomeAssistant) -> None:
    """Test a step with its keys the other way around is written the same."""
    fires = _fires(one=1, two=2)
    turned = {
        "event_data": dict(reversed(fires["event_data"].items())),
        "event": "meeting",
    }

    answer = await _compared(
        hass, automation(PARALLEL, fires), automation(PARALLEL, turned)
    )

    assert answer["identical"] is True


async def test_another_trigger_id(hass: HomeAssistant) -> None:
    """Test the ID of a trigger is read by a condition, so it is no name."""
    only_door = {"if": [{"condition": "trigger", "id": "door"}], "then": [HALL]}
    saved = automation(only_door)
    draft = automation(only_door)
    draft["triggers"] = [{**draft["triggers"][0], "id": "gate"}]

    answer = await _compared(hass, saved, draft, trigger={"index": 0})
    assert answer["same"] is False

    other_id = {"if": [{"condition": "trigger", "id": "gate"}], "then": [HALL]}
    answer = await _compared(hass, saved, automation(other_id), trigger={"index": 0})
    assert answer["same"] is False


async def test_names_all_the_way_down(hass: HomeAssistant) -> None:
    """Test a name does nothing, wherever a name is one."""

    def named(name: str) -> dict[str, Any]:
        """Return an automation with this name on everything that can have one."""
        door = {**DOOR_OPEN, "alias": name}
        hall = {**HALL, "alias": name}
        return automation(
            PARALLEL,
            {"alias": name, "if": [door], "then": [hall], "else": [hall]},
            {
                "choose": [{"alias": name, "conditions": [door], "sequence": [hall]}],
                "default": [hall],
            },
            {"repeat": {"while": [door], "sequence": [hall]}},
            {"parallel": [{"sequence": [hall]}]},
            alias=name,
            description=name,
            conditions=[{"condition": "or", "alias": name, "conditions": [door]}],
        )

    answer = await _compared(hass, named("One"), named("Other"))

    assert answer["identical"] is True


@pytest.mark.parametrize("key", ["alias", "id"])
async def test_another_name_for_what_it_waits_for(
    hass: HomeAssistant, key: str
) -> None:
    """Test it waits for the same thing, whatever that is called."""
    door = {"trigger": "state", "entity_id": "binary_sensor.door"}

    answer = await _compared(
        hass,
        automation({"wait_for_trigger": [{**door, key: "one"}]}),
        automation({"wait_for_trigger": [{**door, key: "other"}]}),
    )

    assert answer["same"] is True


async def test_script_fields(hass: HomeAssistant) -> None:
    """Test what is said about a field does nothing, whatever the field is called."""

    def with_field(name: str, about: str) -> dict[str, Any]:
        """Return a script that takes one field."""
        return {"fields": {name: {"description": about}}, "sequence": [PARALLEL]}

    async def identical(saved: dict[str, Any], draft: dict[str, Any]) -> bool:
        """Return whether at most the names differ."""
        answer = await async_editor_dry_run(
            hass, Question(kind="script", config=draft, saved=saved)
        )
        return answer["compared"].get("identical", False)

    saved = with_field("id", "One")
    assert await identical(saved, with_field("id", "Other"))
    assert not await identical(saved, with_field("alias", "One"))


async def test_both_see_the_same_moment(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a sensor that changes between the two walks is no difference."""
    saved = automation({"if": [DOOR_OPEN], "then": [HALL]})
    draft = automation(BOO, {"if": [DOOR_OPEN], "then": [HALL]})

    real = editor.async_walk
    walks: list[Any] = []

    async def _and_then_the_door_closes(*args: Any, **kwargs: Any) -> Any:
        walks.append(args)
        answer = await real(*args, **kwargs)
        hass.states.async_set("binary_sensor.door", "off")
        return answer

    monkeypatch.setattr(editor, "async_walk", _and_then_the_door_closes)
    answer = await _compared(hass, saved, draft)

    assert len(walks) == len((saved, draft))
    assert answer["differences"] == [
        {"what": "only", "in": "draft", "draft": "action/0"}
    ]


async def test_the_home_does_not_wait_for_the_comparison(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test two long runs are held against each other outside the event loop."""
    real = editor.compared
    on_the_loop: list[bool] = []

    def _where(*sides: Any) -> dict[str, Any]:
        on_the_loop.append(threading.get_ident() == hass.loop_thread_id)
        return real(*sides)

    monkeypatch.setattr(editor, "compared", _where)
    answer = await _compared(hass, automation(HALL), automation(BOO, HALL))

    assert on_the_loop == [False]
    assert answer["same"] is False


async def test_steps_that_moved_are_matched_in_order(hass: HomeAssistant) -> None:
    """Test the first of two steps that are alike goes with the first of two."""
    answer = await _compared(
        hass,
        automation(BOO, BOO, HALL, COFFEE, WAIT),
        automation(HALL, COFFEE, WAIT, BOO, BOO),
    )

    assert answer["differences"] == [
        {"what": "order", "saved": "action/0", "draft": "action/3"},
        {"what": "order", "saved": "action/1", "draft": "action/4"},
    ]


async def test_the_same_trigger_under_another_number(hass: HomeAssistant) -> None:
    """Test a trigger added at the top is not what starts the saved version."""
    door = {"trigger": "state", "entity_id": "binary_sensor.door"}
    phone = {"trigger": "event", "event_type": "phone"}
    says = {"action": "notify.phone", "data": {"message": "{{ trigger.platform }}"}}
    saved = {"triggers": [door], "actions": [says]}
    draft = {"triggers": [phone, door], "actions": [says]}

    answer = await _compared(hass, saved, draft, trigger={"index": 1})
    assert answer["same"] is True

    answer = await _compared(hass, saved, draft, trigger={"index": 0})
    assert answer == {"problem": {"code": "no_such_trigger_saved", "facts": {}}}


async def test_a_saved_version_that_is_not_valid(hass: HomeAssistant) -> None:
    """Test the draft is walked all the same."""
    answer = await async_editor_dry_run(
        hass,
        Question(
            kind="automation", config=automation(HALL), saved=automation({"nope": 1})
        ),
    )

    assert answer["run"]["end"] == {"how": "finished"}
    assert answer["compared"]["problem"]["code"] == "invalid"


async def test_a_loop_is_told_once(hass: HomeAssistant) -> None:
    """Test what every round does otherwise is one difference, not three."""
    dimmed = {**HALL, "data": {"brightness_pct": 50}}

    answer = await _compared(
        hass,
        automation({"repeat": {"count": 3, "sequence": [HALL]}}),
        automation({"repeat": {"count": 3, "sequence": [dimmed]}}),
    )

    step = "action/0/repeat/sequence/0"
    assert answer["same"] is False
    assert [found for found in answer["differences"] if found.get("saved") == step] == [
        {
            "what": "step",
            "saved": step,
            "draft": step,
            "different": ["data", "effect"],
        }
    ]


async def test_another_number_of_rounds(hass: HomeAssistant) -> None:
    """Test a round more is a difference."""
    answer = await _compared(
        hass,
        automation({"repeat": {"count": 2, "sequence": [HALL]}}),
        automation({"repeat": {"count": 3, "sequence": [HALL]}}),
    )

    assert answer["same"] is False
    assert answer["until"] is None


@pytest.mark.parametrize(
    "call",
    [
        {"action": "script.leave"},
        {"action": "script.turn_on", "target": {"entity_id": "script.leave"}},
    ],
)
async def test_a_script_that_cannot_be_told(
    hass: HomeAssistant, call: dict[str, Any]
) -> None:
    """Test comparing ends where a script does something not known, also beside."""
    leave = {"sequence": [BOO, PARALLEL]}
    assert await async_setup_component(hass, "script", {"script": {"leave": leave}})

    answer = await _compared(hass, automation(call, HALL), automation(call, COFFEE))

    stuck = "action/0/script.leave/sequence/1"
    assert answer["same"] is None
    assert answer["until"] == {"saved": stuck, "draft": stuck}
