"""Argument lists for the full Home Assistant template environment."""

from __future__ import annotations

from functools import partial
import json
from typing import TYPE_CHECKING

from jinja2 import pass_context

from custom_components.spook.templates.signatures import async_template_functions
from custom_components.spook.templates.unknown_functions import template_environment

if TYPE_CHECKING:
    import pytest

    from homeassistant.core import HomeAssistant


async def test_visible_arguments(hass: HomeAssistant) -> None:
    """Omit Jinja's injected context and the value on the left of the pipe."""
    params = {
        (item["kind"], item["name"]): [p["name"] for p in item["parameters"]]
        for item in await async_template_functions(hass)
        if item["parameters"] is not None
    }
    assert params["function", "states"] == ["entity_id", "rounded", "with_unit"]
    assert params["function", "is_state"] == ["entity_id", "state"]
    assert params["function", "state_attr"] == ["entity_id", "name"]
    assert params["function", "now"] == []
    assert params["filter", "states"] == ["rounded", "with_unit"]
    assert params["filter", "state_attr"] == ["name"]
    assert params["filter", "map"] == ["args", "kwargs"]
    assert params["test", "is_state"] == ["state"]
    assert params["test", "defined"] == []


async def test_custom_calls(hass: HomeAssistant) -> None:
    """Never run helpers or serialize their default or bound values."""
    called = False

    def custom(_bound: str, user: str, /, *, option: str = "private") -> None:
        nonlocal called
        del user, option
        called = True

    @pass_context
    def contextual(_context: object, value: str, *rest: str) -> None:
        nonlocal called
        del value, rest
        called = True

    env = template_environment(hass)
    env.globals.update(
        custom=partial(custom, "secret"), constant=123, contextual=contextual
    )
    functions = {
        item["name"]: item["parameters"]
        for item in await async_template_functions(hass)
        if item["kind"] == "function"
    }
    assert not called
    assert "constant" not in functions
    assert functions["custom"] == [
        {"name": "user", "kind": "positional", "required": True},
        {"name": "option", "kind": "keyword", "required": False},
    ]
    assert functions["contextual"] == [
        {"name": "value", "kind": "both", "required": True},
        {"name": "rest", "kind": "args", "required": False},
    ]
    assert "secret" not in json.dumps(functions)
    del env.globals["custom"]
    assert not any(
        item["name"] == "custom" for item in await async_template_functions(hass)
    )


async def test_descriptions(hass: HomeAssistant) -> None:
    """Describe real wrappers and built-in filters without exporting whole docs."""
    items = {
        (item["kind"], item["name"]): item
        for item in await async_template_functions(hass)
    }
    for key in ("is_state", "area_name", "state_attr"):
        assert items["function", key]["description"]
    assert (
        items["function", "is_state"]["description"]
        == items["test", "is_state"]["description"]
    )
    assert (
        items["filter", "state_attr"]["description"]
        == items["function", "state_attr"]["description"]
    )
    assert items["filter", "map"]["description"] == (
        "Applies a filter on a sequence of objects or looks up an attribute."
    )
    assert "description" not in items["function", "states"]
    for item in items.values():
        if "description" in item:
            assert item["description"].splitlines() == [item["description"]]


async def test_untrusted_descriptions(hass: HomeAssistant) -> None:
    """A trusted helper name or copied module does not establish provenance."""
    env = template_environment(hass)
    reads = []

    class Dynamic:
        """Private instance documentation."""

        def __getattribute__(self, key: str) -> object:
            reads.append(key)
            raise AttributeError(key)

        def __call__(self, entity: str) -> str:
            """Private call documentation."""
            return entity

    def custom(value: str = "private default") -> str:
        """Private function documentation."""
        return value

    custom.__module__ = "homeassistant.helpers.template.extensions.state"
    env.globals.update(is_state=custom, bound=partial(custom), dynamic=Dynamic())
    functions = {
        item["name"]: item
        for item in await async_template_functions(hass)
        if item["kind"] == "function"
    }
    assert not reads
    for name in ("is_state", "bound", "dynamic"):
        assert "description" not in functions[name]
        assert "private" not in json.dumps(functions[name]).lower()
    assert functions["dynamic"]["parameters"] == [
        {"name": "entity", "kind": "both", "required": True}
    ]


async def test_wrapper_cycle(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A cyclic wrapper cannot prevent listing the other helpers."""
    helper = template_environment(hass).globals["is_state"]
    monkeypatch.setattr(helper, "__wrapped__", helper)
    functions = {
        item["name"]: item
        for item in await async_template_functions(hass)
        if item["kind"] == "function"
    }
    assert "description" not in functions["is_state"]
    assert functions["area_name"]["description"]
