"""Named dry run inputs, scoped to the stored automation or script key."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final
from uuid import uuid4

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey

from .config_writing import ConfigConflictError, ConfigStorageError

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

_LOCK: HassKey[asyncio.Lock] = HassKey("spook_scenarios_lock")
_KEY: Final = "spook.scenarios"

type Scenario = dict[str, Any]
type Collection = dict[str, list[Scenario]]


def _store(hass: HomeAssistant) -> Store[Collection]:
    return Store(hass, 1, _KEY, private=True, atomic_writes=True)


async def async_remove_scenarios(hass: HomeAssistant) -> None:
    """Forget saved checks when the integration is removed."""
    async with hass.data.setdefault(_LOCK, asyncio.Lock()):
        await _store(hass).async_remove()


def _change(items: list[Scenario], request: dict[str, Any]) -> list[Scenario]:
    """Build the replacement collection without mutating the stored one."""
    if request["operation"] == "create":
        return [
            *items,
            {**request["scenario"], "id": uuid4().hex, "revision": uuid4().hex},
        ]
    for index, item in enumerate(items):
        if item["id"] != request["scenario_id"]:
            continue
        if item["revision"] != request["revision"]:
            raise ConfigConflictError
        updated = items.copy()
        if request["operation"] == "delete":
            del updated[index]
        else:
            updated[index] = {
                **request["scenario"],
                "id": item["id"],
                "revision": uuid4().hex,
            }
        return updated
    raise ConfigConflictError


async def async_scenarios(
    hass: HomeAssistant, request: dict[str, Any], check: Callable[[], None]
) -> list[Scenario]:
    """Serialize read-modify-write across all documents in this home."""
    key = f"{request['domain']}.{request['item_id']}"
    store = _store(hass)
    async with hass.data.setdefault(_LOCK, asyncio.Lock()):
        check()
        try:
            stored = await store.async_load() or {}
        except (HomeAssistantError, OSError) as err:
            message = "Could not read saved scenarios."
            raise ConfigStorageError(message) from err
        check()
        items = stored.get(key, [])
        if request["operation"] == "list":
            return items

        updated = _change(items, request)
        data = stored.copy()
        if updated:
            data[key] = updated
        else:
            del data[key]
        try:
            await store.async_save(data)
            # Store logs some write failures without raising. Only acknowledge
            # the new revision once it can be read back.
            if await store.async_load() != data:
                message = "Could not save the scenario."
                raise ConfigStorageError(message)
        except (HomeAssistantError, OSError) as err:
            message = "Could not access saved scenarios."
            raise ConfigStorageError(message) from err
        return updated
