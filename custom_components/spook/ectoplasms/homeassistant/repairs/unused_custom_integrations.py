"""Spook - Your homie."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
import os
from pathlib import Path
import sys
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant import config as conf_util, loader
from homeassistant.components import automation
from homeassistant.const import CONF_PACKAGES, EVENT_COMPONENT_LOADED
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
from homeassistant.util.yaml import Secrets

from ....const import LOGGER
from ....happiness.lasts import async_load_lasts
from ....repairs import AbstractSpookRepair, CouldNotLook
from ....settings import (
    SIGNAL_SETTINGS_CHANGED,
    UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS,
    async_get_settings,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.loader import Integration


_MARKETPLACE: Final = "marketplace"

# Spook's own folder. It links its sub integrations into `custom_components`
# whether they are used or not: they are part of Spook, not an install.
_SPOOK_FOLDER: Final = Path(__file__).parents[3]


def _change_time(folder: Path) -> float | None:
    """Return when the folder of an integration last changed, or None.

    The change time of the folder itself, as it is in `custom_components`,
    and not of what is in it. The change time and not the modification
    time: unpacking an archive or `cp -a` keeps the modification time of
    the original, so a fresh install could look weeks old. Not the files in
    it either: a folder moved in from elsewhere on the same disk keeps the
    change times its files had there. Only the folder, or the link to it,
    gets a new one. Nothing sets it back, and whatever changes the folder
    later, like a new `__pycache__` in it or other permissions, only makes
    it younger.

    None for a folder Spook cannot read.
    """
    try:
        return os.lstat(folder).st_ctime
    except OSError:
        return None


def _read_folders(
    integrations: Iterable[Integration],
) -> dict[str, float | None]:
    """Return the change time of the folder of each integration, by domain.

    This does I/O. Spook's own sub integrations are left out, and so is a
    folder that is gone.
    """
    spook_folder = _SPOOK_FOLDER.resolve()
    change_times: dict[str, float | None] = {}
    for integration in integrations:
        folder = Path(integration.file_path)
        if folder.resolve().is_relative_to(spook_folder):
            continue

        # Removed since the loader last looked, which it does again only at
        # a restart. Gone is nothing left to clean up.
        if not folder.exists():
            continue

        change_times[integration.domain] = _change_time(folder)

    return change_times


def _named_in_yaml(config: Mapping[str, Any]) -> set[str]:
    """Return every integration the YAML configuration sets up.

    As a domain of its own, like `my_integration:`, and as a platform under
    another one, like `sensor: - platform: my_integration`. Read from the
    YAML and not from what loaded: a setup that failed leaves nothing
    behind, while the integration is not unused, it is broken. Packages
    too, as written: Home Assistant leaves an integration it cannot load
    out of what it merges, and a package with a mistake in it altogether.
    """
    sections = [config]
    core = config.get(HOMEASSISTANT_DOMAIN)
    packages = core.get(CONF_PACKAGES) if isinstance(core, Mapping) else None
    if isinstance(packages, Mapping):
        sections.extend(
            package for package in packages.values() if isinstance(package, Mapping)
        )

    named: set[str] = set()
    for section in sections:
        # A key that is no domain, like one with a space at the end or one
        # that is not text, has Home Assistant drop it, or the package it
        # is in. Spook reads the rest all the same.
        domains: set[str] = set()
        for key in section:
            try:
                domains.add(cv.domain_key(key))
            except vol.Invalid:
                continue

        platforms = conf_util.extract_platform_integrations(section, domains)
        named |= domains.union(*platforms.values())

    return named


def _read_yaml_configuration(config_dir: str) -> dict[str, Any]:
    """Return the YAML configuration as written, secrets filled in.

    This does I/O. Packages are not merged: merging leaves out what Home
    Assistant cannot load, and logs it again at every look.
    """
    return conf_util.load_yaml_config_file(
        os.path.join(config_dir, conf_util.YAML_CONFIG_FILE),  # noqa: PTH118
        Secrets(Path(config_dir)),
    )


def _installed_since(seen: datetime, changed: float | None) -> datetime:
    """Return the earliest moment an integration is known to be here.

    Spook's first sighting, and the change time of its folder. Neither
    is ever before the real install, so neither is the earlier of them. A
    folder Spook cannot read leaves the sighting alone.
    """
    if changed is None:
        return seen

    return min(seen, dt_util.utc_from_timestamp(changed))


def _marketplace_installs(hass: HomeAssistant) -> dict[str, str]:
    """Return the Marketplace repository of each integration it installed.

    The ID of the repository, by domain. The way Home Assistant's own
    frontend tells one from a folder copied by hand. Without the Marketplace
    loaded, or with one Spook cannot read, every integration is named by
    its folder instead, which is just as true.
    """
    if not (entries := hass.config_entries.async_loaded_entries(_MARKETPLACE)):
        return {}

    try:
        return {
            repository.data.domain: str(repository.data.id)
            for repository in entries[0].runtime_data.repositories.list_installed
            if repository.data.category == "integration" and repository.data.domain
        }
    except AttributeError:
        LOGGER.debug("Spook could not read what the Marketplace installed")
        return {}


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds custom integrations that nothing uses.

    Installed to try, set aside, and forgotten. The code stays, and so does
    its place in every backup. Never right after an install: a custom
    integration gets a while to be put to use, a week unless somebody set
    another number of days on the Settings page of Spook's panel.
    """

    domain = "homeassistant"
    repair = "unused_custom_integrations"
    # An integration set up, or one whose last entry goes, changes what is
    # used. So does an automation or script that starts or stops using a
    # trigger or condition of one, once its reload is done: automations say
    # so with their reload event, scripts by going and coming back. Any
    # other YAML change needs a restart, which brings a look of its own.
    inspect_events = {EVENT_COMPONENT_LOADED, automation.EVENT_AUTOMATION_RELOADED}
    inspect_on_entity_added_or_removed = "script"
    inspect_config_entry_changed = True
    # Once a day: nothing that happens to an install says when its grace
    # period is over.
    inspect_interval = timedelta(days=1)
    automatically_clean_up_issues = True
    # Filed by domain, which is nothing Spook's list holds. Ignoring the
    # repair keeps one integration out, and only that one.
    excluded_by_label = None

    def _grace(self) -> timedelta:
        """Return the time to put a fresh install to use, as it is set now."""
        return timedelta(
            days=async_get_settings(self.hass).number(
                UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS
            )
        )

    async def async_activate(self) -> None:
        """Look again once the grace is set to another number of days.

        Not for another setting changing: that leaves what this finds as it
        was.
        """
        await super().async_activate()
        grace = self._grace()

        async def _async_settings_changed() -> None:
            """Look again, if the grace is what changed."""
            nonlocal grace
            if (current := self._grace()) == grace:
                return

            grace = current
            await self.inspect_debouncer.async_call()

        self._event_subs.add(
            async_dispatcher_connect(
                self.hass, SIGNAL_SETTINGS_CHANGED, _async_settings_changed
            )
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)
        grace = self._grace()

        # Empty in safe and recovery mode, where nothing custom loads at all.
        custom_integrations = await loader.async_get_custom_components(self.hass)
        change_times = await self.hass.async_add_executor_job(
            _read_folders, custom_integrations.values()
        )

        # Spook's own sighting of every install, kept over restarts. On the
        # first look after updating Spook, everything is first seen now, so
        # what is there already gets the same grace as a fresh install. What
        # the loader no longer knows is forgotten, and installed again it
        # gets its grace again. Not what is only gone from disk for now: an
        # update moves the old folder aside before it writes the new one,
        # and forgetting it then would start the grace over.
        lasts = await async_load_lasts(self.hass)
        lasts.async_forget_all_but(self.repair, custom_integrations)

        if not change_times:
            self.async_found_nothing_to_look_at()
            return

        used = await self._async_used(custom_integrations)
        marketplace = _marketplace_installs(self.hass)

        now = dt_util.utcnow()
        for domain, changed in change_times.items():
            self.possible_issue_ids.add(domain)

            # Asking notes the first sighting, used or not: an integration
            # used for a year and then no longer has been here for a year.
            lasts.async_has_lasted(self.repair, domain, grace)
            seen = lasts.async_first_seen(self.repair, domain) or now
            if domain in used:
                continue

            installed_since = _installed_since(seen, changed)
            if now - installed_since < grace:
                continue

            integration = custom_integrations[domain]
            placeholders = {
                "integration": integration.name,
                "domain": domain,
                "since": dt_util.as_local(installed_since).date().isoformat(),
            }
            if (repository_id := marketplace.get(domain)) is not None:
                self.async_create_issue(
                    issue_id=domain,
                    translation_placeholders={
                        **placeholders,
                        "repository_id": repository_id,
                    },
                )
                continue

            self.async_create_issue(
                issue_id=domain,
                translation_key=f"{self.repair}_by_hand",
                translation_placeholders={
                    **placeholders,
                    "folder": f"custom_components/{Path(integration.file_path).name}",
                },
            )

    async def _async_used(
        self, custom_integrations: Mapping[str, Integration]
    ) -> set[str]:
        """Return every integration something uses.

        What has a config entry that is not ignored, a disabled one too.
        What is loaded, or set up from YAML. What has its code imported: set
        up as a platform, or only used for a trigger or condition, which
        Home Assistant imports without setting the integration up. And
        whatever one of those names as a dependency or an after dependency. A YAML
        configuration Spook cannot read is no reason to call anything
        unused, so the look stops there.
        """
        hass = self.hass
        try:
            config = await hass.async_add_executor_job(
                _read_yaml_configuration, hass.config.config_dir
            )
        except (HomeAssistantError, OSError) as error:
            msg = "the YAML configuration could not be read"
            raise CouldNotLook(msg) from error

        # Built-in integrations count too: what they name as a dependency
        # can be a custom integration that takes the place of a built-in
        # one. Whatever has a config entry, is loaded, or is set up in YAML,
        # also when that did not work out.
        used = _named_in_yaml(config)
        used.update(hass.config_entries.async_domains(include_disabled=True))
        used.update(domain for domain in hass.config.components if "." not in domain)
        used.update(
            domain
            for domain, integration in custom_integrations.items()
            if integration.pkg_path in sys.modules
        )

        # Through dependencies, until nothing new turns up. A name the
        # loader does not know leads nowhere.
        needing = set(used)
        while needing:
            integrations = await loader.async_get_integrations(hass, needing)
            needing = set()
            for integration in integrations.values():
                if not isinstance(integration, loader.Integration):
                    continue

                needed = {*integration.dependencies, *integration.after_dependencies}
                needing |= needed - used
                used |= needed

        return used
