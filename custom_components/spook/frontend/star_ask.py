"""Spook - Your homie. Asking once for a star, and remembering the answer.

The panel's Overview asks for a star on GitHub, once, per user. What Spook
keeps for it, by user ID: when that user first opened the panel, and
whether they answered. Starring and saying no thanks are the same answer:
the ask never comes back.

Nothing in here says whether anybody starred. Spook does not know, and does
not ask GitHub.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant

STORAGE_KEY = f"{DOMAIN}.star_ask"
STORAGE_VERSION = 1

# Nothing rides on this being on disk the instant it changes.
_SAVE_DELAY = 5

DATA_STAR_ASK: HassKey[StarAsk] = HassKey("spook_star_ask")

_FIRST_SEEN = "first_seen"
_ANSWERED = "answered"


def _read_users(stored: object) -> dict[str, dict[str, Any]]:
    """Return what is kept per user, read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. A user
    Spook cannot read is one it has not met yet: at worst, the ask waits a
    few more days.
    """
    users = stored.get("users") if isinstance(stored, Mapping) else None
    if not isinstance(users, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read who it asked for a star")
        return {}

    read: dict[str, dict[str, Any]] = {}
    for user_id, user in users.items():
        if not isinstance(user_id, str) or not isinstance(user, Mapping):
            continue

        first_seen = user.get(_FIRST_SEEN)
        parsed = (
            dt_util.parse_datetime(first_seen) if isinstance(first_seen, str) else None
        )
        if parsed is None:
            continue

        read[user_id] = {
            _FIRST_SEEN: parsed,
            _ANSWERED: user.get(_ANSWERED) is True,
        }

    return read


class StarAsk:
    """Who Spook asked for a star, and since when it knows them."""

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, Any]],
        stored: dict[str, Any] | None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self._users = _read_users(stored)

    @callback
    def async_meet(self, user_id: str) -> tuple[datetime, bool]:
        """Return when this user first opened the panel, and whether they answered.

        The first time is now, for a user Spook has not met before.
        """
        if (user := self._users.get(user_id)) is None:
            user = self._users[user_id] = {
                _FIRST_SEEN: dt_util.utcnow(),
                _ANSWERED: False,
            }
            self._async_schedule_save()

        return user[_FIRST_SEEN], user[_ANSWERED]

    @callback
    def async_answer(self, user_id: str) -> None:
        """Remember this user answered, for good."""
        first_seen, answered = self.async_meet(user_id)
        if answered:
            return

        self._users[user_id] = {_FIRST_SEEN: first_seen, _ANSWERED: True}
        self._async_schedule_save()

    async def async_remove(self) -> None:
        """Remove what is on disk, the same way the settings do it."""
        await self._store.async_save(self._data_to_save())
        await self._store.async_remove()

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        return {
            "users": {
                user_id: {
                    _FIRST_SEEN: user[_FIRST_SEEN].isoformat(),
                    _ANSWERED: user[_ANSWERED],
                }
                for user_id, user in self._users.items()
            }
        }


async def async_setup_star_ask(hass: HomeAssistant) -> None:
    """Load who was asked, once, and keep it across reloads.

    Kept for the same reason as the settings: a reload inside the few seconds
    before a write would read the disk from before the latest answer.
    """
    if DATA_STAR_ASK in hass.data:
        return

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)

    # Asking for a star is the least of what Spook does. A file it cannot
    # load, like one edited into a version that never existed, costs at most
    # an ask that comes again: never Spook setting up.
    try:
        stored = await store.async_load()
    except (HomeAssistantError, NotImplementedError) as err:
        LOGGER.warning("Spook could not read who it asked for a star: %s", err)
        stored = None

    hass.data[DATA_STAR_ASK] = StarAsk(hass, store, stored)


@callback
def async_get_star_ask(hass: HomeAssistant) -> StarAsk:
    """Return who was asked. Only after `async_setup_star_ask`."""
    return hass.data[DATA_STAR_ASK]


async def async_remove_star_ask(hass: HomeAssistant) -> None:
    """Forget who was asked, on disk too, for Spook being removed."""
    star_ask = hass.data.pop(DATA_STAR_ASK, None)
    if star_ask is not None:
        await star_ask.async_remove()
        return

    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
