"""Catch a repair reading an entity registry field it does not declare.

A repair listening to the entity registry only looks again when an update
changes a field in its `inspect_entity_registry_fields`. One that starts to
read another field and does not say so gets no look when that field changes,
and shows a stale finding until its daily look. Nothing else fails.

So every test is a check of that. While a repair looks, every field of an
entity registry entry read on its behalf is written down, and a test whose
repair read a field it does not declare fails at the end. The entries are
Home Assistant's own, with each field swapped for one that notes the read.
The lookups by area, device, label and config entry go through indexes that
never touch a field, so those note the field they stand for.

What it cannot see: a path no test takes, a read in another thread, and a
read of something a cache kept from before the look.
"""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
import functools
import importlib
from pathlib import Path
import sys
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er

from custom_components.spook import repairs

if TYPE_CHECKING:
    from collections.abc import Iterator

# Always worth a look, or never written: what an entry is known by.
_ALWAYS_LOOKED_AT = frozenset({"domain", "entity_id", "id"})

# Home Assistant's own code, reading on behalf of whoever called it.
_ON_BEHALF_OF = (
    "/attr/",
    "/homeassistant/helpers/entity_registry.py",
    "/homeassistant/helpers/target.py",
)

_SPOOK = f"{Path(repairs.__file__).parent}/"

# The index lookups, and the fields they read without touching them.
_INDEXES = {
    "get_entries_for_area_id": ("area_id",),
    "get_entries_for_config_entry_id": ("config_entry_id",),
    "get_entries_for_device_id": ("device_id", "disabled_by"),
    "get_entries_for_label": ("labels",),
    "get_entity_id": ("platform", "unique_id"),
}

_looking: ContextVar[repairs.AbstractSpookRepair | None] = ContextVar(
    "spook_repair_looking", default=None
)

# What a look read that its repair does not declare: (repair, field, where).
undeclared: list[tuple[str, str, str]] = []


def _where_read() -> str | None:
    """Return the line of Spook that read, or nothing when Spook did not.

    Home Assistant writing a state or an entry reads every field, and does
    that inside a look as well when something the look does calls into it.
    That is not the look reading them.
    """
    frame = sys._getframe(3)  # noqa: SLF001 # pylint: disable=protected-access
    while frame is not None and any(
        part in frame.f_code.co_filename for part in _ON_BEHALF_OF
    ):
        frame = frame.f_back

    if frame is None or not frame.f_code.co_filename.startswith(_SPOOK):
        return None

    return f"{frame.f_code.co_filename.removeprefix(_SPOOK)}:{frame.f_lineno}"


def _note(field: str) -> None:
    """Note a field read during a look, if its repair does not declare it."""
    repair = _looking.get()
    if (
        repair is None
        or field in _ALWAYS_LOOKED_AT
        or field in repair.inspect_entity_registry_fields
    ):
        return

    if (where := _where_read()) is not None:
        undeclared.append((repair.repair, field, where))


class _NotedField:
    """A field of an entry that notes being read."""

    def __init__(self, name: str, field: Any) -> None:
        """Wrap the field Home Assistant has."""
        self._name = name
        self._field = field

    def __get__(self, entry: Any, owner: type | None = None) -> Any:
        """Note the read, and read."""
        if entry is None:
            return self._field
        _note(self._name)
        return self._field.__get__(entry, owner)

    def __set__(self, entry: Any, value: Any) -> None:
        """Write, as Home Assistant does while making the entry."""
        self._field.__set__(entry, value)


def _note_index(method: Any, fields: tuple[str, ...]) -> Any:
    """Return an index lookup that notes the fields it reads."""

    @functools.wraps(method)
    def _looked_up(*args: Any, **kwargs: Any) -> Any:
        for field in fields:
            _note(field)
        return method(*args, **kwargs)

    return _looked_up


def _note_looks(inspect: Any) -> Any:
    """Return a look that says whose look it is."""

    @functools.wraps(inspect)
    async def _looked(repair: repairs.AbstractSpookRepair) -> None:
        if _looking.get() is not None or (
            er.EVENT_ENTITY_REGISTRY_UPDATED not in (repair.inspect_events or ())
        ):
            await inspect(repair)
            return

        token = _looking.set(repair)
        try:
            await inspect(repair)
        finally:
            _looking.reset(token)

    return _looked


@dataclass(frozen=True)
class _Reading:
    """Stands in for a repair, for a reader asked on its own."""

    repair: str = "reading"
    inspect_entity_registry_fields: frozenset[str] = frozenset()


@contextmanager
def reading() -> Iterator[set[str]]:
    """Note every field Spook reads in here, as if a repair looked.

    For a reader that is shared, to pin what it reads to what the repairs
    that call it declare.
    """
    fields: set[str] = set()
    before = len(undeclared)
    token = _looking.set(_Reading())
    try:
        yield fields
    finally:
        _looking.reset(token)
        fields.update(field for _repair, field, _where in undeclared[before:])
        del undeclared[before:]


def install() -> None:
    """Note what every look of a repair reads, from now on."""
    for attribute in er.RegistryEntry.__attrs_attrs__:
        if attribute.name.startswith("_"):
            continue
        field = er.RegistryEntry.__dict__[attribute.name]
        setattr(er.RegistryEntry, attribute.name, _NotedField(attribute.name, field))

    for name, fields in _INDEXES.items():
        method = getattr(er.EntityRegistryItems, name)
        setattr(er.EntityRegistryItems, name, _note_index(method, fields))

    # Every repair Spook has, loaded the way the repair manager does.
    for module_file in sorted(Path(_SPOOK).glob("ectoplasms/*/repairs/*.py")):
        if module_file.name == "__init__.py":
            continue
        parts = module_file.relative_to(_SPOOK).with_suffix("").parts
        importlib.import_module(f"custom_components.spook.{'.'.join(parts)}")

    classes = [repairs.AbstractSpookRepair]
    while classes:
        repair_class = classes.pop()
        classes.extend(repair_class.__subclasses__())
        if "async_inspect" in vars(repair_class):
            repair_class.async_inspect = _note_looks(
                vars(repair_class)["async_inspect"]
            )
