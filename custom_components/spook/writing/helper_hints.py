"""Spook - Your homie. Where a template being written is a helper of Spook.

The same reading as the candidates Spook lists for a whole home: the shapes
in `templates/helper_candidates.py` say what counts, and nothing here adds to
them. This only finds the templates in the text of an editor, and where each
one is written.

Only the helpers that come with Spook. The min/max helper is one of Home
Assistant itself, and has no page here to lead to.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.helpers import entity_registry as er

from ..base.configuration_cache import read_once
from ..references.extraction import names_given_to_templates
from ..templates.helper_candidates import calibration_shape, time_in_state_shapes
from .template_checking import templates_rendered_in_yaml

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

    from ..templates.helper_candidates import Shape

KINDS: Final = ("automation", "script", "template")

# Whoever uses a blueprint cannot change what it holds.
_USE_BLUEPRINT: Final = "use_blueprint"


@dataclass(frozen=True, slots=True)
class Hint:
    """A template that does what a helper does, and where it is written."""

    start: int
    end: int
    helper: str
    sources: tuple[str, ...]


async def async_helper_hints(hass: HomeAssistant, text: str, kind: str) -> list[Hint]:
    """Return where the text of an editor does by hand what a helper does.

    Nothing about an entity Home Assistant does not know: that is a mistake
    to solve first, and other checks say so.
    """
    hints = await hass.async_add_executor_job(_hints, text, kind)
    registry = er.async_get(hass)
    return [
        hint
        for hint in hints
        if all(
            hass.states.get(source) is not None or registry.async_get(source)
            for source in hint.sources
        )
    ]


def _hints(text: str, kind: str) -> list[Hint]:
    """Read the text, off the event loop."""
    # Every round of typing is new text, so nothing here is worth remembering.
    with read_once():
        templates, config = templates_rendered_in_yaml(text)
        names_given = names_given_to_templates(config)

    blocks = config if isinstance(config, list) else [config]
    if any(isinstance(block, dict) and _USE_BLUEPRINT in block for block in blocks):
        return []

    # By the YAML it was read from, as the same text can be written twice.
    states = {
        id(getattr(state, "node", None))
        for block in blocks
        for state in _sensor_states(block)
        if kind == "template"
    }
    return [
        Hint(template.start, template.end, shape.helper, shape.sources)
        for template in templates
        for shape in _shapes(
            template.template, names_given, is_state=id(template.node) in states
        )
    ]


def _sensor_states(block: Any) -> Iterator[Any]:
    """Yield the state of each sensor that follows every change.

    A block with triggers takes a sample when one fires, which is not what a
    helper does.
    """
    if not isinstance(block, dict) or "trigger" in block or "triggers" in block:
        return

    sensors = block.get("sensor")
    for sensor in sensors if isinstance(sensors, list) else [sensors]:
        if isinstance(sensor, dict) and "state" in sensor:
            yield sensor["state"]


def _shapes(
    template: str, names_given: frozenset[str], *, is_state: bool
) -> list[Shape]:
    """Return what a template works out that a helper of Spook does."""
    try:
        shapes = time_in_state_shapes(template, names_given)
        if is_state and (shape := calibration_shape(template, names_given)):
            shapes.append(shape)
    except RecursionError:
        # Nested deeper than Python goes is no shape a helper takes.
        return []
    return shapes
