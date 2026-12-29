"""Spook - Your homie."""

from __future__ import annotations

from datetime import datetime, timedelta
import os
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant import loader
from homeassistant.components import automation
from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.util import dt as dt_util

from ....base.settings import UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS, async_get_settings
from ....const import LOGGER
from ....happiness.lasts import async_load_lasts
from ....references.custom_integration_usage import (
    SPOOK_FOLDER,
    async_used_custom_integrations,
    marketplace_installs,
)
from ....repairs import AbstractSpookRepair, CouldNotLook

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.loader import Integration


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
    spook_folder = SPOOK_FOLDER.resolve()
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
    """Return the ID of the Marketplace repository of each install it made.

    By domain. Without the Marketplace loaded, or with one Spook cannot
    read, every integration is named by its folder instead, which is just
    as true.
    """
    return {
        domain: str(repository.data.id)
        for domain, repository in (marketplace_installs(hass) or {}).items()
    }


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
    inspect_on_setting = UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS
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

        # A YAML configuration Spook cannot read is no reason to call
        # anything unused, so the look stops there.
        if (
            used := await async_used_custom_integrations(self.hass, custom_integrations)
        ) is None:
            msg = "the YAML configuration could not be read"
            raise CouldNotLook(msg)

        marketplace = _marketplace_installs(self.hass)

        for domain, changed in change_times.items():
            self.possible_issue_ids.add(domain)

            # Asking notes the first sighting, used or not: an integration
            # used for a year and then no longer has been here for a year.
            # The time is read after that: before a sighting of just now, it
            # would be too early for a grace of no days at all.
            lasts.async_has_lasted(self.repair, domain, grace)
            now = dt_util.utcnow()
            seen = lasts.async_first_seen(self.repair, domain) or now
            if domain in used:
                continue

            installed_since = _installed_since(seen, changed)
            if now - installed_since < grace:
                continue

            self._async_create_unused_issue(
                custom_integrations[domain],
                installed_since,
                marketplace.get(domain),
            )

    def _async_create_unused_issue(
        self,
        integration: Integration,
        installed_since: datetime,
        repository_id: str | None,
    ) -> None:
        """Raise the issue for one custom integration that nothing uses."""
        domain = integration.domain
        placeholders = {
            "integration": integration.name,
            "domain": domain,
            "since": dt_util.as_local(installed_since).date().isoformat(),
        }

        # The fix flow names it from the data, and tells from the
        # repository ID which way it was installed.
        if repository_id is not None:
            placeholders["repository_id"] = repository_id
            translation_key = self.repair
        else:
            placeholders["folder"] = (
                f"custom_components/{Path(integration.file_path).name}"
            )
            translation_key = f"{self.repair}_by_hand"

        self.async_create_issue(
            issue_id=domain,
            is_fixable=True,
            translation_key=translation_key,
            data={"unused_custom_integration_domain": domain, **placeholders},
            translation_placeholders=placeholders,
        )
