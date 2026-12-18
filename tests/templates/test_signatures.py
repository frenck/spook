"""Argument lists for the full Home Assistant template environment."""

from __future__ import annotations

from functools import partial
import json
from typing import TYPE_CHECKING

from jinja2 import pass_context

from custom_components.spook.templates.signatures import async_template_functions
from custom_components.spook.templates.unknown_functions import template_environment

if TYPE_CHECKING:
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
