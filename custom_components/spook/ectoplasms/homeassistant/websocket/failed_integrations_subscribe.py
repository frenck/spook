"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.components import websocket_api
from homeassistant.components.homeassistant import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    SOURCE_IGNORE,
    ConfigEntryState,
)
from homeassistant.core import callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ....base.settings import SIGNAL_SETTINGS_CHANGED, async_get_settings
from ....base.websocket import ERR_NOT_LOADED, AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....happiness.lasts import DATA_HAPPINESS_LASTS
from ....happiness.sources.config_entries import ENTRY_CHECKS, async_trouble_state

if TYPE_CHECKING:
    from collections.abc import Collection
    from datetime import datetime

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....happiness.lasts import Lasts

# A dashboard says so after a quarter of an hour, or the minutes set on the
# Settings page, where Spook's happiness waits a day before an entry that
# keeps retrying costs it points. A device that is slow to answer after a
# start loads well inside it. And somebody wondering why a lamp does not
# answer wants to know today, not tomorrow. Never later than the happiness
# counts it.

# The states that are trouble, with the check of Spook's happiness that
# judges them. Its timers are the ones that say since when, kept over a
# restart. Not loaded, setting up and unloading are none of them: every
# entry passes through those (see `_PASSING_THROUGH` of the happiness).
_CHECK_OF_STATE: Final = {
    state: check for check in ENTRY_CHECKS for state in check.failing
}

# What an entry that is in trouble goes through when Home Assistant tries
# again on its own, or somebody reloads it. A row that is shown stays, as
# trying again, instead of going and coming back with every attempt.
_TRYING_AGAIN: Final = frozenset(
    {
        ConfigEntryState.NOT_LOADED,
        ConfigEntryState.SETUP_IN_PROGRESS,
        ConfigEntryState.UNLOAD_IN_PROGRESS,
    }
)

# What ends every subscription of a loaded Spook, by its config entry, the
# same way the rules subscription does it.
DATA_FAILED_INTEGRATIONS_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = (
    HassKey("spook_failed_integrations_subscriptions")
)


@callback
def _async_end_with_spook(
    hass: HomeAssistant, entry: ConfigEntry, end: CALLBACK_TYPE
) -> CALLBACK_TYPE:
    """Call `end` once Spook unloads. Returns what calls that off."""
    subscriptions = hass.data.setdefault(DATA_FAILED_INTEGRATIONS_SUBSCRIPTIONS, {})

    if entry.entry_id not in subscriptions:
        subscriptions[entry.entry_id] = set()

        @callback
        def _async_spook_went() -> None:
            """End every subscription of the Spook that went."""
            for end_one in list(subscriptions.pop(entry.entry_id, ())):
                end_one()

        entry.async_on_unload(_async_spook_went)

    ending = subscriptions[entry.entry_id]
    ending.add(end)
    return lambda: ending.discard(end)


@callback
def _is_judged(entry: ConfigEntry) -> bool:
    """Return whether an entry can be in trouble at all.

    The same entries Spook's happiness judges: Home Assistant never sets up
    a disabled or ignored one (`config_entries.py:752-753`).
    """
    return entry.disabled_by is None and entry.source != SOURCE_IGNORE


