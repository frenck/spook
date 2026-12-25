"""Spook - Your homie."""

import voluptuous as vol

from ......dashboards.editor import DASHBOARDS
from ....editor.capabilities import OPEN_DASHBOARD
from ....editor.documents import OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed dashboard."""

    command = OPEN_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
    identifier = "url_path"
    schema = {vol.Required(identifier): vol.All(str, vol.Length(min=1))}
