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


def _entity_classes() -> set[type[Entity]]:
    """Return every entity class of Spook."""
    found = set()
    for pattern in ("ectoplasms/*/*.py", "integrations/*/*.py"):
        for path in SPOOK_ROOT.glob(pattern):
            parts = path.relative_to(SPOOK_ROOT).with_suffix("").parts
            if parts[-1] == "__init__":
                parts = parts[:-1]

            module = importlib.import_module(
                ".".join(("custom_components.spook", *parts))
            )
            found |= {
                entity_class
                for _, entity_class in inspect.getmembers(module, inspect.isclass)
                if entity_class.__module__ == module.__name__
                and issubclass(entity_class, Entity)
            }
    return found


def _without_the_hook(entity_class: type[Entity]) -> set[str]:
    """Return what sets something up in this entity, and has no hook for it.

    That can be a class it inherits from, a mixin included, and one from a
    library too: Home Assistant only leaves out its own. The hook counts on that
    class or on one that builds on it, not on a base class under it.
    """
    not_core = [
        part
        for part in entity_class.__mro__
        if not part.__module__.startswith("homeassistant.")
    ]
    hooked = [part for part in not_core if "async_entity_id_changed" in vars(part)]
    return {
        f"{part.__module__}.{part.__name__}"
        for part in not_core
        if any(method in vars(part) for method in ADD_REMOVE_METHODS)
        and not any(issubclass(owner, part) for owner in hooked)
    }


def test_an_entity_that_sets_something_up_handles_a_new_entity_id() -> None:
    """Test each of them has the hook.

    Anything it set up under its own entity ID has to move to the new one there.
    """
    entity_classes = _entity_classes()
    assert entity_classes

    missing = set().union(*map(_without_the_hook, entity_classes))
    assert not missing, f"{sorted(missing)} need an async_entity_id_changed"


def test_the_hook_is_not_a_coroutine() -> None:
    """Test Home Assistant can call it, as it does not await it."""
    coroutines = {
        f"{entity_class.__module__}.{entity_class.__name__}"
        for entity_class in _entity_classes()
        if inspect.iscoroutinefunction(entity_class.async_entity_id_changed)
    }
    assert not coroutines, f"{sorted(coroutines)} have the hook as a coroutine"
