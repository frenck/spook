"""Spook - Your homie. Keeping Spook's happiness up to date with the home."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.config_entries import SIGNAL_CONFIG_ENTRY_CHANGED
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import callback
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.issue_registry import EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from ..base.settings import (
    SIGNAL_HAPPINESS_CHECKS_CHANGED,
    SIGNAL_RULES_CHANGED,
    SIGNAL_SETTINGS_CHANGED,
    async_get_settings,
)
from ..const import DOMAIN, LOGGER
from ..issues.exclusions import SIGNAL_EXCLUDED_CHANGED
from ..repairs import RepairSetupState
from .catalogue import CHECKS_BY_KEY
from .lasts import async_load_lasts
from .model import measure_happiness
from .readings import CheckState, Reading
from .sources.backups import async_read_backups
from .sources.batteries import async_read_batteries
from .sources.config_entries import (
    async_config_entry_changed,
    async_read_config_entries,
)
from .sources.integration_issues import async_read_integration_issues
from .sources.issues import async_read_issues
from .sources.mesh import async_read_mesh_devices
from .sources.not_loading import async_read_not_loading
from .sources.security import async_read_security
from .sources.spook_rules import async_read_spook_rules, async_rules_still_to_look
from .sources.system import async_read_system
from .sources.versions import async_read_versions
from .sources.waiting import async_read_waiting
from .timeline import async_load_timeline

if TYPE_CHECKING:
    from collections.abc import Mapping
    from datetime import datetime

    from homeassistant.config_entries import ConfigEntry, ConfigEntryChange
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

    from ..repairs import SpookRepairManager
    from .lasts import Lasts
    from .model import Happiness
    from .timeline import Timeline

DATA_HAPPINESS: HassKey[HappinessGathering] = HassKey(f"{DOMAIN}_happiness")

#: Sent with the new happiness, every time it is worked out to something
#: else than it was. Not sent for a working out that changed nothing.
SIGNAL_HAPPINESS_CHANGED: SignalType[Happiness] = SignalType(
    f"{DOMAIN}_happiness_changed"
)

# After a start, a home is settled once every rule has looked and no entity
# has appeared for this long. A fixed delay is a guess, and every project
# that tried one found a home where it was wrong.
QUIET_FOR: Final = timedelta(minutes=1)

# And at the latest this long after the repairs are set up, whatever is still
# on its way. A rule that has not looked by then could not look.
SETTLED_AT_THE_LATEST: Final = timedelta(minutes=15)

# How often to ask whether the home settled, while it has not.
_SETTLING_ASKED_EVERY: Final = timedelta(seconds=10)

# A look that found what it found before tells nobody, and some findings
# only change with time. So it is worked out again on this tick as well.
# That is how a finding that comes due after its lasts gets counted: nothing
# changes in the home when it does, and five minutes late on a quarter of an
# hour or a day is fine.
WORKED_OUT_EVERY: Final = timedelta(minutes=5)

# A rule that looks raises or clears its issues one by one. Waiting this
# long works them out once.
_COOLDOWN: Final = 5


@callback
def async_read_home(
    hass: HomeAssistant, repairs: SpookRepairManager, lasts: Lasts
) -> dict[str, Reading]:
    """Return what every check Spook can read found, by the key of the check.

    A check that is not in here could not look.
    """
    issues = async_read_issues(hass)

    readings = (
        async_read_spook_rules(hass, repairs, issues)
        | async_read_not_loading(hass, issues)
        | async_read_config_entries(hass, lasts)
        | async_read_integration_issues(issues)
        | async_read_mesh_devices(hass, lasts)
        | async_read_batteries(hass, lasts)
        | async_read_versions(hass, issues)
        | async_read_waiting(hass, issues, lasts)
        | async_read_backups(hass, issues)
        | async_read_security(hass, issues)
        | async_read_system(hass, issues)
    )

    # Last, over what was read: how long a finding has been there is kept
    # while its check is off, so switching it on again does not start it over.
    for key in async_get_settings(hass).happiness_checks_off:
        if (check := CHECKS_BY_KEY.get(key)) and check.can_switch_off:
            readings[key] = Reading(CheckState.OFF)

    return readings


class HappinessGathering:  # pylint: disable=too-many-instance-attributes
    """Spook's happiness with the home, worked out again when the home changes.

    No word at all until the home has settled after a start. A score over
    the few rules that already looked would jump at every restart.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        repairs: SpookRepairManager,
        lasts: Lasts,
        timeline: Timeline,
    ) -> None:
        """Get ready to gather, without listening to anything yet."""
        self.hass = hass
        self._repairs = repairs
        self._lasts = lasts
        self._timeline = timeline

        #: The happiness as last worked out. None until the home settled.
        self.happiness: Happiness | None = None

        self._last_entity_appeared = dt_util.utcnow()
        self._repairs_set_up_at: datetime | None = None
        self._settled = False

        self._stop_settling: list[CALLBACK_TYPE] = []
        self._stop_following: list[CALLBACK_TYPE] = []
        self._debouncer: Debouncer[None] = Debouncer(
            hass,
            LOGGER,
            cooldown=_COOLDOWN,
            immediate=False,
            function=self._async_work_out,
        )

    @callback
    def async_start(self) -> None:
        """Start following the home."""
        self._stop_settling = [
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_entity_appeared,
                event_filter=_is_new_entity,
            ),
            async_track_time_interval(
                self.hass,
                self._async_work_out_now,
                _SETTLING_ASKED_EVERY,
                cancel_on_shutdown=True,
            ),
        ]

        self._stop_following = [
            self.hass.bus.async_listen(
                EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED, self._async_something_changed
            ),
            async_dispatcher_connect(
                self.hass, SIGNAL_RULES_CHANGED, self._async_something_changed
            ),
            # Somebody at the panel is waiting for this one, and it is one
            # change: nothing to wait for.
            async_dispatcher_connect(
                self.hass, SIGNAL_HAPPINESS_CHECKS_CHANGED, self._async_work_out_now
            ),
            # Like the level a battery counts as low at.
            async_dispatcher_connect(
                self.hass, SIGNAL_SETTINGS_CHANGED, self._async_something_changed
            ),
            # A battery skipped in the panel, or one that got Spook's label.
            async_dispatcher_connect(
                self.hass, SIGNAL_EXCLUDED_CHANGED, self._async_something_changed
            ),
            # Home Assistant sends it for every state an entry goes through
            # (`config_entries.py:1251-1281`), and for one added or removed
            # (`:2969-2975`).
            async_dispatcher_connect(
                self.hass,
                SIGNAL_CONFIG_ENTRY_CHANGED,
                self._async_config_entry_changed,
            ),
            async_track_time_interval(
                self.hass,
                self._async_work_out_now,
                WORKED_OUT_EVERY,
                cancel_on_shutdown=True,
            ),
        ]

        # Every entry once, now. One that loaded before this listened sends
        # nothing more, and a timer it kept from before a restart would
        # count its next retry at once, rather than a day later. Nothing is
        # told: the home has not settled.
        async_read_config_entries(self.hass, self._lasts)

        # And once more when Home Assistant has started. An entry whose
        # integration did not load sends nothing either, and only counts as
        # trouble from then on: its quarter of an hour starts there, not at
        # the first look after the home settled.
        self._stop_following.append(
            async_at_started(self.hass, self._async_read_entries_at_start)
        )

    @callback
    def async_stop(self) -> None:
        """Stop following the home, for Spook going."""
        self._async_stop_settling()
        for stop in self._stop_following:
            stop()
        self._stop_following = []
        self._debouncer.async_shutdown()

    @callback
    def _async_stop_settling(self) -> None:
        """Stop what only matters until the home has settled."""
        for stop in self._stop_settling:
            stop()
        self._stop_settling = []

    @callback
    def _async_read_entries_at_start(self, _: HomeAssistant) -> None:
        """Note every entry once, now that Home Assistant has started."""
        async_read_config_entries(self.hass, self._lasts)

    @callback
    def _async_entity_appeared(self, _: Event[Any]) -> None:
        """Note the home is still filling up."""
        self._last_entity_appeared = dt_util.utcnow()

    @callback
    def _async_config_entry_changed(
        self, change: ConfigEntryChange, entry: ConfigEntry
    ) -> None:
        """Settle the timers of the entry now, and work it out again soon."""
        async_config_entry_changed(self.hass, self._lasts, change, entry)
        self._debouncer.async_schedule_call()

    @callback
    def _async_something_changed(self, *_: Any) -> None:
        """Work it out again, once things are quiet for a moment."""
        self._debouncer.async_schedule_call()

    @callback
    def _async_work_out_now(self, *_: Any) -> None:
        """Work it out again, now."""
        self._async_work_out()

    @callback
    def _async_has_settled(self) -> bool:
        """Return whether the home is done starting."""
        # Without the repairs there are no rules to read at all, not even
        # ones that could not look. Home Assistant can take a long while to
        # start, so the latest counts from here, not from Spook's setup.
        if self._repairs.setup_state is not RepairSetupState.SET_UP:
            return False

        now = dt_util.utcnow()
        # Noted on the first ask that finds them, a few seconds late at most.
        if self._repairs_set_up_at is None:
            self._repairs_set_up_at = now

        if now - self._repairs_set_up_at >= SETTLED_AT_THE_LATEST:
            return True

        return (
            not async_rules_still_to_look(self._repairs)
            and now - self._last_entity_appeared >= QUIET_FOR
        )

    @callback
    def _async_work_out(self) -> None:
        """Work out the happiness, and tell who follows it when it moved."""
        if not self._settled:
            if not self._async_has_settled():
                return

            self._settled = True
            self._async_stop_settling()
            LOGGER.debug("The home has settled, Spook works out its happiness")

        happiness = measure_happiness(
            async_read_home(self.hass, self._repairs, self._lasts)
        )
        if happiness == self.happiness:
            return

        self.happiness = happiness

        # Before anybody is told, so a frontend that asks what moved once it
        # hears of it finds this move in there.
        self._timeline.async_note(happiness)

        LOGGER.debug(
            "Spook's happiness is %s, %s, failing: %s",
            happiness.number,
            happiness.mood,
            ", ".join(
                key for lens in happiness.lenses.values() for key in lens.failing
            ),
        )
        async_dispatcher_send(self.hass, SIGNAL_HAPPINESS_CHANGED, happiness)


