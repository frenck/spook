"""Files that were just deleted, for when their replacement does not arrive.

VS Code replaces a file by deleting it and then sending the new one. When that
one is stopped, or the connection drops, somebody would have neither. So a
deleted file only loses its name at first. Whatever goes to the same place next
takes it over, and at the end the name goes back to the old file, unless the
new one has it. When nothing goes there, the old file is gone for good a little
later.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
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
class _Waiting:
    """Something deleted, until its place is taken or its time is up."""

    file: Kept
    stop: CALLBACK_TYPE


# By who deleted it and where it was, the oldest first.
_KEPT: HassKey[dict[tuple[str, str], _Waiting]] = HassKey("spook_config_folder_kept")


@callback
def _async_later(hass: HomeAssistant, job: CALLBACK_TYPE) -> CALLBACK_TYPE:
    """Do this in a while, or when Home Assistant stops. Returns what stops that."""

    @callback
    def stop() -> None:
        """Do not do it any more."""
        for listener in listeners:
            listener()

    @callback
    def over(_: Any) -> None:
        """Its time is up."""
        stop()
        job()

    listeners = (
        async_call_later(hass, KEEP_FOR, over),
        hass.bus.async_listen(EVENT_HOMEASSISTANT_STOP, over),
    )
    return stop


async def async_keep(hass: HomeAssistant, user_id: str, path: str, file: Kept) -> None:
    """Keep something deleted for a while, and let go of what makes room for it.

    A folder is not coming back, but part of it could not be cleared. That is
    tried once more. After that a later write does.
    """
    # Nothing can ask for the folder under this name.
    key = user_id, file.temporary if is_folder(file.info) else path
    kept = hass.data.setdefault(_KEPT, {})
    over = [async_take_kept(hass, *key)]
    while len(kept) >= MAX_KEPT:
        over.append(async_take_kept(hass, *next(iter(kept))))

    @callback
    def expired() -> None:
        """Nobody sent another file."""
        async_let_go(hass, async_take_kept(hass, *key))

    kept[key] = _Waiting(file, _async_later(hass, expired))
    for old in filter(None, over):
        await async_let_go(hass, old)


@callback
def async_take_kept(hass: HomeAssistant, user_id: str, path: str) -> Kept | None:
    """Hand over the file that was here, if this is who deleted it just now."""
    waiting = hass.data.get(_KEPT, {}).pop((user_id, path), None)
    if waiting is None:
        return None

    waiting.stop()
    return waiting.file


@asynccontextmanager
async def replacing(
    hass: HomeAssistant, user_id: str, path: str
) -> AsyncIterator[Kept | None]:
    """Take the place of what was just deleted here.

    The old file always gets its name back at the end. When the new one has it,
    that is the end of the old one. When it is free, whatever happened, nobody
    said yes to losing it: the folder can have moved, with the old file in it.
    """
    file = async_take_kept(hass, user_id, path)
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
    return _async_tidy(hass, file, _put_back, first)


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

    return asyncio.shield(hass.async_add_executor_job(tidy))


def _put_back(file: Kept) -> None:
    """Give it back, and say where it is when even that does not work."""
    try:
        put_back(file)
    except FileNotFoundError:
        # Somebody else took it away.
        raise
    except OSError:
        _LOGGER.warning(
            "Could not give a deleted file its name back. It is still in its"
            " folder, as %s",
            file.temporary,
        )


def _let_go(root: Path, databases: list[tuple[str | None, Why]], file: Kept) -> None:
    """Clear it, and stay out of what is closed."""
    with open_home(root, databases) as folder:
        let_go(folder, file)
