"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    EVENT_COMPONENT_LOADED,
    EVENT_CORE_CONFIG_UPDATE,
    EVENT_STATE_CHANGED,
)
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    category_registry as cr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from ....base.customize_reloads import async_follow_customize_reloads
from ....const import LOGGER
from ....icons.checking import async_require_mdi_icons, async_suggest
from ....icons.local_icons import async_follow_local_icons
from ....icons.usage import (
    HELPER_DOMAINS,
    ZONE_DOMAIN,
    IconSetting,
    helpers_and_zones,
    icons_in_settings,
)
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import Event

    from ....icons.checking import MdiIcons

# Said of a zone's or helper's own icon when its entity settings hold one too.
_COVERED = " itself, covered by the icon in its entity settings"


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds icons in settings that the frontend does not have.

    An `mdi:` icon that is not in the Material Design Icons set is drawn as
    an empty spot, without a word. The settings that can hold one are looked
    at together and reported in one issue, each line saying where: an entity,
    a helper, a zone, an area, a floor, a label, a category or `customize:`.
    """

    domain = "homeassistant"
    repair = "unknown_icons"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_CORE_CONFIG_UPDATE,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
        lr.EVENT_LABEL_REGISTRY_UPDATED,
        cr.EVENT_CATEGORY_REGISTRY_UPDATED,
    }
    inspect_entity_registry_fields = frozenset({"icon"})
    inspect_interval = LOOK_AT_LEAST_DAILY
    inspect_on_reload = True
    automatically_clean_up_issues = True

    async def async_activate(self) -> None:
        """Look again when a helper or zone gets another icon.

        Changing one in the UI, or reloading its YAML, changes the entity and
        nothing else: no registry hears about it.
        """
        await super().async_activate()

        domains = HELPER_DOMAINS | {ZONE_DOMAIN}

        @callback
        def _icon_changed(event_data: Mapping[str, Any]) -> bool:
            """Return whether a helper or zone came, went or changed its icon."""
            if event_data["entity_id"].partition(".")[0] not in domains:
                return False

            old_state = event_data.get("old_state")
            new_state = event_data.get("new_state")
            if old_state is None or new_state is None:
                return True

            return old_state.attributes.get("icon") != new_state.attributes.get("icon")

        @callback
        def _look_again(_: Event) -> None:
            self.inspect_debouncer.async_schedule_call()

        self._event_subs.add(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED, _look_again, event_filter=_icon_changed
            )
        )

        # An icon can come from `customize:` too, and reading that again
        # changes no entity until it writes its state.
        self._event_subs.add(
            async_follow_customize_reloads(
                self.hass, self.inspect_debouncer.async_schedule_call
            )
        )

        # A `my:` icon is known by its file, and nothing announces
        # one that came, went or broke.
        self._event_subs.add(
            async_follow_local_icons(
                self.hass, self.inspect_debouncer.async_schedule_call
            )
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        icons = await async_require_mdi_icons(self.hass)

        # In the order they are read, so each kind of setting stays together.
        found = [
            (_where(setting), setting.icon)
            for setting in icons_in_settings(self.hass)
            if icons.unknown_name(setting.icon) is not None
        ]
        if not found:
            return

        await async_suggest(self.hass, icons, (icon for _, icon in found))

        self.async_create_issue(
            issue_id=self.repair,
            # Without the note on a covered icon: an icon picked or cleared
            # in the entity settings changes what the line says, not what
            # was found or where, and somebody who ignored it keeps it so.
            references=[f"{icon} {where}" for where, icon in found],
            translation_placeholders={
                "icons": _lines(icons, found, self._covered()),
                "version": icons.version,
            },
        )

    def _covered(self) -> set[str]:
        """Return where a helper's or zone's own icon sits under another one.

        An icon picked in the entity settings is shown in place of the
        helper's or zone's own nearly everywhere, but the own one stays where
        it is: the list of zones in the settings still draws it. Picking
        another in the entity settings looks like the fix and changes nothing
        about it, so the line of such a finding says which is which. #2058.
        """
        covered = set()
        for kind, entity in helpers_and_zones(self.hass):
            entry = self.entity_registry.async_get(entity.entity_id)
            if entry is not None and entry.icon:
                covered.add(f"on the {kind} `{entity.entity_id}`")
        return covered


def _where(setting: IconSetting) -> str:
    """Return how a finding says where an icon was set."""
    match setting.kind:
        case "entity":
            return f"on the entity `{setting.id}`"
        case "helper" | "zone":
            return f"on the {setting.kind} `{setting.id}`"
        case "category":
            return f"on the category {setting.name} ({setting.scope})"
        case "customize" | "customize_domain":
            return f"in `{setting.kind}:` for `{setting.id}`"
        case _:
            return f"on the {setting.kind} {setting.name}"


def _lines(icons: MdiIcons, found: list[tuple[str, str]], covered: set[str]) -> str:
    """Return the findings as a list, each with where it was set."""
    return "\n".join(
        f"- {icons.describe(icon)} {where}{_COVERED if where in covered else ''}"
        for where, icon in found
    )
