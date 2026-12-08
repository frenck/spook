"""Spook - Your homie."""

from __future__ import annotations

from ....const import DOMAIN, LOGGER
from ....icons.local_icons import (
    LOCAL_ICONS_FOLDER,
    async_follow_local_icons,
    async_get_local_icons,
    meant_icon,
)
from ....repairs import AbstractSpookRepair, CouldNotLook


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds files in `spook/icons/` that cannot be an icon.

    Every SVG file in there is meant to be one, `boat.svg` as
    `my:boat`. One that is not drawn with filled paths only, is too
    big, or has a name no icon can have, shows up as an empty spot, without a
    word. One issue per file, saying why, so fixing one clears its own.
    """

    domain = DOMAIN
    repair = "spook_unusable_icon_files"
    # Looked at when Spook starts, and whenever the folder changed: the
    # reader looks at it every minute, and when a browser asks for the set.
    automatically_clean_up_issues = True

    async def async_activate(self) -> None:
        """Look again when an icon in the folder comes, goes or breaks."""
        await super().async_activate()
        self._event_subs.add(
            async_follow_local_icons(
                self.hass, self.inspect_debouncer.async_schedule_call
            )
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        try:
            found = await async_get_local_icons(self.hass)
        except OSError as err:
            msg = f"The folder {LOCAL_ICONS_FOLDER} could not be read"
            raise CouldNotLook(msg) from err

        if not found.folder_exists:
            self.async_found_nothing_to_look_at()
            return

        for file, reason in found.unusable.items():
            placeholders = {
                "file": file,
                "folder": LOCAL_ICONS_FOLDER,
                "icon": meant_icon(file),
                "reason": reason,
            }
            # Fixable: my panel cleans it up, with a look before it saves.
            self.async_create_issue(
                issue_id=file,
                is_fixable=True,
                data={"unusable_icon_file": file, **placeholders},
                translation_placeholders=placeholders,
            )
