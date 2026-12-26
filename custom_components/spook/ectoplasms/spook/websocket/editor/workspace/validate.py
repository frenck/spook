"""Check an editor draft against its home's validators without writing it."""

from __future__ import annotations

from copy import deepcopy
from itertools import islice
from typing import TYPE_CHECKING, Any, Final, Literal, override

import probatio
import voluptuous as vol

from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.validation_errors import (
    iter_validation_errors,
    validation_error_as_dict,
)

from ......base.websocket import AbstractSpookWebSocketCommand
from ......dashboards.lifecycle import check_config
from ......dry_run.devices import async_not_loaded
from ......writing.config_views import async_check_config, draft_key
from ......writing.editor_lint import editor_lint
from ....editor.capabilities import VALIDATE
from ....editor.session import editor_request

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

_MAX_ISSUES: Final = 100
_MAX_DEPTH: Final = 64
_SCENE_WRAPPER: Final = ["states", 0]
_DASHBOARD_PATHS: Final = {
    "lovelace_config_strategy_without_type": ["strategy", "type"],
    "lovelace_config_views_not_a_list": ["views"],
    "lovelace_config_views_beside_strategy": ["views"],
}


def _error(message: str, path: list[str | int]) -> dict[str, Any]:
    """Distinguish save validation failures from non-blocking lint."""
    return {
        "message": message,
        "path": path,
        "severity": "error",
        "code": "invalid_config",
    }


def _errors(
    error: probatio.Invalid | HomeAssistantError, config: dict[str, Any]
) -> Iterator[dict[str, Any]]:
    """Use Home Assistant's paths and secret redaction, omitting raw values."""
    for info in iter_validation_errors(error):
        item = validation_error_as_dict(info)
        path = item["path"]
        # Home Assistant wraps a single scene in a list of states before it
        # checks it. The draft has no such list.
        if path[:2] == _SCENE_WRAPPER and "states" not in config:
            path = path[2:]
        yield _error(item["message"], path)


async def _issues(
    hass: HomeAssistant,
    kind: Literal["automation", "script", "dashboard", "scene"],
    key: str,
    config: dict[str, Any],
) -> list[dict[str, Any]]:
    """Use the same checks as a managed save, leaving the original intact for lint."""
    if kind == "dashboard":
        try:
            check_config(config)
        except ServiceValidationError as err:
            return [
                _error(str(err), _DASHBOARD_PATHS.get(err.translation_key or "", []))
            ]
    else:
        if "id" in config:
            return [
                _error(
                    "Spook keeps the stored ID separately. Remove the top-level id.",
                    ["id"],
                )
            ]
        try:
            await async_check_config(hass, kind, key, deepcopy(config))
        except (probatio.Invalid, HomeAssistantError) as err:
            return list(islice(_errors(err, config), _MAX_ISSUES + 1))
    if kind == "scene":
        return []
    return editor_lint(hass, kind, config)


# pylint: disable=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Report localized errors for an administrator's negotiated editor session."""

    command = VALIDATE
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(("automation", "script", "dashboard", "scene")),
        # Left out for a new draft, which has no ID until it is saved.
        vol.Optional("key"): vol.All(str, vol.Length(min=1)),
        vol.Required("config"): dict,
        # The integrations somebody said Home Assistant may install something
        # for, by the domains of the answer that asked. A check that comes by
        # itself names none, and changes nothing.
        vol.Optional("check_devices", default=list): [str],
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Recheck the session after Home Assistant has finished validating."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            kind, config = msg["kind"], msg["config"]
            if kind in ("automation", "script"):
                asks = await async_not_loaded(hass, kind, config)
                check()
                domains = {integration.domain for integration in asks}
                if not domains.issubset(msg["check_devices"]):
                    needed = [
                        {"domain": integration.domain, "name": integration.name}
                        for integration in asks
                    ]
                    connection.send_result(msg["id"], {"not_loaded": needed})
                    return

            key = msg.get("key") or draft_key(kind, config)
            issues = await _issues(hass, kind, key, config)
            check()
            result = [
                {
                    **issue,
                    "message": issue["message"][:512].strip()
                    or "Invalid configuration.",
                    "path": issue["path"] if len(issue["path"]) <= _MAX_DEPTH else [],
                }
                for issue in issues[:_MAX_ISSUES]
            ]
            connection.send_result(
                msg["id"], {"issues": result, "truncated": len(issues) > _MAX_ISSUES}
            )
