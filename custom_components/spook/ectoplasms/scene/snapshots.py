"""Spook - Your homie. Snapshots of how things were, to put them back later."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.core import State, callback, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.json import json_bytes
from homeassistant.helpers.storage import Store
from homeassistant.util import slugify
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.json import json_loads_object

from ...const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

ATTR_SNAPSHOT_ID = "snapshot_id"

# A slug, and not an empty one: `cv.slug` lets "" through, and a snapshot
# under no name at all is one nobody can tell apart from a typo.
SNAPSHOT_ID = vol.All(cv.slug, vol.Length(min=1))

STORAGE_KEY = f"{DOMAIN}.scene_snapshots"
STORAGE_VERSION = 1

DATA_SCENE_SNAPSHOTS: HassKey[SceneSnapshots] = HassKey("spook_scene_snapshots")

_COULD_NOT_READ_ANY = (
    "Spook could not read the scene snapshots it stored, and starts without "
    "them; the next snapshot taken writes over them"
)

# The snapshots named when some could not be read back. A damaged file can
# hold any number of them, and a log line that runs for pages helps nobody.
_NAMED_AT_MOST = 10


def as_written_down(state: State) -> State | None:
    """Return a state the way it reads back from disk, or None if it cannot be written.

    Recorded the way it comes back after a restart, so putting it back does
    the same thing before one as after: a color as a list, a time as text.
    An attribute that cannot be written at all would fail the write of every
    snapshot there is, so it is found out here, for that one entity.
    """
    try:
        attributes = json_loads_object(json_bytes(dict(state.attributes)))
    except TypeError:
        return None

    return State(state.entity_id, state.state, attributes)


def _is_snapshot_id(value: object) -> bool:
    """Return whether something is an ID a snapshot could have been taken as."""
    return isinstance(value, str) and bool(value) and slugify(value) == value


def _read_state(entity_id: object, stored: object) -> State | None:
    """Return one recorded entity read back from disk, or None if it makes no sense."""
    if not isinstance(entity_id, str) or not valid_entity_id(entity_id):
        return None

    if not isinstance(stored, Mapping):
        return None

    state = stored.get("state")
    attributes = stored.get("attributes")
    if not isinstance(state, str) or not isinstance(attributes, Mapping):
        return None

    return State(entity_id, state, attributes)


def _read_snapshots(
    stored: Mapping[object, object],
) -> tuple[dict[str, dict[str, State]], list[str]]:
    """Return the snapshots read back from disk, and the ones not read in full.

    What makes no sense goes: an entity alone where the rest of its
    snapshot reads fine, and the snapshot as a whole where it does not.
    """
    snapshots: dict[str, dict[str, State]] = {}
    damaged: list[str] = []
    unnamed = 0

    for snapshot_id, snapshot in stored.items():
        if not _is_snapshot_id(snapshot_id):
            # Could have been anything, so it is counted, never printed.
            unnamed += 1
            continue

        entities = snapshot.get("entities") if isinstance(snapshot, Mapping) else None
        if not isinstance(entities, Mapping):
            damaged.append(snapshot_id)
            continue

        states = {
            entity_id: state
            for entity_id, record in entities.items()
            if (state := _read_state(entity_id, record)) is not None
        }
        if len(states) != len(entities):
            damaged.append(snapshot_id)

        snapshots[snapshot_id] = states

    named = sorted(damaged)[:_NAMED_AT_MOST]
    if not_named := len(damaged) - len(named) + unnamed:
        named.append(f"{not_named} more")

    return snapshots, named


class SceneSnapshots:
    """The snapshots taken with `scene.snapshot`, by their ID.

    Home Assistant's own `scene.create` keeps a snapshot in memory, as a
    scene entity, and a restart takes it away. These are written down, so
    "put the living room back the way it was" still works after an update
    in between.

    Each is kept under its own ID, apart from every scene Home Assistant
    has. Taking one makes no entity, so nothing here can collide with a
    scene from `scenes.yaml` or the editor.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, dict[str, Any]]],
        stored: object,
    ) -> None:
        """Hold what was loaded, less what makes no sense.

        The file can be edited by hand, come back from an old backup, or have
        been written by a version with a bug. Whatever is in it, Spook sets
        up, and says what it had to leave out.
        """
        self._hass = hass
        self._store = store
        self._snapshots: dict[str, dict[str, State]] = {}

        if stored is None:
            return

        if not isinstance(stored, Mapping):
            LOGGER.warning(_COULD_NOT_READ_ANY)
            return

        self._snapshots, damaged = _read_snapshots(stored)
        if damaged:
            LOGGER.warning(
                "Spook could not read back all of the scene snapshots it stored, "
                "and left out what it could not read of %s; take those again "
                "to be sure they put everything back",
                ", ".join(damaged),
            )

    @callback
    def async_get(self, snapshot_id: str) -> list[State] | None:
        """Return what a snapshot recorded, or None when there is no such one."""
        if (snapshot := self._snapshots.get(snapshot_id)) is None:
            return None

        return list(snapshot.values())

    async def async_record(self, snapshot_id: str, states: list[State]) -> None:
        """Keep a snapshot, in place of one taken under the same ID before."""
        self._snapshots[snapshot_id] = {state.entity_id: state for state in states}
        await self._async_save()

    async def async_forget(self, snapshot_id: str) -> bool:
        """Drop a snapshot. Return whether there was one to drop."""
        if self._snapshots.pop(snapshot_id, None) is None:
            return False

        await self._async_save()
        return True

    @callback
    def async_entity_registry_updated(
        self,
        event: Event[er.EventEntityRegistryUpdatedData],
    ) -> None:
        """Follow a renamed entity, and let go of a removed one.

        A snapshot is filed by entity ID, and an entity ID is something
        people change. Followed here, the light that was recorded is the one
        put back, under whatever it is called by then. A removed one has
        nothing left to put back.
        """
        data = event.data
        if data["action"] == "remove":
            changed = self._async_drop(data["entity_id"])
        elif old_entity_id := data.get("old_entity_id"):
            changed = self._async_rename(old_entity_id, data["entity_id"])
        else:
            return

        if changed:
            self._hass.async_create_task(self._async_save())

    @callback
    def _async_drop(self, entity_id: str) -> bool:
        """Drop an entity from every snapshot. Return whether one had it."""
        changed = False
        for snapshot in self._snapshots.values():
            if snapshot.pop(entity_id, None) is not None:
                changed = True

        return changed

    @callback
    def _async_rename(self, old_entity_id: str, new_entity_id: str) -> bool:
        """Move an entity to its new ID in every snapshot. Return whether one had it."""
        changed = False
        for snapshot in self._snapshots.values():
            if (state := snapshot.pop(old_entity_id, None)) is None:
                continue

            snapshot[new_entity_id] = State(
                new_entity_id, state.state, state.attributes
            )
            changed = True

        return changed

    async def _async_save(self) -> None:
        """Write the snapshots down, the way they go on disk."""
        await self._store.async_save(
            {
                snapshot_id: {
                    "entities": {
                        entity_id: {
                            "state": state.state,
                            "attributes": dict(state.attributes),
                        }
                        for entity_id, state in snapshot.items()
                    }
                }
                for snapshot_id, snapshot in self._snapshots.items()
            }
        )


