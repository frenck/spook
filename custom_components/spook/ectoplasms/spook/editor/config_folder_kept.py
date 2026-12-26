"""Files that were just deleted, for when their replacement does not arrive.

VS Code replaces a file by deleting it and then sending the new one. When that
one is stopped, or the connection drops, somebody would have neither. So a
deleted file only gets another name at first, and the answer to the delete says
which. Whatever replaces it sends that name along and takes it over. Nothing else
does, not even when it goes to the same place.

At the end the name goes back to the old file, unless the new one has it. When
another file has that name by then, both stay: the old one under the name it got
when it was deleted, for everybody to see. When nothing replaces it, the old file
is gone for good a little later.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from functools import partial
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import callback
from homeassistant.helpers.event import async_call_later
from homeassistant.util.hass_dict import HassKey

from ....writing.config_folder import FolderRefusedError, is_folder
from ....writing.config_folder_deleting import let_go, put_back
from .config_folder import databases_of, open_home

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Callable

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ....writing.config_folder import Why
    from ....writing.config_folder_deleting import Kept

_LOGGER = logging.getLogger(__name__)

# How long something else can take to get there, in seconds. VS Code reads the new file
# first, and a dropped connection has to come back.
KEEP_FOR: Final = 120
# How many are kept for the whole home. Each holds on to its folder, and all of
# Home Assistant shares the number of those it can have. VS Code replaces about
# twenty files at a time.
MAX_KEPT: Final = 64


@dataclass(slots=True)
class _Held:
    """Something deleted, until it is back or gone for good."""

    file: Kept
    #: What stops its clock. Nothing any more once something took it over.
    listeners: tuple[CALLBACK_TYPE, ...]
    #: Whether the answer with its name arrived. Without that it comes back.
    received: bool
    over: asyncio.Event = field(default_factory=asyncio.Event)


# By the name each got when it was deleted, the oldest first.
_HELD: HassKey[dict[str, _Held]] = HassKey("spook_config_folder_held")


async def async_keep(hass: HomeAssistant, file: Kept) -> None:
    """Keep something deleted for a while, and let go of what makes room for it.

    A folder is not coming back, but part of it could not be cleared. That is
    tried once more. After that a later write does.
    """
    held = hass.data.setdefault(_HELD, {})
    waiting = [name for name, one in held.items() if one.listeners]

    @callback
    def over(_: Any) -> None:
        """Nobody sent another file."""
        _async_time_is_up(hass, file.temporary)

    listeners = (
        async_call_later(hass, KEEP_FOR, over),
        hass.bus.async_listen(EVENT_HOMEASSISTANT_STOP, over),
    )
    held[file.temporary] = _Held(file, listeners, received=is_folder(file.info))
    for name in waiting[: -MAX_KEPT + 1]:
        await _async_time_is_up(hass, name)


@callback
def _async_time_is_up(hass: HomeAssistant, name: str) -> asyncio.Future[None]:
    """Clear it, unless nobody heard that it was deleted. Then it comes back."""
    held = hass.data[_HELD].get(name)
    finish = async_let_go if held is not None and held.received else async_put_back
    return finish(hass, async_take_kept(hass, name))


@callback
def async_received(hass: HomeAssistant, name: str) -> None:
    """Remember that whoever deleted this knows so, and can ask for it."""
    if held := hass.data.get(_HELD, {}).get(name):
        held.received = True


@callback
def async_take_kept(hass: HomeAssistant, name: str | None) -> Kept | None:
    """Hand over the file with this name, to one who finishes with it."""
    held = hass.data.get(_HELD, {}).get(name or "")
    if held is None or not held.listeners:
        return None

    for stop in held.listeners:
        stop()
    held.listeners = ()
    return held.file


async def async_restore(hass: HomeAssistant, name: str) -> None:
    """Give back a deleted file, or wait for what took it over already."""
    if held := hass.data.get(_HELD, {}).get(name):
        if file := async_take_kept(hass, name):
            async_put_back(hass, file)
        await held.over.wait()


@asynccontextmanager
async def replacing(
    hass: HomeAssistant, name: str | None
) -> AsyncIterator[Kept | None]:
    """Take the place of the deleted file with this name.

    Only when the new one really took the name of the old one, that is the end
    of the old one. In every other case nobody said yes to losing it: the folder
    can have moved, with the old file in it.
    """
    file = async_take_kept(hass, name)
    try:
        yield file
    finally:
        if file is not None:
            await async_put_back(hass, file)


@callback
def async_let_go(hass: HomeAssistant, file: Kept | None) -> asyncio.Future[None]:
    """Take something deleted away for good."""
    root = Path(hass.config.config_dir)
    return _async_tidy(hass, file, partial(_let_go, root, databases_of(hass)))


@callback
def async_put_back(
    hass: HomeAssistant, file: Kept | None, first: Callable[[], None] | None = None
) -> asyncio.Future[None]:
    """Give a deleted file its name again. Who answers VS Code waits for it.

    Also when access went in the meantime: that is often why the new file did
    not arrive. What has to go `first` can be what makes room for it.
    """
    return _async_tidy(hass, file, put_back, first)


@callback
def _async_tidy(
    hass: HomeAssistant,
    file: Kept | None,
    job: Callable[[Kept], None],
    first: Callable[[], None] | None = None,
) -> asyncio.Future[None]:
    """Finish with a deleted file, also when nobody waits for that any more."""

    def tidy() -> None:
        """Do it, and let go of its folder."""
        if first is not None:
            with suppress(OSError):
                first()
        if file is None:
            return

        try:
            job(file)
        except OSError, FolderRefusedError:
            # Without the path. It can be about something private.
            _LOGGER.debug("Could not tidy up after a deleted file")
        finally:
            file.close()

    @callback
    def over(_: Any) -> None:
        """Tell who waits for it."""
        hass.data[_HELD].pop(file.temporary).over.set()

    done = hass.async_add_executor_job(tidy)
    if file is not None:
        done.add_done_callback(over)
    return asyncio.shield(done)


def _let_go(root: Path, databases: list[tuple[str | None, Why]], file: Kept) -> None:
    """Clear it, and stay out of what is closed."""
    with open_home(root, databases) as folder:
        let_go(folder, file)
