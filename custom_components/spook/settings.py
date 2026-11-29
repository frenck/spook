"""Spook - Your homie. Remembering what somebody set for Spook."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

STORAGE_KEY = f"{DOMAIN}.settings"
STORAGE_VERSION = 1

# Switching off a handful of rules in a row is one write rather than a
# handful, and nothing rides on the file being a few seconds behind.
_SAVE_DELAY = 5

DATA_SETTINGS: HassKey[Settings] = HassKey("spook_settings")

#: Sent after a rule was switched off or on, with the IDs of the rules that
#: changed. Not sent for a change that changed nothing.
SIGNAL_RULES_CHANGED: SignalType[frozenset[str]] = SignalType(f"{DOMAIN}_rules_changed")

#: Sent after Spook remembered another label as its own, with its ID.
SIGNAL_EXCLUSION_LABEL_CHANGED: SignalType[str] = SignalType(
    f"{DOMAIN}_exclusion_label_changed"
)

_ENABLED = "enabled"
_EXCLUSION_LABEL_ID = "exclusion_label_id"


def _read_rules(stored: object) -> dict[str, dict[str, Any]]:
    """Return the settings per rule, read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. Whatever
    is in it, Spook sets up, and a rule it cannot read the setting of is on.

    Rules Spook does not know of are kept. A repair that failed to load this
    run is not known either, and forgetting it was switched off would bring
    it back on with the next Spook that loads it fine.
    """
    rules = stored.get("rules") if isinstance(stored, Mapping) else None
    if not isinstance(rules, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read its settings, starting over")
        return {}

    read: dict[str, dict[str, Any]] = {}
    dropped = 0
    for rule_id, rule in rules.items():
        if not isinstance(rule_id, str) or not isinstance(rule, Mapping):
            dropped += 1
            continue

        # On is what a rule is without a word about it, so only off is kept,
        # and anything that is not a plain yes or no is no word at all.
        setting = dict(rule)
        enabled = setting.pop(_ENABLED, True)
        if enabled is False:
            setting[_ENABLED] = False
        elif enabled is not True:
            dropped += 1

        if setting:
            read[rule_id] = setting

    if dropped:
        LOGGER.debug("Spook dropped %s settings it could not read", dropped)

    return read


def _read_exclusion_label_id(stored: object) -> str | None:
    """Return the ID of Spook's label, read back from disk, if it makes sense.

    A file from before Spook had a label has none, and neither has one that
    holds anything but a plain string there. Spook then looks for its label
    again, and finds it by its name if it is still there.
    """
    label_id = stored.get(_EXCLUSION_LABEL_ID) if isinstance(stored, Mapping) else None
    if label_id is not None and not isinstance(label_id, str):
        LOGGER.debug("Spook could not read the ID of its label, looking again")
        return None

    return label_id or None


class Settings:
    """What somebody set for Spook: which of its rules are on, and its label.

    A rule is one repair, named the way the repair names itself. Every rule
    is on unless somebody switched it off, so only those are written down.

    The label is the one that keeps things out of Spook's sight, remembered
    by its ID. Somebody can rename it, and Spook still knows it.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, Any]] | None = None,
        stored: dict[str, Any] | None = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self._rules = _read_rules(stored)
        self._exclusion_label_id = _read_exclusion_label_id(stored)

    @property
    def is_written_down(self) -> bool:
        """Return whether this is the copy that goes to disk."""
        return self._store is not None

    @property
    def exclusion_label_id(self) -> str | None:
        """Return the ID of Spook's label, or `None` before it made one.

        The ID stays when somebody removes the label. Spook made it once,
        and making it again would undo what they did.
        """
        return self._exclusion_label_id

    @callback
    def async_set_exclusion_label_id(self, label_id: str) -> None:
        """Remember the ID of Spook's label, and tell who follows it.

        Told, because nothing else says so. Home Assistant announced the
        label when it was made, before Spook knew its ID to remember, and a
        label that was already there is not announced at all.
        """
        if label_id == self._exclusion_label_id:
            return

        self._exclusion_label_id = label_id
        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_EXCLUSION_LABEL_CHANGED, label_id)

    @callback
    def is_enabled(self, rule_id: str) -> bool:
        """Return whether this rule is on."""
        return self._rules.get(rule_id, {}).get(_ENABLED, True) is not False

    @callback
    def async_set_rules_enabled(self, enabled: Mapping[str, bool]) -> None:
        """Switch these rules on or off, and tell who follows them.

        Several at once are one write and one signal. A rule that already is
        what it is asked to be is no change, and nobody is told about it.
        """
        changed: set[str] = set()
        for rule_id, enable in enabled.items():
            if self.is_enabled(rule_id) == enable:
                continue

            changed.add(rule_id)
            if not enable:
                self._rules.setdefault(rule_id, {})[_ENABLED] = False
                continue

            # The rule keeps any other setting it has, if it has any left.
            setting = self._rules[rule_id]
            del setting[_ENABLED]
            if not setting:
                del self._rules[rule_id]

        if not changed:
            return

        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_RULES_CHANGED, frozenset(changed))

    async def async_remove(self) -> None:
        """Remove what is on disk, and never write it again.

        A save still waiting would put the file back, a few seconds later or
        on the way down. Removing through the same store calls that off.
        """
        store, self._store = self._store, None
        if store is None:
            return

        # Saving waits for a write that is under way, and leaves none behind.
        # Not every Home Assistant that Spook runs on waits for one before it
        # removes the file, and a write landing after would put the file back.
        await store.async_save(self._data_to_save())
        await store.async_remove()

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        data: dict[str, Any] = {
            "rules": {rule_id: dict(rule) for rule_id, rule in self._rules.items()}
        }
        if self._exclusion_label_id is not None:
            data[_EXCLUSION_LABEL_ID] = self._exclusion_label_id

        return data


@callback
def async_get_settings(hass: HomeAssistant) -> Settings:
    """Return the settings, or the defaults that are never written down.

    The defaults are for a repair manager working without Spook having been
    set up around it, which is a test and not a house.
    """
    if (settings := hass.data.get(DATA_SETTINGS)) is None:
        settings = hass.data[DATA_SETTINGS] = Settings(hass)

    return settings


async def async_setup_settings(hass: HomeAssistant) -> None:
    """Load what was set before, before any repair is set up.

    A rule that is off is never set up at all, so the repair manager has to
    know which ones are before it starts.

    Loaded once and then kept, reloads included. Writing is put off for a few
    seconds, and a reload inside that window that read the disk again would
    start from before the latest change. Worse, the old and the new copy
    would each write their own idea of it later, and whichever went last
    would quietly throw away the other's.
    """
    settings = hass.data.get(DATA_SETTINGS)
    if settings is not None and settings.is_written_down:
        return

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    hass.data[DATA_SETTINGS] = Settings(hass, store, await store.async_load())


async def async_remove_settings(hass: HomeAssistant) -> None:
    """Remove what was set, on disk too, for Spook being removed.

    Out of `hass.data` as well, so Spook added again in the same run starts
    from nothing rather than from what was kept across reloads.
    """
    settings = hass.data.pop(DATA_SETTINGS, None)
    if settings is not None and settings.is_written_down:
        await settings.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart. The
    # file is still there.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
