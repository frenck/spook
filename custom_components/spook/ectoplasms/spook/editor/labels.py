"""Home Assistant label assignments for managed editor documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er, label_registry as lr

from ....writing import config_writing
from .documents import document_editor, document_entry

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


async def label_options(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Return labels and the exact assignments the editor must confirm."""
    identity, entry = await document_entry(hass, entity_id)
    choices = {
        label.label_id: {"id": label.label_id, "name": label.name}
        for label in lr.async_get(hass).async_list_labels()
    }
    if not entry.labels <= choices.keys():
        raise config_writing.ConfigConflictError
    return {
        **identity,
        "current": [choices[key] for key in sorted(entry.labels)],
        "labels": [choices[key] for key in sorted(choices)],
    }


def _confirmed(labels: list[dict[str, str]], registry: lr.LabelRegistry) -> set[str]:
    """Reject duplicate IDs and labels that disappeared or changed names."""
    ids = set()
    for label in labels:
        key = label["id"]
        entry = registry.async_get_label(key)
        if key in ids or entry is None or entry.name != label["name"]:
            raise config_writing.ConfigConflictError
        ids.add(key)
    return ids


async def change_labels(
    hass: HomeAssistant, msg: dict[str, Any], check: Callable[[], None]
) -> None:
    """Replace the confirmed label set only while the same document is current."""
    entity_id = msg["entity_id"]
    editor = document_editor(entity_id)
    async with config_writing.mutation_lock(hass, editor.kind):
        identity, entry = await document_entry(hass, entity_id)
        check()
        if any(value != msg[key] for key, value in identity.items()):
            raise config_writing.ConfigConflictError
        registry = lr.async_get(hass)
        if _confirmed(msg["current"], registry) != entry.labels:
            raise config_writing.ConfigConflictError
        selected = _confirmed(msg["labels"], registry)
        if selected != entry.labels:
            er.async_get(hass).async_update_entity(entity_id, labels=selected)
