"""Watch whether Home Assistant reads an editor file itself."""

from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

if TYPE_CHECKING:
    from unittest.mock import _patch

# Home Assistant 2027.1 moved it out of the view, into an editor of its own.
_READERS = (
    "homeassistant.helpers.config_editor",
    "homeassistant.components.config.view",
)


def patch_core_reader() -> _patch[Any]:
    """Patch the YAML loader Home Assistant's own editors read a file with."""
    for name in _READERS:
        try:
            module = import_module(name)
        except ModuleNotFoundError:
            continue
        if hasattr(module, "load_yaml"):
            return patch.object(module, "load_yaml")
    message = "Home Assistant reads its editor files somewhere else now"
    raise AssertionError(message)
