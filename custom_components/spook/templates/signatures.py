"""Public arguments of functions available in the running template environment."""

from __future__ import annotations

from annotationlib import Format
from functools import partial
import inspect
from typing import TYPE_CHECKING, Any

from .unknown_functions import template_environment

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_KINDS = {
    inspect.Parameter.POSITIONAL_ONLY: "positional",
    inspect.Parameter.POSITIONAL_OR_KEYWORD: "both",
    inspect.Parameter.KEYWORD_ONLY: "keyword",
    inspect.Parameter.VAR_POSITIONAL: "args",
    inspect.Parameter.VAR_KEYWORD: "kwargs",
}


def _parameters(func: Any, *, piped: bool) -> list[dict[str, Any]] | None:
    """Never include annotations, bound arguments or default values in replies."""
    # Callable objects like states resolve arbitrary attributes as domains.
    # Inspect the class's call method without asking the object for attributes.
    instance = not (inspect.isroutine(func) or isinstance(func, (partial, type)))
    if instance:
        func = inspect.getattr_static(type(func), "__call__", None)
    try:
        params = list(
            inspect.signature(func, annotation_format=Format.STRING).parameters.values()
        )
        # Home Assistant wraps some functions to discard Jinja's context.
        # Only the unwrapped signature tells us whether it still takes one.
        injected = inspect.getattr_static(inspect.unwrap(func), "jinja_pass_arg", None)
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        # A custom integration can supply its own signature implementation.
        return None
    skip = int(instance) + int(injected is not None) + int(piped)
    result = []
    for param in params:
        kind = _KINDS[param.kind]
        if skip and kind in ("positional", "both"):
            skip -= 1
            continue
        result.append(
            {
                "name": param.name,
                "kind": kind,
                "required": param.default is inspect.Parameter.empty
                and kind not in ("args", "kwargs"),
            }
        )
    return result


def _describe(entries: list[tuple[str, str, Any]]) -> list[dict[str, Any]]:
    """Read signatures off the event loop."""
    return [
        {
            "name": name,
            "kind": kind,
            "parameters": _parameters(func, piped=kind != "function"),
        }
        for kind, name, func in entries
    ]


async def async_template_functions(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Take a snapshot on the event loop, including changes by integrations."""
    env = template_environment(hass)
    entries = [
        (kind, name, func)
        for kind, namespace in (
            ("function", env.globals),
            ("filter", env.filters),
            ("test", env.tests),
        )
        for name, func in namespace.items()
        if callable(func)
        and isinstance(name, str)
        and all(part.isidentifier() for part in name.split("."))
    ]
    return await hass.async_add_executor_job(_describe, entries)
