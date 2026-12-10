"""Spook - Your homie."""

from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.config_entries import SOURCE_IGNORE, ConfigEntryState
from homeassistant.core import CoreState
from homeassistant.helpers.llm import ToolResult
from homeassistant.loader import Integration, async_get_integrations
from homeassistant.setup import (
    SetupPhases,
    async_get_domain_setup_times,
    async_get_setup_timings,
)

from ....house.tools import FAILED_STATES, async_failed_entry_row
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# Home Assistant counts these as negative time: the part of a setup spent
# waiting on something else, taken off what the integration itself took.
_WAITS: Final = frozenset(
    {
        SetupPhases.WAIT_BASE_PLATFORM_SETUP,
        SetupPhases.WAIT_IMPORT_PLATFORMS,
        SetupPhases.WAIT_IMPORT_PACKAGES,
    }
)

# Not failing in the eyes of Spook's happiness, but worth seeing when a home
# misbehaves: an entry still setting up, or one that never even started.
_NOT_SET_UP: Final = frozenset(
    {ConfigEntryState.NOT_LOADED, ConfigEntryState.SETUP_IN_PROGRESS}
)


def _seconds(value: float) -> float:
    """Return a time the way a person reads it."""
    return round(value, 2)


def _section(rows: list[JsonObjectType], limit: int) -> JsonObjectType:
    """Return the rows, as far as the limit goes, and how many more there are."""
    section: JsonObjectType = {"total": len(rows), "items": rows[:limit]}
    if len(rows) > limit:
        section["more"] = len(rows) - limit
    return section


async def _async_names(hass: HomeAssistant, domains: Iterable[str]) -> dict[str, str]:
    """Return the name of each integration Home Assistant can find."""
    found = await async_get_integrations(hass, set(domains))
    return {
        domain: integration.name
        for domain, integration in found.items()
        if isinstance(integration, Integration)
    }


def _timing_row(hass: HomeAssistant, domain: str, seconds: float) -> JsonObjectType:
    """Return how long an integration took to set up, phase by phase.

    The phases are those of its own setup, plus those of its slowest config
    entry or platform. Those run side by side, so only the slowest adds to
    the total, the same way Home Assistant counts it.
    """
    groups = async_get_domain_setup_times(hass, domain)
    slowest_group = max(
        (group for group in groups if group is not None),
        key=lambda group: sum(groups[group].values()),
        default=None,
    )

    timed = (None,) if slowest_group is None else (None, slowest_group)
    phases: defaultdict[str, float] = defaultdict(float)
    for group in timed:
        for phase, phase_seconds in groups.get(group, {}).items():
            phases[str(phase)] += phase_seconds

    row: JsonObjectType = {"domain": domain, "seconds": _seconds(seconds)}
    row["phases"] = {
        phase: _seconds(phase_seconds)
        for phase, phase_seconds in phases.items()
        if phase not in _WAITS
    }
    if waited := {
        phase: _seconds(-phase_seconds)
        for phase, phase_seconds in phases.items()
        if phase in _WAITS and phase_seconds
    }:
        row["waited"] = waited

    # A config entry is timed by its ID. A platform from YAML by a number
    # that means nothing to anyone, so that one is left unnamed.
    if slowest_group is not None and (
        entry := hass.config_entries.async_get_entry(slowest_group)
    ):
        row["slowest_entry"] = {"entry_id": entry.entry_id, "title": entry.title}

    return row


def _is_problem(entry: ConfigEntry) -> bool:
    """Return whether an entry should be set up, and is not.

    A disabled or ignored entry is never set up, so it is not a problem.
    """
    if entry.disabled_by is not None or entry.source == SOURCE_IGNORE:
        return False
    return entry.state in FAILED_STATES or entry.state in _NOT_SET_UP


def _problem_row(hass: HomeAssistant, entry: ConfigEntry) -> JsonObjectType:
    """Return an entry that is not loaded, with what Home Assistant knows."""
    if entry.state in FAILED_STATES:
        # The same row spook__health gives, with since when it is failing.
        return async_failed_entry_row(hass, entry)

    return {
        "entry_id": entry.entry_id,
        "domain": entry.domain,
        "title": entry.title,
        "state": entry.state.value,
        "reason": entry.reason,
    }


