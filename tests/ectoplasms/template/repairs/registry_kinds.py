"""The three repairs for unknown areas, floors and labels in templates.

They differ only in what they look for, so their tests run for each.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)

from custom_components.spook.ectoplasms.template.repairs import (
    unknown_area_references,
    unknown_floor_references,
    unknown_label_references,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

    from custom_components.spook.repairs import AbstractSpookRepair


@dataclass(frozen=True)
class Kind:
    """What one of the three repairs looks for, and how to make one exist."""

    kind: str
    repair: type[AbstractSpookRepair]
    # The template lookup that takes one.
    function: str
    # Where an action targets one.
    target: str
    create: Callable[[HomeAssistant, str], object]

    @property
    def prefix(self) -> str:
        """Return what the issues of this repair start with."""
        return self.repair.repair

    def lookup(self, value: str = "gone") -> str:
        """Return a template that looks one up."""
        return f"{{{{ {self.function}('{value}') | count > 0 }}}}"


AREAS = Kind(
    "areas",
    unknown_area_references.SpookRepair,
    "area_entities",
    "area_id",
    lambda hass, name: ar.async_get(hass).async_create(name),
)
FLOORS = Kind(
    "floors",
    unknown_floor_references.SpookRepair,
    "floor_areas",
    "floor_id",
    lambda hass, name: fr.async_get(hass).async_create(name),
)
LABELS = Kind(
    "labels",
    unknown_label_references.SpookRepair,
    "label_entities",
    "label_id",
    lambda hass, name: lr.async_get(hass).async_create(name),
)

KINDS = pytest.mark.parametrize(
    "kind",
    [
        pytest.param(AREAS, id="areas"),
        pytest.param(FLOORS, id="floors"),
        pytest.param(LABELS, id="labels"),
    ],
)
