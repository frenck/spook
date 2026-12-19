"""Spook - Your homie."""

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN

from ....editor.categories import CategoriesCommand
from ....editor.session import AUTOMATION_CATEGORIES


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CategoriesCommand):
    """Serve editors that only understand automation categories."""

    command = AUTOMATION_CATEGORIES
    admin_only = True
    scopes = (AUTOMATION_DOMAIN,)