def _retry(hass: HomeAssistant) -> str:
    """Return when Home Assistant tries an entry that is retrying again.

    The moment itself is in a timer Home Assistant does not share. What it
    does is known: wait for the start to finish, or a wait that doubles
    from 5 seconds up to 10 minutes (`config_entries.py:834-872`).
    """
    if hass.state is not CoreState.running:
        return "Once Home Assistant has finished starting."
    return (
        "On its own, after a wait that doubles with every try, from 5 seconds "
        "up to 10 minutes, or longer when the integration asked for it."
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell how long integrations took to set up, and which did not."""

    domain = DOMAIN
    name = "spook__setup_info"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:timer-sand"
    title = "Integration setup"
    description = (
        "Why a home starts slowly, or why an integration is not working. "
        "Use it when someone asks why Home Assistant takes so long to start "
        "or restart, about slow startup or boot time, or why an integration "
        "failed to load, keeps retrying or shows an error. "
        "'timings': how long each integration took to set up at the last "
        "start, slowest first, in seconds, the same numbers Home Assistant "
        "shows as integration startup time. 'phases' splits it "
        "up, 'waited' is time spent waiting on imports or other integrations "
        "and is not counted in 'seconds', 'slowest_entry' is the config "
        "entry that took longest. Only measured during the start: an "
        "integration added or reloaded later has no timing. 'not_loaded': "
        "config entries that are enabled and not loaded, with the reason "
        "Home Assistant gave: setup_error, setup_retry (with when it tries "
        "again), migration_error, failed_unload, setup_in_progress, and "
        "not_loaded, which often means the integration itself failed to set "
        "up or is not installed anymore. Disabled and ignored entries are "
        "left out. For everything broken in the house, unavailable entities "
        "and low batteries too, use spook__health instead."
    )
    annotations = READ_ONLY
    # Entry titles: the title of an account is often the address it signs
    # in with.
    about_people = True
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "domain",
                description="Only this integration, by its domain, like 'hue'.",
            ): probatio.All(str, probatio.Length(min=1)),
            probatio.Optional(
                "only_problems",
                description=(
                    "Leave out the timings, only the config entries that are "
                    "not loaded."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of rows per section "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the setup timings and the config entries."""
        only_domain = args.get("domain")
        limit = args["limit"]
        data: dict[str, Any] = {}

        # During the start, timings are not complete yet and an entry that
        # is not loaded may simply not have had its turn.
        if hass.state is not CoreState.running:
            data["note"] = (
                "Home Assistant is still starting: timings are not complete "
                "yet, and entries not loaded may still get their turn."
            )

        timings: list[JsonObjectType] = []
        if not args["only_problems"]:
            timings = [
                _timing_row(hass, domain, seconds)
                for domain, seconds in sorted(
                    async_get_setup_timings(hass).items(),
                    key=lambda timing: (-timing[1], timing[0]),
                )
                if only_domain is None or domain == only_domain
            ]

        entries = sorted(
            (
                entry
                for entry in hass.config_entries.async_entries(only_domain)
                if _is_problem(entry)
            ),
            key=lambda entry: (entry.domain, entry.title.casefold()),
        )
        problems = [_problem_row(hass, entry) for entry in entries]

        shown_timings = timings[:limit]
        shown_problems = problems[:limit]
        names = await _async_names(
            hass, [str(row["domain"]) for row in shown_timings + shown_problems]
        )
        for row in shown_timings + shown_problems:
            if (name := names.get(str(row["domain"]))) is not None:
                row["name"] = name
        for row in shown_problems:
            if row["state"] == ConfigEntryState.SETUP_RETRY.value:
                row["retry"] = _retry(hass)

        if not args["only_problems"]:
            data["timings"] = _section(timings, limit)
            if not timings:
                data["timings"]["hint"] = (
                    "No timings for that integration: it was not set up "
                    "during the last start."
                    if only_domain
                    else "No timings: nothing was set up during a start yet."
                )

        data["not_loaded"] = _section(problems, limit)
        if not problems:
            data["not_loaded"]["hint"] = (
                "Every enabled config entry of that integration is loaded."
                if only_domain
                else "Every enabled config entry is loaded."
            )

        return ToolResult(data=data)