@callback
def _needs_login(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Return whether Home Assistant asks to log in again for this entry.

    An entry that raised it is in setup error, and Home Assistant raised its
    repair issue for it (`config_entries.py:1495-1507`). That is where it is
    fixed, on the repairs card too: not shown twice.
    """
    issue = ir.async_get(hass).async_get_issue(
        HOMEASSISTANT_DOMAIN, f"config_entry_reauth_{entry.domain}_{entry.entry_id}"
    )
    return issue is not None and issue.active


@callback
def _is_reauth_issue(event_data: ir.EventIssueRegistryUpdatedData) -> bool:
    """Return whether the issue is Home Assistant's ask to log in again."""
    return event_data["domain"] == HOMEASSISTANT_DOMAIN and event_data[
        "issue_id"
    ].startswith("config_entry_reauth_")


class _FailedIntegrationsSubscription:  # pylint: disable=too-many-instance-attributes
    """One dashboard following the integrations in trouble, over one connection."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
        lasts: Lasts,
    ) -> None:
        """Follow nothing yet."""
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._lasts = lasts
        self._started = False
        self._last_sent: list[dict[str, Any]] | None = None

        # The rows sent last, by entry ID, as they were when the entry was
        # last in trouble.
        self._shown: dict[str, dict[str, Any]] = {}

        self._stop_due: CALLBACK_TYPE | None = None
        self._stops: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self, entry: ConfigEntry) -> None:
        """Follow the config entries, until the dashboard or Spook stops it."""
        self._stops = [
            # Home Assistant sends it for every state an entry goes through
            # (`config_entries.py:1251-1281`), and for one added or removed.
            async_dispatcher_connect(
                self._hass, SIGNAL_CONFIG_ENTRY_CHANGED, self._async_send
            ),
            self._hass.bus.async_listen(
                ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED,
                self._async_send,
                event_filter=_is_reauth_issue,
            ),
            async_dispatcher_connect(
                self._hass, SIGNAL_SETTINGS_CHANGED, self._async_settings_changed
            ),
            self._async_stop_due,
            _async_end_with_spook(self._hass, entry, self._async_spook_went),
        ]
        self._connection.subscriptions[self._msg_id] = self.async_stop
        self._connection.send_result(self._msg_id)

        # Nothing while Home Assistant starts: every entry is on its way
        # then. Called right away when it is already running.
        self._stops.append(async_at_started(self._hass, self._async_started))

    @callback
    def async_stop(self) -> None:
        """Stop following, for the dashboard that asked, or for Spook going."""
        while self._stops:
            self._stops.pop()()

    @callback
    def _async_spook_went(self) -> None:
        """Tell the dashboard Spook went, so it waits for it, and stop."""
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"not_loaded": True})
        )
        self._connection.subscriptions.pop(self._msg_id, None)
        self.async_stop()

    @callback
    def _async_started(self, _: HomeAssistant) -> None:
        """Send the first list, now that Home Assistant has started."""
        self._started = True
        self._async_send()

    @callback
    def _async_settings_changed(self) -> None:
        """Judge every row again by the wait that is set now.

        A row that is shown stays while its entry is in trouble, but not past
        a longer wait: the card shows what a dashboard opened now would.
        """
        self._shown = {}
        self._async_send()

    @callback
    def _async_stop_due(self) -> None:
        """Call off the timer of the next row that comes due."""
        if self._stop_due is not None:
            self._stop_due()
            self._stop_due = None

    @callback
    def _async_send(self, *_: Any) -> None:
        """Send every integration in trouble, if that changed since last time.

        The whole list every time: it is a handful at most, and a dashboard
        that reads one event on its own can never fall out of step.
        """
        if not self._started:
            return

        self._async_stop_due()
        now = dt_util.utcnow()
        entries = self._hass.config_entries.async_entries()

        # An integration with more than one entry, like two bridges, needs
        # the entry's title to tell which one. A disabled one counts.
        per_domain: dict[str, int] = {}
        for entry in entries:
            if entry.source != SOURCE_IGNORE:
                per_domain[entry.domain] = per_domain.get(entry.domain, 0) + 1

        rows: list[dict[str, Any]] = []
        due: list[datetime] = []
        for entry in entries:
            row, comes_due = self._async_read(
                entry, only_entry=per_domain.get(entry.domain) == 1
            )
            if row is not None:
                rows.append(row)
            if comes_due is not None:
                due.append(comes_due)

        self._shown = {row["entry_id"]: {**row, "trying": False} for row in rows}

        if due:
            self._stop_due = async_call_later(
                self._hass, max(0, (min(due) - now).total_seconds()), self._async_send
            )

        if rows == self._last_sent:
            return

        self._last_sent = rows
        self._connection.send_message(
            websocket_api.event_message(self._msg_id, {"entries": rows})
        )

    @callback
    def _async_read(
        self, entry: ConfigEntry, *, only_entry: bool
    ) -> tuple[dict[str, Any] | None, datetime | None]:
        """Return the row of an entry, or when it comes due if it has not yet."""
        if not _is_judged(entry) or _needs_login(self._hass, entry):
            return None, None

        shown = self._shown.get(entry.entry_id)
        state = async_trouble_state(self._hass, entry)
        if (check := _CHECK_OF_STATE.get(state)) is None:
            if entry.state in _TRYING_AGAIN and shown is not None:
                return {**shown, "trying": True}, None
            return None, None

        if check.lasts is None:
            return _row(entry, None, only_entry=only_entry), None

        settings = async_get_settings(self._hass)
        wait = min(check.lasts(settings), settings.failed_integrations_after)

        # Asked the way the happiness asks, so the first sighting is noted
        # here when it has not been yet: the same timer.
        lasted = self._lasts.async_has_lasted(check.key, entry.entry_id, wait)
        since = self._lasts.async_first_seen(check.key, entry.entry_id)

        # A row that is shown stays while the entry is in trouble in another
        # way, like a setup error that retries after a reload. The happiness
        # starts that over as a finding of its own, and the row would go for
        # a quarter of an hour, right after somebody pressed reload.
        if not lasted and shown is None:
            return None, (since + wait if since is not None else None)

        return _row(entry, since, only_entry=only_entry), None


@callback
def _row(
    entry: ConfigEntry, since: datetime | None, *, only_entry: bool
) -> dict[str, Any]:
    """Return one entry in trouble, the way the dashboard reads it.

    The reason as Home Assistant hands it to its own integrations page, for
    the dashboard to put in words the same way.
    """
    return {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "only_entry": only_entry,
        "state": entry.state.value,
        "reason": entry.reason,
        "error_reason_translation_domain": entry.error_reason_translation_domain,
        "error_reason_translation_key": entry.error_reason_translation_key,
        "error_reason_translation_placeholders": (
            entry.error_reason_translation_placeholders
        ),
        "since": since.isoformat() if since is not None else None,
        "trying": False,
    }


@callback
def _spook_and_lasts(
    hass: HomeAssistant,
) -> tuple[ConfigEntry, Lasts] | None:
    """Return the loaded Spook and its happiness timers, if Spook is loaded."""
    entries: Collection[ConfigEntry] = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries or (lasts := hass.data.get(DATA_HAPPINESS_LASTS)) is None:
        return None

    return next(iter(entries)), lasts


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Follow the integrations that failed to set up, or keep retrying.

    Not for administrators only. A dashboard is for everybody in the house,
    and Home Assistant hands every user the config entries already, with
    their state and reason (`config_entries/get` and `config_entries/
    subscribe` carry no admin check). What this adds is since when, and
    leaving out what only flickers.
    """

    command = "spook/failed_integrations/subscribe"
    admin_only = False

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Send every integration in trouble, and again whenever that changes.

        Nothing until Home Assistant has started. An event holds `entries`:
        one per config entry in trouble, with `since` when that can be told,
        and `trying` while Home Assistant tries it again. When Spook unloads,
        a last event holds `not_loaded` and the subscription ends: subscribe
        again once it is back.
        """
        if (found := _spook_and_lasts(hass)) is None:
            # Called in the moment Spook sets up or goes.
            connection.send_error(
                msg["id"], ERR_NOT_LOADED, "Spook is not loaded right now."
            )
            return

        entry, lasts = found
        _FailedIntegrationsSubscription(hass, connection, msg["id"], lasts).async_start(
            entry
        )
