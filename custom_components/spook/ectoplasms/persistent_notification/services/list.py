"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.persistent_notification import DOMAIN

# There is no public way to read the notifications, only the websocket
# command the frontend uses. This is the same dict that command reads.
from homeassistant.components.persistent_notification.helpers import (
    _async_get_or_create_notifications,
)
from homeassistant.core import SupportsResponse

from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse


class SpookService(AbstractSpookService):
    """Persistent notification service to list the notifications.

    Since Home Assistant 2023.6 a notification is no longer a state, so an
    automation or a template cannot see it: not to count them, not to send
    them on to a phone. This lists them. Not only for admins, as every user
    sees them in the sidebar.
    """

    domain = DOMAIN
    service = "list"
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(
        self,
        call: ServiceCall,  # noqa: ARG002
    ) -> ServiceResponse:
        """Handle the service call."""
        notifications = sorted(
            _async_get_or_create_notifications(self.hass).values(),
            key=lambda notification: (
                notification["created_at"],
                notification["notification_id"],
            ),
        )

        # Built anew, so what an automation does with the response never
        # reaches the notifications Home Assistant keeps.
        return {
            "notifications": [
                {
                    "notification_id": notification["notification_id"],
                    "title": notification["title"],
                    "message": notification["message"],
                    "created_at": notification["created_at"].isoformat(),
                }
                for notification in notifications
            ]
        }
