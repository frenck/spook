"""Spook - Your homie. How long each finding has been there, over restarts."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Final

from homeassistant.core import callback
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from collections.abc import Collection
    from datetime import datetime, timedelta

    from homeassistant.core import HomeAssistant

STORAGE_KEY: Final = f"{DOMAIN}.happiness_lasts"
STORAGE_VERSION: Final = 1

# A first sighting is a matter of minutes or hours. A few seconds late on
# disk changes nothing, and a home where many entries change at once is one
# write.
_SAVE_DELAY: Final = 10

DATA_HAPPINESS_LASTS: HassKey[Lasts] = HassKey(f"{DOMAIN}_happiness_lasts")


def _read_first_seen(stored: object) -> dict[str, dict[str, datetime]]:
    """Return the first sightings read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. Whatever
    is in it, Spook sets up. A sighting dropped here starts over, which only
    ever counts a finding later, never sooner.
    """
    if not isinstance(stored, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read how long findings lasted")
        return {}

    first_seen: dict[str, dict[str, datetime]] = {}
    for check, findings in stored.items():
        if not isinstance(check, str) or not isinstance(findings, Mapping):
            continue

        for finding, seen in findings.items():
            if not isinstance(finding, str) or not isinstance(seen, str):
                continue

            # Without a zone it is no moment at all. One that looks like a
            # date but is none, like the 30th of February, raises.
            try:
                parsed = dt_util.parse_datetime(seen)
            except ValueError:
                continue
            if parsed is None or parsed.tzinfo is None:
                continue

            first_seen.setdefault(check, {})[finding] = parsed

    return first_seen


class Lasts:
    """When each finding was first seen, per check, kept over a restart.

    Every check has a lasts: a finding counts once it has been there that
    long, and stops counting at once. A timer that started over at every
    restart would never come due in a home that restarts weekly.

    A finding is anything with an ID of its own, like a config entry. A check
    whose findings count at once has no lasts, and never comes in here.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, dict[str, str]]] | None = None,
        stored: dict[str, dict[str, str]] | None = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self._first_seen = _read_first_seen(stored)

    @callback
    def async_has_lasted(self, check: str, finding: str, lasts: timedelta) -> bool:
        """Return whether a finding has been there at least this long.

        The first time it is asked about counts as its first sighting.
        """
        now = dt_util.utcnow()
        findings = self._first_seen.setdefault(check, {})
        if (first_seen := findings.get(finding)) is None:
            first_seen = findings[finding] = now
            self._async_schedule_save()

        return now - first_seen >= lasts

    @callback
    def async_first_seen(self, check: str, finding: str) -> datetime | None:
        """Return when a finding was first seen, or None if it was not.

        Only reads: asking this is no sighting.
        """
        return self._first_seen.get(check, {}).get(finding)

    @callback
    def async_counts_at(
        self, check: str, finding: str, lasts: timedelta
    ) -> datetime | None:
        """Return when a finding starts to count, or None if it was not seen.

        Only reads, like `async_first_seen`.
        """
        if (first_seen := self.async_first_seen(check, finding)) is None:
            return None

        return first_seen + lasts

    @callback
    def async_findings(self, check: str) -> tuple[str, ...]:
        """Return every finding of a check that has a first sighting."""
        return tuple(self._first_seen.get(check, {}))

    @callback
    def async_forget(self, check: str, finding: str) -> None:
        """Forget a finding that is gone, so it starts over when it is back."""
        findings = self._first_seen.get(check, {})
        if findings.pop(finding, None) is None:
            return

        if not findings:
            del self._first_seen[check]
        self._async_schedule_save()

    @callback
    def async_forget_all_but(self, check: str, keep: Collection[str]) -> None:
        """Forget every finding of a check, except these."""
        gone = [
            finding
            for finding in self._first_seen.get(check, {})
            if finding not in keep
        ]
        for finding in gone:
            self.async_forget(check, finding)

    async def async_remove(self) -> None:
        """Remove what is on disk, for Spook being removed."""
        self._first_seen = {}
        if self._store is None:
            return

        # Not every Home Assistant that Spook runs on waits for one before it
        # removes the file, and a write landing after would put the file back.
        await self._store.async_save(self._data_to_save())
        await self._store.async_remove()

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, dict[str, str]]:
        """Return what goes on disk."""
        return {
            check: {finding: seen.isoformat() for finding, seen in findings.items()}
            for check, findings in self._first_seen.items()
        }


async def async_load_lasts(hass: HomeAssistant) -> Lasts:
    """Return how long each finding has been there, loaded from disk once.

    Kept over a reload of Spook, for the same reason as the dismissals: a
    reload inside the save delay that read the disk again would start from
    before the latest sighting, and two copies writing their own idea of it
    would lose one.
    """
    if (lasts := hass.data.get(DATA_HAPPINESS_LASTS)) is not None:
        return lasts

    store: Store[dict[str, dict[str, str]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    lasts = hass.data[DATA_HAPPINESS_LASTS] = Lasts(
        hass, store, await store.async_load()
    )
    return lasts


async def async_remove_lasts(hass: HomeAssistant) -> None:
    """Remove how long findings lasted, on disk too, for Spook being removed.

    Out of `hass.data` as well, so Spook added again in the same run starts
    from nothing.
    """
    if (lasts := hass.data.pop(DATA_HAPPINESS_LASTS, None)) is not None:
        await lasts.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart. The
    # file is still there.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
