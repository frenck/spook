"""Spook - Your homie. Custom integration for Home Assistant."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import (
    EVENT_HOMEASSISTANT_START,
    EVENT_HOMEASSISTANT_STARTED,
    RESTART_EXIT_CODE,
)
from homeassistant.core import (
    CoreState,
    callback,
)
from homeassistant.helpers import issue_registry as ir

from .base.core_compat import async_clear_custom_components_cache
from .base.integration_linking import link_sub_integrations, unlink_sub_integrations
from .base.listeners import async_listen_once_tracked
from .base.settings import (
    async_remove_settings,
    async_setup_forgetting_what_is_removed,
    async_setup_settings,
)
from .base.setup_helpers import async_forward_setup_entry
from .base.websocket import async_setup_websocket_commands
from .const import DOMAIN, LOGGER, PLATFORMS
from .controls.timed_states import async_setup_timed_states
from .discovery import async_setup_discovery
from .ectoplasms.light.fading import async_setup_light_fades
from .ectoplasms.lovelace.dashboards import (
    async_setup_forgetting_changed_dashboards,
)
from .ectoplasms.media_player.fading import async_setup_volume_fades
from .ectoplasms.scene.snapshots import async_setup_scene_snapshots
from .ectoplasms.spook.editor.addresses import async_remove_editor_starts
from .ectoplasms.spook.editor.proof import async_setup_editor_proof
from .energy_dashboard.home_batteries import async_setup_home_batteries
from .frontend.browser_session import async_setup_browser_sessions
from .frontend.browser_tab import (
    async_remove_browser_tab_icons,
    async_setup_browser_tab,
)
from .frontend.dashboard_bundle import async_setup_dashboard_bundle
from .frontend.panel import async_setup_panel
from .frontend.sidebar_shortcuts import (
    async_remove_sidebar_shortcuts,
    async_setup_sidebar_shortcuts,
)
from .frontend.star_ask import async_remove_star_ask, async_setup_star_ask
from .frontend.static_files import async_setup_static_files
from .happiness.gathering import async_setup_happiness
from .happiness.lasts import async_remove_lasts
from .happiness.timeline import async_remove_timeline
from .icons.local_icons import async_setup_local_icons
from .issues.dismissals import async_remove_dismissals, async_setup_dismissals
from .issues.exclusions import async_setup_exclusions
from .issues.ignoring import async_catch_up_repair_snoozes, async_setup_repair_snoozes
from .issues.welcome import async_setup_welcome
from .llm_tools.api import async_setup_llm_api
from .recorder_database.statistics_sources import (
    async_setup_abandoned_statistics_watching,
)
from .references.entity_filtering import async_setup_all_entity_ids_cache_invalidation
from .references.entity_renames import (
    async_remove_entity_renames,
    async_setup_entity_renames,
)
from .repairs import SpookRepairManager
from .runs.automation_runs import async_setup_automation_runs
from .runs.history import async_setup_run_history
from .runs.scheduled_runs import (
    async_catch_up_scheduled_runs,
    async_setup_scheduled_runs,
)
from .services import SpookServiceManager
from .themes import async_setup_themes
from .xray.device_availability import (
    async_remove_device_availability,
    async_setup_device_availability,
)
from .xray.links import async_setup_xray_links
from .xray.links.zigbee2mqtt_routes import async_remove_xray_zigbee2mqtt_routes
from .xray.unreachable import (
    async_remove_xray_unreachable,
    async_setup_xray_unreachable,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import Event, HomeAssistant


def _has_entries_waiting(hass: HomeAssistant, domains: set[str]) -> bool:
    """Return if a config entry of these domains is waiting to be set up.

    When Home Assistant could not find the integration at startup, the entry
    was never tried and is left not loaded. Any other state means its code
    was found and ran, so a restart would not change a thing.
    """
    return any(
        entry.state is ConfigEntryState.NOT_LOADED
        for domain in domains
        for entry in hass.config_entries.async_entries(domain, include_disabled=False)
    )


@callback
def _async_restart_for_sub_integrations(hass: HomeAssistant) -> bool:
    """Restart Home Assistant, or ask for it, so sub integrations get set up.

    Returns if Spook can carry on setting up. Not when a restart is on its
    way, as everything set up now would be torn down again right after.
    """

    @callback
    def _restart(_: Event | None = None) -> None:
        """Restart Home Assistant."""
        hass.data["homeassistant_stop"] = asyncio.create_task(
            hass.async_stop(RESTART_EXIT_CODE),
        )

    # Should be OK to restart. Better to do it before anything else started.
    if hass.state == CoreState.starting:
        LOGGER.info("Restarting Home Assistant to set up Spook's helpers")
        _restart()
        return False

    # If all other fails, but we are not running yet... wait for it.
    if hass.state == CoreState.not_running:
        LOGGER.info("Restarting Home Assistant to set up Spook's helpers")
        # Listen to both... just in case.
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_START, _restart)
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, _restart)
        return False

    LOGGER.info(
        "Home Assistant needs to be restarted for Spook to complete setting up",
    )
    ir.async_create_issue(
        hass=hass,
        domain=DOMAIN,
        issue_id="restart_required",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key="restart_required",
    )
    return True


# One step per part of Spook, in the order they depend on each other. Split
# up, that order would be harder to see, not easier.
async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:  # noqa: PLR0915  # pylint: disable=too-many-statements
    """Set up from a config entry."""
    # Symlink all sub integrations from Spook to the parent integrations folder.
    # This is a workaround for the fact that Home Assistant doesn't support
    # sub integrations. The loader only scans custom_components once, so a
    # freshly linked one needs it to look again, no restart required.
    if linked := await hass.async_add_executor_job(link_sub_integrations, hass):
        LOGGER.debug("Newly symlinked sub integrations, rescanning custom components")
        async_clear_custom_components_cache(hass)

        # A helper made with a sub integration before its link went missing
        # had nothing to set it up with when Home Assistant started, and that
        # is not tried again. Only a restart picks it up.
        waiting = _has_entries_waiting(hass, linked)
        if waiting and not _async_restart_for_sub_integrations(hass):
            return False

    # Forward async_setup_entry to ectoplasms
    await async_forward_setup_entry(hass, entry)

    # Before the services, because the actions that hold an automation in a
    # state reach for this the moment they are called, and registering them
    # first leaves a window where calling one finds nothing there.
    #
    # This also picks up automations held before the last restart. An
    # automation keeps whatever state it had, so without this a snooze that
    # spanned a restart would be a disable nobody remembers making.
    entry.async_on_unload(await async_setup_timed_states(hass))

    # And the repair issues ignored for a while, for `repairs.snooze`. Those
    # that came due while Home Assistant was off come back further down,
    # once Spook follows the ignores of its own issues.
    entry.async_on_unload(await async_setup_repair_snoozes(hass))

    # Before the services as well, for the same reason: `scene.snapshot`
    # and `scene.restore` reach for the snapshots the moment they are called.
    entry.async_on_unload(await async_setup_scene_snapshots(hass))

    # And the scripts `script.run_in` and `script.run_at` start later. Read
    # back here, started after the services below.
    entry.async_on_unload(await async_setup_scheduled_runs(hass))

    # And the fades `light.fade` and `media_player.fade_volume` start.
    # Unloading stops them where they are: one that carried on after Spook
    # was gone would have no stop action left to stop it.
    entry.async_on_unload(async_setup_light_fades(hass))
    entry.async_on_unload(async_setup_volume_fades(hass))

    # Set up services. Unloading is registered first: setting up starts
    # listening before it is done, and Home Assistant runs these callbacks
    # when a setup fails or is cancelled too. Registered afterwards, a failed
    # setup would leave the manager listening and registering actions for a
    # Spook that never loaded.
    services = SpookServiceManager(hass)
    entry.async_on_unload(services.async_on_unload)
    await services.async_setup()

    # Only now the runs that are due start, the ones whose time passed while
    # Home Assistant or Spook was down. A script can call one of Spook's
    # actions, like `script.run_in` for its next reminder, and before the
    # services are set up, that fails on a reload of Spook.
    await async_catch_up_scheduled_runs(hass)

    # Watching before anything can start a wait it has to observe. A repair
    # can put a statistic on the clock the first time it looks, and on the
    # reload path that happens below rather than at some later event, so a
    # watcher registered afterwards would already have missed the beginning
    # of what it is meant to be watching.
    entry.async_on_unload(async_setup_abandoned_statistics_watching(hass))

    # Loaded before any repair looks, because the first thing a repair does
    # with what it finds is check whether somebody already said to leave it.
    entry.async_on_unload(await async_setup_dismissals(hass))

    # Only now the snoozed issues that are due come back. Spook writes down
    # what was ignored of its own issues, and one brought back before it
    # follows that would be ignored again the next time Spook looks.
    async_catch_up_repair_snoozes(hass)

    # Before the repairs as well: a rule that is switched off is never set up.
    await async_setup_settings(hass)

    # A device meant to be always on leaves that list once it is removed,
    # and a floor or area marked outside is forgotten the same way. Right
    # after the settings, before anything else waits: an area removed and
    # made again in between would come back with the mark of the old one.
    entry.async_on_unload(async_setup_forgetting_what_is_removed(hass))

    # Who the panel asked for a star already, for the panel to ask nobody twice.
    await async_setup_star_ask(hass)

    # Following renames from the start. Home Assistant tells about one only in
    # the moment it happens, so one missed here is not coming back.
    entry.async_on_unload(await async_setup_entity_renames(hass))

    # Spook's themes, in the theme picker. Before the repairs, so the one
    # that looks for unknown themes on dashboards already finds them.
    entry.async_on_unload(await async_setup_themes(hass))

    # The icons in `spook/icons/` of the configuration. Before the repairs,
    # so the ones about icons know them from their first look.
    entry.async_on_unload(await async_setup_local_icons(hass))

    # For as long as Spook runs, not only while a repair about dashboards
    # does: finding where something is used reads dashboards as well.
    entry.async_on_unload(async_setup_forgetting_changed_dashboards(hass))

    # The sidebar shortcuts made in Spook's panel. Also without a panel
    # built: they are items of Home Assistant's sidebar, the panel is only
    # where they are made. Before the API for assistants and the
    # websocket commands: both change them, and a shortcut added before this
    # went to a list that is never written down.
    entry.async_on_unload(await async_setup_sidebar_shortcuts(hass))

    # The title and icon somebody set for Home Assistant in a browser, in
    # the manifest an installed app reads. The bundle does the open tabs.
    # Before the API for assistants and the websocket commands: both change
    # the icon, and one cleared before this would never be deleted.
    entry.async_on_unload(await async_setup_browser_sessions(hass))
    entry.async_on_unload(async_setup_editor_proof(hass))
    entry.async_on_unload(await async_setup_browser_tab(hass))

    # Spook's own API for assistants, with the tools found once here, for as
    # long as Spook is loaded. Before the repairs: the one about assistants
    # without Spook's tools only speaks once it finds the API registered.
    await async_setup_llm_api(hass, entry)

    # The home batteries, never a low battery.
    # Before happiness and X-ray, which judge batteries from their first look.
    entry.async_on_unload(await async_setup_home_batteries(hass))

    # Who you gonna call? SpookRepairManager!
    repairs = SpookRepairManager(hass)

    # Kept on the entry for the diagnostics download, which tells from it
    # how setting up the repairs went, and how each of them last looked.
    entry.runtime_data = repairs

    # How happy Spook is with the home. Started with the repairs it reads,
    # it has no word to say until they and the rest of the home settled.
    entry.async_on_unload(await async_setup_happiness(hass, repairs))

    # Spook's label, and what carries it, before any repair looks: a first
    # look that reported what the label keeps out would take it down again
    # right after, for nothing.
    entry.async_on_unload(await async_setup_exclusions(hass, repairs))

    # Which devices dropped off, for the unavailable devices card. From the
    # start: a device that goes while nobody looks is still gone.
    entry.async_on_unload(await async_setup_device_availability(hass))

    # Since when a device is not reachable, for X-ray. From the start too:
    # X-ray reads its model only once somebody looks.
    entry.async_on_unload(await async_setup_xray_unreachable(hass))

    # The links of every network X-ray reads, for X-ray. From the start as
    # well: a network scans by itself, and when it did is its age.
    entry.async_on_unload(await async_setup_xray_links(hass))

    # Starting the repairs takes a moment, and on a normal start that moment
    # comes after this setup is long done. Spook can be disabled or reloaded
    # in it, and the unload that runs then has not been told about repairs
    # that are not there yet. They finished starting afterwards with nothing
    # left to stop them.
    unloaded = False

    @callback
    def _note_the_unload() -> None:
        """Remember Spook went, for repairs that were still on their way."""
        nonlocal unloaded
        unloaded = True
        repairs.async_note_the_unload()

    entry.async_on_unload(_note_the_unload)

    # The note on top of the first findings, before the first look files
    # any: it counts them as they come in.
    entry.async_on_unload(await async_setup_welcome(hass, entry))

    async def _ghost_busters(started: Event | None = None) -> None:
        """Send them in, time for some ghost chasing."""
        # Called by the started event means Home Assistant only just came up,
        # so the repairs take turns for their first look instead of all
        # looking at once.
        await repairs.async_setup(spread_first_inspections=started is not None)

        if unloaded:
            await repairs.async_on_unload()
            return

        entry.async_on_unload(repairs.async_on_unload)

    if hass.state == CoreState.running:
        # Home Assistant is already up, so the started event has been and gone.
        # This is the reload path, and setting up for the first time on a
        # running instance. Waiting for an event that cannot fire again would
        # leave every repair check dead until a core restart, silently.
        await _ghost_busters()
    else:
        # Otherwise wait for a settled instance, so repairs do not inspect a
        # half-loaded Home Assistant and report things that are still coming.
        entry.async_on_unload(
            async_listen_once_tracked(hass, EVENT_HOMEASSISTANT_STARTED, _ghost_busters)
        )

    # Set up platforms
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    # Set up the all entity ids cache invalidation
    entry.async_on_unload(async_setup_all_entity_ids_cache_invalidation(hass))

    # Start noting which automation runs under which context. It has to begin
    # here rather than when a condition first asks: a condition inside an
    # action sequence is only built once that sequence runs, by which point
    # the automation it wants to know about has already been and gone.
    entry.async_on_unload(async_setup_automation_runs(hass))

    # And when they ran, for the conditions that count runs rather than
    # contexts. Same reason it cannot wait to be asked.
    entry.async_on_unload(async_setup_run_history(hass))

    # The websocket commands, for Spook's own panel and cards. Last, so a
    # command is only answered once everything it can ask about is in place.
    entry.async_on_unload(await async_setup_websocket_commands(hass))

    # The files of Spook's frontends, for its cards and its panel to load.
    await async_setup_static_files(hass)

    # Spook's own panel. After the files, which it is built into.
    entry.async_on_unload(await async_setup_panel(hass))

    # The dashboard bundle, on every page. After the files, so a page is
    # never told to load what is not served.
    entry.async_on_unload(await async_setup_dashboard_bundle(hass))

    # Discovery of devices that need an integration from the Marketplace,
    # unless somebody switched it off in Spook's settings.
    entry.async_on_unload(await async_setup_discovery(hass))

    # Yay, we didn't got spooked!
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def _async_unlink_sub_integrations(hass: HomeAssistant) -> None:
    """Remove the links to Spook's sub integrations, off the event loop."""
    await hass.async_add_executor_job(unlink_sub_integrations, hass)