@callback
def _is_new_entity(event_data: Mapping[str, Any]) -> bool:
    """Return whether a state change is an entity that was not there before."""
    return event_data["old_state"] is None


async def async_setup_happiness(
    hass: HomeAssistant, repairs: SpookRepairManager
) -> CALLBACK_TYPE:
    """Start gathering Spook's happiness, and return how to stop it.

    How long each finding has been there is loaded first, so a finding that
    lasted before a restart does not start over after it. And what moved the
    happiness, so the first happiness after a restart is held against the
    last one before it.
    """
    lasts = await async_load_lasts(hass)
    timeline = await async_load_timeline(hass)
    gathering = hass.data[DATA_HAPPINESS] = HappinessGathering(
        hass, repairs, lasts, timeline
    )
    gathering.async_start()

    @callback
    def _async_stop() -> None:
        """Stop gathering, and forget it."""
        gathering.async_stop()
        if hass.data.get(DATA_HAPPINESS) is gathering:
            del hass.data[DATA_HAPPINESS]

    return _async_stop


@callback
def async_get_happiness(hass: HomeAssistant) -> Happiness | None:
    """Return Spook's happiness, or None while there is no word on it yet."""
    if (gathering := hass.data.get(DATA_HAPPINESS)) is None:
        return None

    return gathering.happiness
