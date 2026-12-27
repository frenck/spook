"""Ask a dashboard of the same administrator for browser-only icon sets."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any, Final
from uuid import uuid4

from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from ..base.websocket import async_end_with_spook
from .local_icons import _is_path_data, _numbers

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

_TIMEOUT: Final = 2.5
_MAX_NAMES: Final = 20_000
_MAX_DRAWINGS: Final = 64
_MAX_KEYWORDS: Final = 8
_MAX_PATH: Final = 32768
_MAX_VIEWBOX: Final = 128
_VIEWBOX_SIZE: Final = 4
_MAX_KEYWORD: Final = 64
ICON_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,128}")
BUILTIN_PREFIXES = {"mdi", "hass", "hassio", "hademo", "spook", "my"}


@dataclass(slots=True, eq=False)
class _Provider:
    """One dashboard tab and the requests only it can answer."""

    connection: websocket_api.ActiveConnection
    subscription: int
    pending: dict[str, asyncio.Future[dict[str, Any]]] = field(default_factory=dict)


_PROVIDERS: HassKey[list[_Provider]] = HassKey("spook_editor_icon_providers")
_SUBSCRIPTIONS: HassKey[dict[str, set[CALLBACK_TYPE]]] = HassKey(
    "spook_editor_icon_subscriptions"
)


@callback
def async_register_provider(
    hass: HomeAssistant,
    entry: ConfigEntry,
    connection: websocket_api.ActiveConnection,
    subscription: int,
) -> None:
    """Use this tab while its dashboard is connected and Spook loaded."""
    providers = hass.data.setdefault(_PROVIDERS, [])
    provider = _Provider(connection, subscription)
    providers.append(provider)

    @callback
    def stop() -> None:
        remove_unload()
        providers.remove(provider)
        for future in provider.pending.values():
            if not future.done():
                future.set_result({})

    @callback
    def unload() -> None:
        stop()
        connection.subscriptions.pop(subscription, None)
        connection.send_message(
            websocket_api.event_message(subscription, {"not_loaded": True})
        )

    remove_unload = async_end_with_spook(hass, _SUBSCRIPTIONS, entry, unload)
    connection.subscriptions[subscription] = stop
    connection.send_result(subscription)


@callback
def async_receive_icons(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    request_id: str,
    icons: dict[str, Any],
) -> None:
    """Ignore late replies and replies from a different tab, even of this user."""
    for provider in hass.data.get(_PROVIDERS, ()):
        if provider.connection is connection and (
            future := provider.pending.get(request_id)
        ):
            if not future.done():
                future.set_result(icons)
            return


def is_custom_icon(name: str) -> bool:
    """Reserve all sets the integration can supply itself."""
    return (
        bool(ICON_NAME.fullmatch(name))
        and name.partition(":")[0].lower() not in BUILTIN_PREFIXES
    )


def _drawing(value: Any) -> bool:
    """Allow only the drawing primitives of a local icon."""
    if (
        not isinstance(value, dict)
        or "path" not in value
        or value.keys() - {"path", "secondaryPath", "viewBox"}
    ):
        return False
    if "viewBox" in value:
        box = value["viewBox"]
        if not isinstance(box, str) or len(box) > _MAX_VIEWBOX:
            return False
        numbers = _numbers(box)
        if not numbers or len(numbers) != _VIEWBOX_SIZE or min(numbers[2:]) <= 0:
            return False
    return all(
        isinstance(path, str) and len(path) <= _MAX_PATH and _is_path_data(path)
        for key, path in value.items()
        if key != "viewBox"
    )


def _validated(icons: dict[str, Any], names: list[str] | None) -> dict[str, Any]:
    """Take only the requested drawings or a bounded list of searchable names."""
    if names is not None:
        return {
            name: icons[name]
            for name in names
            if name in icons and _drawing(icons[name])
        }
    if len(icons) > _MAX_NAMES:
        return {}
    return {
        name: [
            word
            for word in words[:_MAX_KEYWORDS]
            if isinstance(word, str) and len(word) <= _MAX_KEYWORD
        ]
        for name, words in icons.items()
        if is_custom_icon(name) and isinstance(words, list)
    }


async def async_browser_icons(
    hass: HomeAssistant, user_id: str, names: list[str] | None
) -> dict[str, Any]:
    """Ask the newest available dashboard tab. No tab is a normal case."""
    if names is not None:
        names = [name for name in names[:_MAX_DRAWINGS] if is_custom_icon(name)]
        if not names:
            return {}
    for provider in reversed(hass.data.get(_PROVIDERS, ())):
        user = provider.connection.user
        if user.id == user_id and user.is_admin:
            break
    else:
        return {}

    request_id = uuid4().hex
    future = provider.pending[request_id] = hass.loop.create_future()
    try:
        provider.connection.send_message(
            websocket_api.event_message(
                provider.subscription, {"request_id": request_id, "names": names}
            )
        )
        async with asyncio.timeout(_TIMEOUT):
            icons = await future
    except TimeoutError, ConnectionError:
        return {}
    finally:
        del provider.pending[request_id]

    if not icons:
        return {}
    return await hass.async_add_executor_job(_validated, icons, names)
