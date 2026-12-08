"""Spook - Your homie. Dashboards referencing what Home Assistant does not know."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING, Any

from homeassistant.components.lovelace import DOMAIN

from ...base.configuration_cache import reading_dashboard
from ...const import LOGGER
from ...repairs import AbstractSpookRepair
from .dashboards import async_dashboard_configs, has_strategy_options, has_views

if TYPE_CHECKING:
    from homeassistant.components.lovelace.dashboard import (
        LovelaceStorage,
        LovelaceYAML,
    )


class AbstractSpookLovelaceReferencesRepair(AbstractSpookRepair, ABC):
    """Base for repairs about dashboards referencing something unknown.

    One issue per dashboard, filed under its URL path, listing what it
    references that Home Assistant does not know. Its edit link opens the
    first view holding one of those.
    """

    domain = DOMAIN
    inspect_config_entry_changed = True
    automatically_clean_up_issues = True
    # By the URL path every issue is filed under. Home Assistant never
    # changes that of a dashboard, so the exclusion stays with it.
    excluded_by_label = "dashboard"

    #: Translation placeholder holding the unknown references.
    reference_label: str

    #: Whether the options of a dashboard run by a strategy are read too.
    reads_strategy_options: bool = True

    _dashboards: dict[str | None, LovelaceStorage | LovelaceYAML]

    @abstractmethod
    def _extract_references(self, node: Any) -> set[str]:
        """Return the references in a view, or in the options of a strategy."""

    @abstractmethod
    def _known_references(self) -> set[str]:
        """Return what Home Assistant knows, asked once per inspection."""

    @abstractmethod
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the references of a dashboard to report."""

    async def _async_describe(self, unknown_references: set[str]) -> str:
        """Return the issue's list of unknown references."""
        return "\n".join(f"- `{reference}`" for reference in sorted(unknown_references))

    def _first_view_path(
        self,
        config: Any,  # noqa: ARG002 # pylint: disable=unused-argument
        references_by_view_path: dict[str, int | str],
        unknown_references: set[str],
    ) -> int | str:
        """Return the path of the first view holding something reported."""
        return next(
            (
                view_path
                for reference, view_path in references_by_view_path.items()
                if reference in unknown_references
            ),
            0,
        )

    async def async_activate(self) -> None:
        """Handle the activating a repair."""
        self._dashboards = self.hass.data["lovelace"].dashboards
        await super().async_activate()

    async def async_inspect(self) -> None:
        """Trigger a inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        known_references = self._known_references()

        # Whether any dashboard had anything of its own to read.
        anything_to_look_at = False
        unreadable: set[str] = set()

        async for dashboard, url_path, config in async_dashboard_configs(
            self._dashboards, unreadable=unreadable
        ):
            if config is None:
                continue

            if has_views(config) or (
                self.reads_strategy_options and has_strategy_options(config)
            ):
                anything_to_look_at = True

            with reading_dashboard(dashboard):
                references_by_view_path = self._references_by_view_path(config)
                unknown_references = self._unknown_references(
                    set(references_by_view_path), known_references, config
                )
                if not unknown_references:
                    continue
                first_view_path = self._first_view_path(
                    config, references_by_view_path, unknown_references
                )

            title = "Overview"
            if dashboard.config:
                title = dashboard.config.get("title", url_path)

            self.async_create_issue(
                issue_id=url_path,
                references=unknown_references,
                translation_placeholders={
                    self.reference_label: await self._async_describe(
                        unknown_references
                    ),
                    "dashboard": title,
                    "edit": f"/{url_path}/{first_view_path}?edit=1",
                },
            )
            LOGGER.debug(
                "Spook found unknown %s in dashboard %s and created an issue "
                "for it; %s: %s",
                self.reference_label,
                title,
                self.reference_label.capitalize(),
                ", ".join(sorted(unknown_references)),
            )

        if not anything_to_look_at and not unreadable:
            self.async_found_nothing_to_look_at()

    def _references_by_view_path(self, config: Any) -> dict[str, int | str]:
        """Return the references of a dashboard, keyed to the first view path."""
        references: dict[str, int | str] = {}
        if isinstance(config, dict) and (views := config.get("views")):
            for view_index, view in enumerate(views):
                if not isinstance(view, dict):
                    continue
                view_path: int | str = view.get("path") or view_index
                for reference in self._extract_references(view):
                    references.setdefault(reference, view_path)

        # A dashboard run by a strategy, like the areas dashboard, has no views
        # stored at all: only the strategy and its options. The views it makes
        # are opened from the first one.
        if (
            self.reads_strategy_options
            and isinstance(config, dict)
            and isinstance(strategy := config.get("strategy"), dict)
        ):
            for reference in self._extract_references(strategy):
                references.setdefault(reference, 0)

        return references
