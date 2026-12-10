"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ..retained import (
    DEFAULT_WAIT,
    MAX_WAIT,
    MQTT_DOMAIN,
    async_clear_retained,
    valid_topic_filter,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find the retained MQTT messages under topic filters, and clear them."""

    domain = MQTT_DOMAIN
    name = "spook__mqtt_clear_retained"
    group = ToolGroup.TROUBLESHOOTING
    icon = "mdi:pin-off-outline"
    title = "Clear retained MQTT messages"
    description = (
        "Find the topics on the MQTT broker that hold a retained message, "
        "under one or more topic filters like zigbee2mqtt/old_sensor/# or "
        "homeassistant/sensor/rtl_433/#, and clear them, like the "
        "mqtt.clear_retained action. "
        "Use it when removed MQTT, Zigbee2MQTT or Tasmota devices or "
        "entities keep coming back after a restart, or to clean up old "
        "topics on the broker, like Mosquitto. "
        "Retained messages outlive what "
        "published them: a removed device or integration leaves them on the "
        "broker, and MQTT discovery brings its devices back. Clearing a "
        "discovery topic removes that entity or device from Home Assistant, "
        "and a device that is still around publishes its messages again. "
        "Lists only by default (dry_run true): show the person what was "
        "found, and call again with dry_run false only once they agree. "
        "Refused: a filter of only wildcards, like # or +/#, one that covers "
        "all of MQTT discovery, like homeassistant/#, and the broker's "
        "own topics, starting with $. A broad filter on a bridge, like "
        "zigbee2mqtt/#, also clears its bridge/state: aim at one device. "
        "Home Assistant's own birth and will topics are never cleared. "
        "After clearing, it checks the broker again: a topic that still "
        "holds its message is in not_cleared, and the call fails."
    )
    # Clearing deletes what the broker kept, for good: discovery config,
    # last states. Doing it twice finds nothing the second time.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "topics",
                description=(
                    "MQTT topic filters, with + and # as wildcards, at most "
                    f"{DEFAULT_LIMIT}. Each needs a level of its own."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=DEFAULT_LIMIT)),
            probatio.Optional(
                "dry_run",
                description=(
                    "True to only list what would be cleared. False clears "
                    "it, for good."
                ),
                default=True,
            ): bool,
            probatio.Optional(
                "wait_seconds",
                description=(
                    "How long to listen for retained messages after the "
                    "broker confirmed the subscription, in seconds. The "
                    "default is enough unless the broker is slow or far away."
                ),
                default=DEFAULT_WAIT.total_seconds(),
            ): probatio.All(
                probatio.Coerce(float),
                probatio.Range(min=0, min_included=False, max=MAX_WAIT.total_seconds()),
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Find, and clear unless it is a dry run, with the action's checks."""
        try:
            topic_filters = [valid_topic_filter(topic) for topic in args["topics"]]
        except probatio.Invalid as err:
            return error(f"Not a valid MQTT topic filter: {err}")

        try:
            retained = await async_clear_retained(
                hass,
                topic_filters,
                wait=timedelta(seconds=args["wait_seconds"]),
                dry_run=args["dry_run"],
            )
        except HomeAssistantError as err:
            return error(str(err))

        if retained.not_cleared:
            note = (
                f"{len(retained.not_cleared)} of {len(retained.topics)} topics "
                "still hold a retained message after clearing, in not_cleared. "
                "The broker may not let Home Assistant's MQTT user publish "
                "there, or a device published them again."
            )
        elif retained.cleared:
            note = (
                f"Cleared the retained messages of {len(retained.topics)} "
                "topics, and checked the broker no longer holds them."
            )
        else:
            note = (
                f"Dry run: {len(retained.topics)} topics hold a retained "
                "message, and nothing was cleared. Clearing them takes "
                "another call with dry_run false, once the person agrees."
            )
        if retained.skipped:
            note += (
                " Home Assistant's own birth and will topics are in skipped, "
                "and are never cleared."
            )

        return ToolResult(
            data={
                "cleared": retained.cleared,
                "count": len(retained.topics),
                "topics": retained.topics[:MAX_LIMIT],
                "more_topics": max(0, len(retained.topics) - MAX_LIMIT),
                "skipped": retained.skipped,
                "not_cleared": retained.not_cleared[:MAX_LIMIT],
                "note": note,
            },
            error=bool(retained.not_cleared),
        )
