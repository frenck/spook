"""Spook - Your homie."""

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN

from ....editor.categories import CategoriesCommand
from ....editor.session import DOCUMENT_CATEGORIES


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CategoriesCommand):
    """List automation and script categories."""

    command = DOCUMENT_CATEGORIES
    admin_only = True
    scopes = (AUTOMATION_DOMAIN, SCRIPT_DOMAIN)
