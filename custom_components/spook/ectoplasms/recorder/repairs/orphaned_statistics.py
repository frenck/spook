"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta

from homeassistant.const import EVENT_COMPONENT_LOADED
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import DATA_INSTANCE

from ....const import LOGGER
from ....issues.dismissals import async_get_dismissals
from ....recorder_database.questions import RecorderDidNotAnswer, recorder_can_answer
from ....recorder_database.statistics_sources import (
    async_settled_orphaned_statistic_ids,
    async_statistics_still_settling,
)
from ....repairs import AbstractSpookRepair, CouldNotLook


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds long-term statistics without a matching entity.

    Removing a sensor leaves its recorded statistics behind; Home
    Assistant keeps them but never points them out. This surfaces them so
    they can be cleaned up on the Settings > Tools > Statistics page, which
    is the only place Home Assistant offers to do it: `clear_statistics` is
    a websocket command that page calls, and not an action anybody can reach
    from the Actions tool. That page was called Developer Tools and sat in
    the sidebar until Home Assistant moved it in 2026.
    """

    domain = "recorder"
    repair = "orphaned_statistics"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }

    # A statistic has to keep looking abandoned to be reported, so something
    # has to come back and look again. Nothing fires an event when a sensor
    # finally turns up, and on a quiet system the next registry change can be
    # days away, which would leave a first sighting waiting that long for its
    # second.
    inspect_interval = timedelta(minutes=5)

    automatically_clean_up_issues = True

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        if DATA_INSTANCE not in self.hass.data:
            return  # Recorder is not set up.

        if not recorder_can_answer(self.hass):
            # There, but busy migrating its database. A question asked now
            # may not be answered until that is done, and holds up the other
            # repairs while it waits. What is up may well still be true, and
            # a clean round would take it down.
            msg = "The recorder is migrating its database"
            raise CouldNotLook(msg)

        LOGGER.debug("Spook is inspecting: %s", self.repair)

        try:
            settled = await async_settled_orphaned_statistic_ids(self.hass)
        except RecorderDidNotAnswer as reason:
            # Not knowing is not the same as nothing being abandoned, and a
            # clean round would take down what is up.
            raise CouldNotLook(str(reason)) from reason

        if not settled and async_statistics_still_settling(self.hass):
            # Right after a start everything is still being waited on, so
            # nothing is settled yet. That is not the same as everything
            # being fine, and clearing what is up now would only put it back
            # a quarter of an hour later. Leave it until it is known.
            msg = "The statistics are still settling after a start"
            raise CouldNotLook(msg)

        # Reported apart: what is new on an issue of its own, and what
        # somebody already said to keep on another that is ignored from the
        # start. One statistic turning up should not bring back the couple of
        # hundred somebody already decided about. #1699, #1702.
        kept = async_get_dismissals(self.hass).async_dismissed(self.repair, self.repair)
        for orphaned in (settled - kept, settled & kept):
            if orphaned:
                self._async_report(sorted(orphaned))

    def _async_report(self, orphaned: list[str]) -> None:
        """Raise an issue listing these statistics."""
        self.async_create_issue(
            issue_id=self.repair,
            references=orphaned,
            is_fixable=True,
            # Handed to the fix so it knows what was offered. It looks again
            # before clearing anything and keeps the two answers in common,
            # so nothing goes that somebody was not shown and nothing goes
            # that has since come back.
            data={"orphaned_statistic_ids": ",".join(orphaned)},
            translation_placeholders={
                "statistics": "\n".join(
                    f"- `{statistic_id}`" for statistic_id in orphaned
                ),
            },
        )
