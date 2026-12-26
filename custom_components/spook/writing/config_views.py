"""Spook - Your homie. The editor's own views, for saving and for validating.

The automation, script and scene editors save through Home Assistant's
config views: they validate, write the file and reload. Spook's tools use
those very views, so what they save, and what they refuse, is exactly what
the editor would.

Kept apart from the writing itself, so a check of a draft validates with the
same view a save does, without pulling in what a save needs.
"""

from __future__ import annotations

from contextlib import suppress
import inspect
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.config import (
    async_validate_config_item as async_validate_automation,
)
from homeassistant.components.config.automation import EditAutomationConfigView
from homeassistant.components.config.scene import EditSceneConfigView
from homeassistant.components.config.script import EditScriptConfigView
from homeassistant.components.config.view import BaseEditConfigView
from homeassistant.components.scene import DOMAIN as SCENE_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.components.script.config import (
    async_validate_config_item as async_validate_script,
)
from homeassistant.config import (
    AUTOMATION_CONFIG_PATH,
    SCENE_CONFIG_PATH,
    SCRIPT_CONFIG_PATH,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import slugify
from homeassistant.util.hass_dict import HassKey

# Home Assistant Core 2027.1 renamed the scene editor's schema, and made it
# turn down a platform config or a list of scenes. Before, it is the scene
# platform schema itself. Can go once Spook requires Core 2027.1 or later.
try:
    from homeassistant.components.config.scene import SCENE_SCHEMA
except ImportError:
    from homeassistant.components.config.scene import (
        PLATFORM_SCHEMA as SCENE_SCHEMA,
    )

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# What a draft is checked under when it has no ID of its own yet. A valid
# ID for all three: the scripts' one turns down only a few action names.
DRAFT_KEY: Final = "draft"

_VIEWS: HassKey[dict[str, BaseEditConfigView[Any]]] = HassKey("spook_config_views")


def registered_view(hass: HomeAssistant, domain: str) -> BaseEditConfigView[Any] | None:
    """Return the view the config integration registered for this domain.

    Home Assistant keeps no reference to it but the route it serves: its
    handler is a closure over the view. Read with `inspect`, which is what
    reading a closure is for, and only taken when it is the editor's view.
    """
    if (http := getattr(hass, "http", None)) is None:
        return None

    url = f"/api/config/{domain}/config/{{config_key}}"
    for route in http.app.router.routes():
        if route.method != "POST" or route.resource is None:
            continue
        if route.resource.canonical != url:
            continue
        with suppress(TypeError):
            view = inspect.getclosurevars(route.handler).nonlocals.get("view")
            if isinstance(view, BaseEditConfigView):
                return view
    return None


def editor_view(hass: HomeAssistant, domain: str) -> BaseEditConfigView[Any]:
    """Return the editor's view for automations, scripts or scenes.

    The one the config integration registered, so its lock is shared with
    the editor. Without the config integration there is no editor to share
    it with, and a view set up the way it would be does the same work.
    """
    if (view := registered_view(hass, domain)) is not None:
        return view

    views = hass.data.setdefault(_VIEWS, {})
    if (view := views.get(domain)) is not None:
        return view

    if domain == AUTOMATION_DOMAIN:
        view = EditAutomationConfigView(
            AUTOMATION_DOMAIN,
            "config",
            AUTOMATION_CONFIG_PATH,
            cv.string,
            data_validator=async_validate_automation,
        )
    elif domain == SCRIPT_DOMAIN:
        view = EditScriptConfigView(
            SCRIPT_DOMAIN,
            "config",
            SCRIPT_CONFIG_PATH,
            cv.slug,
            data_validator=async_validate_script,
        )
    else:
        view = EditSceneConfigView(
            SCENE_DOMAIN,
            "config",
            SCENE_CONFIG_PATH,
            cv.string,
            data_schema=SCENE_SCHEMA,
        )

    views[domain] = view
    return view


def draft_key(domain: str, config: dict[str, Any]) -> str:
    """Return the ID to validate a draft under, the way a save would store it.

    A script is stored by its alias, and some IDs are not taken for one, so
    a check of a draft gives it the ID a save would. The others get a number
    when saved, which is never turned down.
    """
    if domain == SCRIPT_DOMAIN and isinstance(alias := config.get("alias"), str):
        return slugify(alias) or DRAFT_KEY
    return DRAFT_KEY


async def async_validate_config(
    hass: HomeAssistant, domain: str, key: str, config: dict[str, Any]
) -> str | None:
    """Return why Home Assistant would not take this, None if it would.

    The checks the editor's view runs before it writes anything: the very
    ones spook__save_config refuses by. Home Assistant renames some keys of
    what it validates in place, like `trigger` to `triggers`: hand in a copy
    to keep what was written.
    """
    try:
        await async_check_config(hass, domain, key, config)
    except (probatio.Invalid, HomeAssistantError) as err:
        return str(err)
    return None


async def async_check_config(
    hass: HomeAssistant, domain: str, key: str, config: dict[str, Any]
) -> None:
    """Run the editor checks, preserving structured exceptions and field paths."""
    # Older scene views accept an entire platform block in place of one scene.
    if domain == SCENE_DOMAIN and "platform" in config:
        message = "A scene draft cannot configure a platform."
        raise probatio.Invalid(message)
    view = editor_view(hass, domain)
    view.key_schema(key)
    try:
        if view.data_validator is not None:
            await view.data_validator(hass, key, config)
        elif view.data_schema is not None:
            view.data_schema(config)
    except probatio.Invalid, HomeAssistantError:
        raise
    except Exception as err:
        # Some validators trip over a value they did not expect, like a list
        # for the minutes of a time pattern. Home Assistant won't take it.
        message = "Home Assistant could not check this configuration."
        raise probatio.Invalid(message) from err
