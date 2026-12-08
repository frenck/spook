"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.helpers import issue_registry as ir

from ....base.websocket import AbstractSpookWebSocketCommand
from ....const import DOMAIN
from ....issues.exclusions import async_get_issue_owners
from ..rules import async_set_up_rules

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Tell what each of Spook's issues is about, to keep that thing out."""

    command = "spook/issues/owners"
    admin_only = True

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Answer with the kind and ID of what each issue is about.

        By the issue ID Home Assistant knows the issue by, and as
        `spook/exclusions/add` takes them: passing them on keeps that one
        thing out, and nothing wider. Per issue, not per rule: a template
        made in the UI is filed under its config entry, one from YAML under
        its entity.

        Only for the issues the rules filed since Home Assistant started,
        a reload of Spook included. That is
        every issue Home Assistant shows: the ones from before a restart
        stay out of sight until a look files them again. An issue of a rule
        that files one issue for everything it finds is not in the answer,
        as there is nothing to keep out.
        """
        if async_set_up_rules(hass, connection, msg) is None:
            return

        # By what the issue registry holds, not by the issues a repair
        # counts as its own: a look starts that count over and fills it as
        # it goes, while the issues from the round before are still up. And
        # an issue taken down past the repair, like by switching its rule
        # off, is not told about.
        issue_registry = ir.async_get(hass)
        owners = {
            issue_id: {"kind": owner.kind, "thing_id": owner.thing_id}
            for issue_id, owner in async_get_issue_owners(hass).items()
            if (issue := issue_registry.async_get_issue(DOMAIN, issue_id))
            and issue.active
        }
        connection.send_result(msg["id"], {"owners": owners})