async def async_remove_entry(hass: HomeAssistant, _: ConfigEntry) -> None:
    """Remove a config entry, and what Spook wrote down for itself.

    Not the automations held in a state, nor the repair issues snoozed:
    that is somebody's snooze, and added again, Spook puts them back when
    their time is up. Nor the scene
    snapshots: those are somebody's too, and added again, Spook still has
    them to put back. Nor the notes on why things are the way they are:
    somebody wrote those, and added again, Spook still has them to show.
    """
    # Each step on its own: one that fails, like a file that will not go, is
    # no reason to leave the others behind. Home Assistant removes the entry
    # all the same, and then there is no entry left to try again from.
    for remove in (
        _async_unlink_sub_integrations,
        async_remove_dismissals,
        async_remove_star_ask,
        async_remove_sidebar_shortcuts,
        # The browser tab icon is an uploaded image, which only Spook knows
        # is its own: left behind, nobody would find it again. Before the
        # settings go, which hold what Spook uploaded.
        async_remove_browser_tab_icons,
        async_remove_settings,
        async_remove_entity_renames,
        async_remove_editor_starts,
        async_remove_lasts,
        async_remove_timeline,
        async_remove_device_availability,
        async_remove_xray_unreachable,
        async_remove_xray_zigbee2mqtt_routes,
    ):
        try:
            await remove(hass)
        except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            LOGGER.exception(
                "Spook could not clean up after itself in %s", remove.__name__
            )

    # Its issues go too, here and not when Spook unloads: a reload keeps
    # them, so that what was ignored stays ignored. Left behind, they would
    # stay up with nobody to take them down, and each holds its ignore, which
    # Spook added again would read back as if nothing was removed.
    issue_registry = ir.async_get(hass)
    for domain, issue_id in list(issue_registry.issues):
        if domain == DOMAIN:
            ir.async_delete_issue(hass, DOMAIN, issue_id)
