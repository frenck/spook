"""Spook - Your homie."""

from __future__ import annotations

from typing import Any

from ....dashboard_resources import describe, find_duplicates, shown_name
from ..resource_repairs import AbstractSpookDashboardResourcesRepair


class SpookRepair(AbstractSpookDashboardResourcesRepair):
    """Spook repair finds the same dashboard resource listed more than once.

    Updating a custom card by adding a resource for the new version, instead
    of editing the one already there, leaves both behind. The browser fetches
    both, the card tries to register itself twice, and the second attempt
    throws. The card is then broken in a way that points at the card rather
    than at the resource list.

    Only what loads twice is reported. The browser runs a `module` once per
    exact URL, so the same `module` URL listed twice is harmless. A classic
    `js` script runs every time it is listed, so there an exact repeat counts.
    See `find_duplicates`.
    """

    repair = "lovelace_duplicate_resources"
    # By `type|target`, the key the copies of one resource share, and what
    # every issue is filed under. See `group_key`.
    excluded_by_label = "dashboard_resource"

    async def _async_inspect_resources(self, resources: Any) -> None:
        """Report every resource that is listed more than once."""
        items = list(resources.async_items() or [])
        if not items:
            self.async_found_nothing_to_look_at()

        for key, urls in find_duplicates(items).items():
            self.possible_issue_ids.add(key)
            self.async_create_issue(
                issue_id=key,
                is_fixable=True,
                data={
                    "duplicate_resource_url": key,
                    "resource": shown_name(key, urls),
                    "resources": describe(key, urls),
                    "count": str(len(urls)),
                },
                translation_placeholders={
                    "resource": shown_name(key, urls),
                    "resources": describe(key, urls),
                    "count": str(len(urls)),
                },
            )
