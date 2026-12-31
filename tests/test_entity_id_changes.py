"""Tests that every entity of Spook can change its entity ID in place.

Home Assistant changes the entity ID of an entity that is there, and calls its
`async_entity_id_changed`. An entity of a custom integration that sets something
up or cleans something up, and does not have that method, is removed and added
again instead. Home Assistant 2027.11 stops doing that.
"""

from __future__ import annotations

import importlib
import inspect
from pathlib import Path

from homeassistant.helpers.entity import Entity

SPOOK_ROOT = Path(__file__).parents[1] / "custom_components" / "spook"

ADD_REMOVE_METHODS = (
    "async_prepare_to_add_to_hass",
    "async_added_to_hass",
    "async_will_remove_from_hass",
)


def _entities_that_set_something_up() -> set[type[Entity]]:
    """Return the entity classes of Spook with an add or remove method."""
    found = set()
    for path in SPOOK_ROOT.rglob("*.py"):
        source = path.read_text("utf-8")
        if not any(f"def {method}" in source for method in ADD_REMOVE_METHODS):
            continue

        parts = path.relative_to(SPOOK_ROOT).with_suffix("").parts
        module = importlib.import_module(".".join(("custom_components.spook", *parts)))

        for _, entity_class in inspect.getmembers(module, inspect.isclass):
            if (
                entity_class.__module__ == module.__name__
                and issubclass(entity_class, Entity)
                and any(method in vars(entity_class) for method in ADD_REMOVE_METHODS)
            ):
                found.add(entity_class)
    return found


def test_an_entity_that_sets_something_up_handles_a_new_entity_id() -> None:
    """Test each of them has the method itself, a base class does not count.

    Anything it set up under its own entity ID has to move to the new one there.
    """
    entities = _entities_that_set_something_up()
    assert entities

    missing = {
        f"{entity_class.__module__}.{entity_class.__name__}"
        for entity_class in entities
        if "async_entity_id_changed" not in vars(entity_class)
    }
    assert not missing, f"{sorted(missing)} need an async_entity_id_changed"
