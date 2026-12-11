"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from homeassistant.components import automation, blueprint
from homeassistant.components.automation import automations_with_blueprint
from homeassistant.components.script import scripts_with_blueprint
from homeassistant.util import dt as dt_util

from ....base.settings import TIDINESS_GRACE_DAYS, async_get_settings
from ....const import LOGGER
from ....repairs import AbstractSpookRepair
from ...blueprint.examples import is_home_assistants_own

if TYPE_CHECKING:
    from pathlib import Path


def _file_mtime(path: Path) -> float | None:
    """Return the file's modification time, or None if it cannot be read."""
    try:
        return path.stat().st_mtime
    except OSError:
        return None


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds blueprints that no automation or script uses.

    Blueprints pile up after you try one out and move on. A blueprint with
    zero consumers is dead weight. Surfaced as tidiness, with a fix flow to
    remove it. A blueprint whose file was added or changed within the grace
    period is left alone, so importing one to use in a moment does not
    trigger an instant repair. The examples that come with Home Assistant
    are left alone too.
    """

    domain = "homeassistant"
    repair = "unused_blueprints"
    # An automation or script that starts or stops using a blueprint says
    # so once its reload is done: automations with their reload event,
    # scripts by going and coming back.
    inspect_events = {
        automation.EVENT_AUTOMATION_RELOADED,
    }
    inspect_on_entity_added_or_removed = "script"
    inspect_interval = timedelta(days=1)
    automatically_clean_up_issues = True
    # Time to finish setting it up, a day unless set on the Settings page.
    inspect_on_setting = TIDINESS_GRACE_DAYS
    # By `domain:path`, like `automation:motion_light.yaml`, what every
    # issue is filed under. A blueprint moved to another path is another
    # blueprint to Home Assistant, and to the list.
    excluded_by_label = "blueprint"

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        domain_blueprints: dict[str, blueprint.DomainBlueprints] = self.hass.data.get(
            blueprint.DOMAIN, {}
        )
        grace = timedelta(
            days=async_get_settings(self.hass).number(TIDINESS_GRACE_DAYS)
        )
        cutoff = (dt_util.utcnow() - grace).timestamp()
        for domain, domain_blueprint in domain_blueprints.items():
            # Only automations and scripts consume blueprints. A domain Spook
            # cannot check is skipped, so it never guesses a blueprint unused.
            if domain == "automation":
                consumers = automations_with_blueprint
            elif domain == "script":
                consumers = scripts_with_blueprint
            else:
                continue

            for path, item in (await domain_blueprint.async_get_blueprints()).items():
                issue_id = f"{domain}:{path}"
                self.possible_issue_ids.add(issue_id)

                # The examples Home Assistant comes with are not leftovers of
                # somebody trying a blueprint out: nobody imported them.
                if is_home_assistants_own(path):
                    continue

                if not isinstance(item, blueprint.Blueprint):
                    # Failed to load or missing; not a usage question.
                    continue
                if consumers(self.hass, path):
                    continue

                mtime = await self.hass.async_add_executor_job(
                    _file_mtime, domain_blueprint.blueprint_folder / path
                )
                if mtime is None or mtime > cutoff:
                    # File gone, or added/changed recently; give it time.
                    continue

                self.async_create_issue(
                    issue_id=issue_id,
                    is_fixable=True,
                    data={
                        "unused_blueprint_domain": domain,
                        "unused_blueprint_path": path,
                        "blueprint": item.name,
                    },
                    translation_placeholders={
                        "blueprint": item.name,
                        "domain": domain,
                    },
                )
