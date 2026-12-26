"""Spook - Your homie."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.config_entries import (
    SOURCE_USER,
    ConfigEntry,
    ConfigEntryDisabler,
    ConfigFlow,
    ConfigFlowResult,
    FlowType,
)
from homeassistant.core import callback
from homeassistant.data_entry_flow import FlowResultType, UnknownFlow
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.translation import async_get_translations
from homeassistant.loader import async_get_custom_components, async_get_integration

from .const import DOMAIN, LOGGER
from .discovery import DATA_DISCOVERY, marketplace
from .discovery.guards import async_candidates_to_offer, async_needs_infrared_emitter
from .discovery.infrared import InfraredServiceInfo
from .issues.documentation import REFERRAL_QUERY, help_link
from .issues.welcome import async_welcome_on_setup

if TYPE_CHECKING:
    import asyncio
    from collections.abc import Callable, Coroutine

    from .discovery import DiscoveredDevice
    from .discovery.entries import CatalogEntry

DISCOVERY_DOCUMENTATION_URL: Final = help_link("https://spook.boo/discovery")

# The steps of the menu that picks one integration out of a few: this,
# followed by the integration's domain.
PICK_STEP_PREFIX: Final = "pick_"

# How the hand-over can end that reads differently for an integration Home
# Assistant has built in: nothing was installed for it.
_BUILT_IN_OUTCOMES: Final = frozenset(
    {"not_accepted", "set_up", "start_failed", "ended_on_its_own"}
)


def _error_text(err: Exception) -> str:
    """Return what an error says, for the person reading the card.

    Some errors carry no message, and an empty reason reads like a bug in
    Spook. The kind of error is at least something to search for.
    """
    return str(err) or type(err).__name__


class UptimeConfigFlow(ConfigFlow, domain=DOMAIN):
    """Config flow for Spook."""

    VERSION = 1
    _disabled_entry: ConfigEntry | None = None

    def _async_get_user_disabled_entry(self) -> ConfigEntry | None:
        """Return an existing user-disabled Spook config entry."""
        for entry in self._async_current_entries():
            if entry.disabled_by is ConfigEntryDisabler.USER:
                return entry
        return None

    async def async_step_user(
        self,
        user_input: dict[str, Any] | None = None,
    ) -> ConfigFlowResult:
        """Handle a flow initialized by someone that didn't read the warnings."""
        if current_entries := self._async_current_entries():
            if any(entry.disabled_by is None for entry in current_entries):
                return self.async_abort(reason="already_spooked")

            self._disabled_entry = self._async_get_user_disabled_entry()
            if self._disabled_entry is not None:
                return self.async_show_menu(
                    step_id="already_configured",
                    menu_options=["enable_existing", "keep_sleeping"],
                )

            return self.async_abort(reason="already_spooked")

        integration = await async_get_integration(self.hass, DOMAIN)
        if user_input is not None:
            async_welcome_on_setup(self.hass)
            return self.async_create_entry(
                title="Your homie",
                data={},
                description="welcome",
                description_placeholders={
                    # Existing translations append /usage to this base URL.
                    "documentation_url": str(integration.documentation),
                    "referral": f"?{REFERRAL_QUERY}",
                },
            )

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({}),
            description_placeholders={
                "issue_tracker_url": help_link(str(integration.issue_tracker)),
            },
        )

    async def async_step_already_configured(
        self,
        _: dict[str, Any] | None = None,
    ) -> ConfigFlowResult:
        """Handle an already configured disabled Spook entry."""
        self._disabled_entry = self._async_get_user_disabled_entry()
        if self._disabled_entry is None:
            return self.async_abort(reason="already_spooked")

        return self.async_show_menu(
            step_id="already_configured",
            menu_options=["enable_existing", "keep_sleeping"],
        )

    async def async_step_enable_existing(
        self,
        _: dict[str, Any] | None = None,
    ) -> ConfigFlowResult:
        """Enable the existing disabled Spook config entry."""
        self._disabled_entry = self._async_get_user_disabled_entry()
        if self._disabled_entry is None:
            return self.async_abort(reason="already_spooked")

        if await self.hass.config_entries.async_set_disabled_by(
            self._disabled_entry.entry_id,
            disabled_by=None,
        ):
            return self.async_abort(reason="enabled_existing")

        return self.async_abort(reason="enable_failed")

    async def async_step_keep_sleeping(
        self,
        _: dict[str, Any] | None = None,
    ) -> ConfigFlowResult:
        """Leave the existing disabled Spook config entry alone."""
        return self.async_abort(reason="kept_sleeping")

    # Discovery: a device that needs an integration from the Marketplace, or
    # one Home Assistant has but cannot find the device for. The flow
    # explains, installs once asked when there is something to install, and
    # hands the device over to the integration's own flow. Never more than
    # one step ahead of the person.

    _device: DiscoveredDevice
    _entry: CatalogEntry
    _task: asyncio.Task[None] | None = None

    # How the install or the start of the integration's own flow ended, for
    # the step after the progress: the abort reason, and what it says.
    _outcome: str = "start_failed"
    _outcome_placeholders: dict[str, str] | None = None
    _next_flow_id: str | None = None

    async def async_step_integration_discovery(
        self,
        discovery_info: DiscoveredDevice,  # type: ignore[override]
    ) -> ConfigFlowResult:
        """Handle a device Spook's discovery found."""
        discovery = self.hass.data.get(DATA_DISCOVERY)
        if discovery is None or not discovery.enabled:
            return self.async_abort(reason="not_needed")

        await self.async_set_unique_id(discovery_info.unique_id)
        self._abort_if_unique_id_configured()

        # Asked again here: things may have changed since the device was
        # heard, discovery switched off while that was asked among them.
        # The device can have said goodbye by now too: Home Assistant holds
        # discovered cards back until it finished starting.
        candidates = await async_candidates_to_offer(
            self.hass, discovery.async_candidates(discovery_info)
        )
        if not candidates or not discovery.enabled:
            return self.async_abort(reason="not_needed")

        self._pick(candidates[0])
        catalog = discovery.catalog
        self.context["title_placeholders"] = {
            "device": self._device.device or self._entry.device,
            "name": ", ".join(
                catalog[candidate.domain].name for candidate in candidates
            ),
        }
        if len(candidates) > 1:
            return await self.async_step_choose()

        return self._async_show_explain()

    async def async_step_choose(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Let somebody pick one of the integrations that fit the device."""
        candidates = await self._async_candidates()
        if not candidates:
            return self.async_abort(reason="not_needed")

        # Down to one while the card waited: nothing left to choose.
        if len(candidates) == 1:
            self._pick(candidates[0])
            return self._async_show_explain()

        catalog = self.hass.data[DATA_DISCOVERY].catalog
        entries = [catalog[candidate.domain] for candidate in candidates]
        return self.async_show_menu(
            step_id="choose",
            menu_options={
                f"{PICK_STEP_PREFIX}{entry.domain}": entry.name for entry in entries
            },
            description_placeholders={
                **self._discovery_placeholders(),
                "candidates": "\n".join(
                    self._candidate_line(entry) for entry in entries
                ),
            },
        )

    def __getattr__(self, name: str) -> Any:
        """Return the step of one integration on the menu of the choice.

        The integrations on offer come from the catalog, so their steps
        cannot be written out one by one. Each menu option is a step named
        after its domain, answered here.
        """
        if name.startswith(f"async_step_{PICK_STEP_PREFIX}"):
            return partial(
                self._async_step_pick,
                name.removeprefix(f"async_step_{PICK_STEP_PREFIX}"),
            )
        raise AttributeError(name)

    async def _async_step_pick(
        self, domain: str, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Go on with the integration somebody picked from the menu."""
        if picked := next(
            (
                candidate
                for candidate in await self._async_candidates()
                if candidate.domain == domain
            ),
            None,
        ):
            self._pick(picked)
            return self._async_show_explain()

        # It no longer fits what the device announces: the choice again,
        # with what is left.
        return await self.async_step_choose()

    async def async_step_explain(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Explain what was found, and what installing it means."""
        if user_input is None:
            # Shown again, as when somebody opens the card once more. When
            # it fits more than one integration by now, the choice comes
            # first. Only the one that is still there is offered.
            candidates = await self._async_candidates()
            if len(candidates) > 1:
                return await self.async_step_choose()
            if candidates:
                self._pick(candidates[0])
            return self._async_show_explain()

        # Somebody may have installed it in the Marketplace meanwhile.
        if await self._async_is_installed():
            return await self._async_continue_installed()

        availability = marketplace.availability(self.hass, self._entry.repository)
        if availability is marketplace.Availability.READY:
            return await self.async_step_install()

        if availability is marketplace.Availability.WARNING_NOT_ACCEPTED:
            return await self.async_step_accept_marketplace_warning()

        return await self.async_step_install_in_marketplace()

    async def async_step_explain_built_in(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Explain what was heard, for an integration Home Assistant has."""
        # Shown again, as when somebody opens the card once more, or set up
        # from a form that stood open while receivers came and went: go on
        # with what is there right now.
        # Nothing left that it heard: the receiver went too. Handing over
        # now would end in the integration turning it away, which Spook
        # takes as a refusal, also for when the receiver is back.
        candidates = await self._async_candidates()
        if not candidates:
            return self.async_abort(reason="not_needed")

        self._pick(candidates[0])

        # Its setup stops right away without an emitter, when it needs one.
        # Gone since the card went up, or the device it is left with needs
        # one: say so, instead of a setup that ends before it starts.
        if async_needs_infrared_emitter(self.hass, self._device):
            return self.async_abort(
                reason="no_infrared_emitter",
                description_placeholders=self._discovery_placeholders(),
            )

        if user_input is None:
            return self._async_show_explain()

        await self._async_start_integration()
        return await self.async_step_finish()

    @callback
    def _async_show_explain(self) -> ConfigFlowResult:
        """Show what was found, and what installing it means."""
        if self._entry.built_in:
            return self.async_show_form(
                step_id="explain_built_in",
                data_schema=vol.Schema({}),
                description_placeholders=self._discovery_placeholders(),
            )

        return self.async_show_form(
            step_id="explain",
            data_schema=vol.Schema({}),
            description_placeholders=self._discovery_placeholders(),
        )

    def _pick(self, device: DiscoveredDevice) -> None:
        """Go on with one integration for the device."""
        self._device = device
        self._entry = self.hass.data[DATA_DISCOVERY].catalog[device.domain]

        # One card for an integration can stand for more than one device,
        # and the one to go on with can change while it is up. Its title
        # follows, so it never says something else than the card does.
        placeholders = self.context.get("title_placeholders")
        if device.card_per_integration and placeholders:
            placeholders["device"] = device.device or self._entry.device

    async def _async_candidates(self) -> list[DiscoveredDevice]:
        """Return the integrations to offer for the device, as things are now.

        Not asked whether to stay quiet: the card is up, and the steps after
        this one ask what they need. One somebody installed meanwhile in the
        Marketplace is the only one left to offer.
        """
        if (discovery := self.hass.data.get(DATA_DISCOVERY)) is None:
            return []

        # The scan can take a while: what was heard is read after it, so a
        # receiver that left meanwhile is not on the list.
        installed = await async_get_custom_components(self.hass)
        candidates = discovery.async_candidates(self._device)
        return [
            candidate for candidate in candidates if candidate.domain in installed
        ] or candidates

    def _candidate_line(self, entry: CatalogEntry) -> str:
        """Return one integration on offer, as a line in the choice.

        Names, numbers and links only, no words of Spook's own: the line
        reads the same in every language. The description is the author's.
        """
        line = (
            f"- **[{entry.name}]({help_link(entry.repository_url)})** · {entry.author}"
        )
        if entry.repository is None:
            return line

        if (summary := marketplace.summary(self.hass, entry.repository)) is None:
            return line

        if summary.version:
            line += f" · {summary.version}"
        line += f" · ★ {summary.stars}"
        if summary.description:
            line += f"\n  {summary.description}"
        return line

    async def async_step_accept_marketplace_warning(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Send to the Marketplace, as nobody read its warning yet."""
        return await self._async_step_marketplace_link(
            "accept_marketplace_warning", user_input
        )

    async def async_step_install_in_marketplace(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Send to the Marketplace, as installing from here does not work."""
        return await self._async_step_marketplace_link(
            "install_in_marketplace", user_input
        )

    async def _async_step_marketplace_link(
        self, step_id: str, user_input: dict[str, Any] | None
    ) -> ConfigFlowResult:
        """Link to the Marketplace, and continue once it is installed there."""
        errors: dict[str, str] = {}
        if user_input is not None:
            if await self._async_is_installed():
                return await self._async_continue_installed()
            errors["base"] = "not_installed"

        return self.async_show_form(
            step_id=step_id,
            data_schema=vol.Schema({}),
            errors=errors,
            description_placeholders=self._discovery_placeholders(),
        )

    async def async_step_install(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Install the integration from the Marketplace, then start its flow."""
        return self._async_progress("install", self._async_install_and_start)

    async def async_step_start(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Start the flow of an integration somebody installed themselves."""
        return self._async_progress("start", self._async_start_integration)

    async def async_step_finish(
        self, _: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Step aside: for the integration's own flow, or with what went wrong."""
        placeholders = {
            **self._discovery_placeholders(),
            **(self._outcome_placeholders or {}),
        }
        if self._outcome == "handed_off" and self._next_flow_id is not None:
            try:
                return self.async_abort(
                    reason="handed_off",
                    description_placeholders=placeholders,
                    next_flow=(FlowType.CONFIG_FLOW, self._next_flow_id),
                )
            except UnknownFlow:
                # It ended on its own, in the short while in between.
                self._outcome = "ended_on_its_own"

        if self._outcome == "not_accepted" and (
            discovery := self.hass.data.get(DATA_DISCOVERY)
        ):
            discovery.refused.add(self._device.suggestion)

        # The words for an integration from the Marketplace say it was just
        # installed. One Home Assistant has built in was never installed.
        reason = self._outcome
        if self._entry.built_in and reason in _BUILT_IN_OUTCOMES:
            reason = f"{reason}_built_in"

        return self.async_abort(reason=reason, description_placeholders=placeholders)

    @callback
    def _async_progress(
        self, step_id: str, job: Callable[[], Coroutine[Any, Any, None]]
    ) -> ConfigFlowResult:
        """Show a progress step while a job runs, and move on once it is done."""
        if self._task is None:
            self._task = self.hass.async_create_task(job())

        if not self._task.done():
            return self.async_show_progress(
                step_id=step_id,
                progress_action=step_id,
                progress_task=self._task,
                description_placeholders=self._discovery_placeholders(),
            )

        self._task = None
        return self.async_show_progress_done(next_step_id="finish")

    async def _async_install_and_start(self) -> None:
        """Install from the Marketplace, then start the integration's own flow."""
        try:
            installed = await marketplace.async_install(
                self.hass,
                self._entry.repository,
                lambda progress: self.async_update_progress(progress / 100),
            )
        except marketplace.InstallError as err:
            self._outcome = "install_failed"
            self._outcome_placeholders = {"error": _error_text(err)}
            return
        # Whatever else goes wrong in there ends this flow with a message,
        # never with a progress bar that waits forever.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            LOGGER.exception(
                "Installing %s for discovery failed", self._entry.repository
            )
            self._outcome = "install_failed"
            self._outcome_placeholders = {"error": _error_text(err)}
            return

        if installed.restart_required:
            self._outcome = "restart_required"
            return

        await self._async_start_integration()

    async def _async_start_integration(self) -> None:
        """Start the integration's own flow, with what Spook heard last."""
        device = self._device
        discovery = self.hass.data.get(DATA_DISCOVERY)
        if discovery is not None:
            device = discovery.async_latest(device) or device

        try:
            result = await self._async_init_integration_flow(device)
        except HomeAssistantError as err:
            LOGGER.debug("The flow of %s did not start: %s", device.domain, err)
            self._outcome = "start_failed"
            self._outcome_placeholders = {"error": _error_text(err)}
            return
        # The integration's own code runs in there, code Spook did not write.
        # pylint: disable-next=broad-exception-caught
        except Exception as err:  # noqa: BLE001
            LOGGER.exception("The flow of %s failed to start", device.domain)
            self._outcome = "start_failed"
            self._outcome_placeholders = {"error": _error_text(err)}
            return

        if result["type"] is FlowResultType.ABORT:
            self._outcome = "not_accepted"
            self._outcome_placeholders = {
                "reason": await self._async_abort_reason(result)
            }
            return

        if result["type"] is FlowResultType.CREATE_ENTRY:
            self._outcome = "set_up"
            return

        self._outcome = "handed_off"
        self._next_flow_id = result["flow_id"]
        if discovery is not None:
            discovery.handed_off[device.unique_id] = result["flow_id"]

    async def _async_init_integration_flow(
        self, device: DiscoveredDevice
    ) -> ConfigFlowResult:
        """Start the integration's own flow for the device.

        Its discovery step, with what Spook heard. Or, for a device Home
        Assistant's discovery never hears, the step somebody starts by
        hand: it takes nothing Spook could hand over.
        """
        if device.handoff_source == SOURCE_USER:
            return await self.hass.config_entries.flow.async_init(
                device.domain, context={"source": SOURCE_USER}
            )

        return await self.hass.config_entries.flow.async_init(
            device.domain,
            context={
                "source": device.handoff_source,
                "discovery_key": device.handoff_discovery_key,
            },
            data=device.service_info,
        )

    async def _async_is_installed(self) -> bool:
        """Return whether the loader knows the integration by now."""
        return self._entry.domain in await async_get_custom_components(self.hass)

    async def _async_continue_installed(self) -> ConfigFlowResult:
        """Go on with an integration that is installed already."""
        if marketplace.restart_required(self.hass, self._entry.repository):
            return self.async_abort(
                reason="restart_required",
                description_placeholders=self._discovery_placeholders(),
            )
        return await self.async_step_start()

    async def _async_abort_reason(self, result: ConfigFlowResult) -> str:
        """Return why the integration's own flow stopped, in its own words."""
        reason = str(result.get("reason"))

        # Some reasons are Home Assistant's own words, not the integration's.
        domain = result.get("translation_domain") or self._device.domain
        translations = await async_get_translations(
            self.hass, self.hass.config.language, "config", {domain}
        )
        if (
            text := translations.get(f"component.{domain}.config.abort.{reason}")
        ) is None:
            return reason

        try:
            return text.format(**(result.get("description_placeholders") or {}))
        except KeyError, IndexError, ValueError:
            return text

    def _discovery_placeholders(self) -> dict[str, str]:
        """Return what the discovery steps fill in."""
        entry = self._entry
        placeholders = {
            "device": self._device.device or entry.device,
            "name": entry.name,
            "author": entry.author,
            "repository_url": help_link(entry.repository_url),
            "documentation_url": DISCOVERY_DOCUMENTATION_URL,
        }
        if entry.repository is not None:
            placeholders["marketplace_url"] = marketplace.link(entry.repository)

        info = self._device.service_info
        if isinstance(info, InfraredServiceInfo):
            placeholders["receiver"] = self._receiver_name(info.receiver)

        return placeholders

    def _receiver_name(self, entity_id: str) -> str:
        """Return the name of a receiver, the way the states show it."""
        if (state := self.hass.states.get(entity_id)) is not None:
            return state.name
        return entity_id