@callback
def async_get_scene_snapshots(hass: HomeAssistant) -> SceneSnapshots:
    """Return the snapshots."""
    return hass.data[DATA_SCENE_SNAPSHOTS]


async def async_setup_scene_snapshots(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Load the snapshots, and follow renames in them from now on.

    Loaded once and then kept, reloads included: a reload that read the
    disk again while a save was still on its way would start from before
    the latest snapshot.
    """
    if (snapshots := hass.data.get(DATA_SCENE_SNAPSHOTS)) is None:
        store: Store[dict[str, dict[str, Any]]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )

        # Home Assistant moves a file that is no JSON at all out of the way by
        # itself. One that is JSON but not the shape a store has, like a
        # version that is no number, raises instead, and Spook still sets up.
        # So does one that says version 0: there is no way to migrate from a
        # version that never was, and Home Assistant says so by raising.
        try:
            stored = await store.async_load()
        except (
            HomeAssistantError,
            KeyError,
            NotImplementedError,
            TypeError,
            ValueError,
        ):
            LOGGER.warning(_COULD_NOT_READ_ANY)
            stored = None

        snapshots = hass.data[DATA_SCENE_SNAPSHOTS] = SceneSnapshots(
            hass, store, stored
        )

    return hass.bus.async_listen(
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        snapshots.async_entity_registry_updated,
    )
