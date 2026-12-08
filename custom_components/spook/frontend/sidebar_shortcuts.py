"""Spook - Your homie. Sidebar shortcuts: an item in the sidebar for any page.

Home Assistant puts every panel in the sidebar as a link to `/<url_path>`,
and checks nothing about that path. A panel at `config/tools` is a link to
`/config/tools`. Its router only reads the first part of a path, so that
link opens Settings on the Tools page, and the panel registered for it never
loads. The community has done this by hand for years, with a `panel_custom`
in YAML. Spook does it without the YAML, and without a restart.

Since the panel never loads, its component name is never looked up. It says
what it is: `spook-shortcut`. Not `lovelace`, `iframe`, `custom` or any
other the frontend gives a meaning, like grouping dashboards in the sidebar.

Everything else is Home Assistant's own: each user can hide or move the item
under Edit sidebar, `require_admin` keeps it away from who is not an
administrator, and it shows in the navigation picker like any other panel.

Checked by hand on 2026.11.3 and 2026.12.0: the item shows, opens its page,
and no error shows in the browser. Neither highlights it while its page is
open: Settings lights up instead. Frontend #56144 changes that, merged after
2026.12's frontend was cut.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
import re
from typing import TYPE_CHECKING, Any, Final, Literal

import voluptuous as vol

from homeassistant.components import frontend
from homeassistant.const import EVENT_PANELS_UPDATED
from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.ulid import ulid_now

from ..base.core_compat import (
    async_get_panel_changes,
    async_get_panels,
    async_set_panel_changes,
)
from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

STORAGE_KEY = f"{DOMAIN}.sidebar_shortcuts"
STORAGE_VERSION = 1

# Adding a handful of shortcuts in a row is one write rather than a handful.
_SAVE_DELAY = 5

DATA_SIDEBAR_SHORTCUTS: HassKey[SidebarShortcuts] = HassKey("spook_sidebar_shortcuts")

#: The component name of every shortcut's panel. Never loaded, see above.
#: Forever once shipped: a frontend can tell Spook's shortcuts apart by it.
COMPONENT_NAME: Final = "spook-shortcut"

# One part of a path: the characters a URL carries without encoding them.
# No `:`, so no scheme, no `?` or `#`, so nothing after the path, and no `%`,
# so nothing that decodes into one of those.
_SEGMENT = re.compile(r"[A-Za-z0-9._~-]+")

#: Why a path cannot be a shortcut. Forever once shipped: the panel says
#: why by these.
#:
#: - `invalid`: not a path inside Home Assistant, like a full URL, or one
#:   with a query.
#: - `one_part`: a path of one part is a page of its own, not a shortcut to
#:   somebody else's. Home Assistant would try to load it, and find nothing.
#: - `unknown_page`: its first part is no page of Home Assistant. Opening it
#:   ends up on the default dashboard.
#: - `taken`: a page or another shortcut is there already.
type PathProblem = Literal["invalid", "one_part", "unknown_page", "taken"]

#: A shortcut Spook does not have, like one removed in another tab.
NOT_FOUND: Final = "not_found"


@dataclass(frozen=True, slots=True)
class SidebarShortcut:
    """One shortcut: what the sidebar shows, and where it goes."""

    #: Its own ID, which stays when anything else of it changes.
    shortcut_id: str
    title: str
    #: Like `mdi:hammer`.
    icon: str
    #: Without the leading slash, the way Home Assistant keeps a panel's URL
    #: path, like `config/tools`.
    path: str
    require_admin: bool


def tidy_title(title: str) -> str:
    """Return the title without the spaces around it.

    Raises `ValueError` for an empty one: the sidebar leaves out a panel
    without a title, so a shortcut without one would be nowhere.
    """
    if not (title := title.strip()):
        msg = "a shortcut needs a title"
        raise ValueError(msg)
    return title


@callback
def normalize_path(path: str) -> str:
    """Return the path the way Home Assistant keeps a panel's URL path.

    Somebody can paste `/config/tools/` from the address bar. That is
    `config/tools`.
    """
    return path.strip().removeprefix("/").removesuffix("/")


@callback
def _shape_problem(path: str) -> Literal["invalid", "one_part"] | None:
    """Return what is wrong with the path itself, whatever pages there are.

    The path is normalized already.
    """
    # A leading `//` is left with an empty first part after normalizing, so
    # it lands here too: in a browser, `//example.com` is another site.
    segments = path.split("/")
    if not path or not all(
        _SEGMENT.fullmatch(segment) and segment not in {".", ".."}
        for segment in segments
    ):
        return "invalid"

    if len(segments) == 1:
        return "one_part"

    return None


@callback
def path_problem(
    path: str, panel_paths: set[str], taken: set[str]
) -> PathProblem | None:
    """Return why this path cannot be a shortcut, or None when it can.

    The path is normalized already. `panel_paths` are the URL paths of the
    panels Home Assistant has. `taken` are those plus the paths of the other
    shortcuts, the ones that could not be registered among them.
    """
    if (problem := _shape_problem(path)) is not None:
        return problem

    if path.split("/", 1)[0] not in panel_paths:
        return "unknown_page"

    if path in taken:
        return "taken"

    return None


def _read_shortcuts(stored: object) -> list[SidebarShortcut]:
    """Return the shortcuts read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. Whatever
    is in it, Spook sets up, and a shortcut it cannot read is left out.
    Not checked against the panels: those are not all there yet when Spook
    sets up, an app's for one. A path that is no shortcut at all is left
    out, whatever the panels.
    """
    shortcuts = stored.get("shortcuts") if isinstance(stored, Mapping) else None
    if not isinstance(shortcuts, list):
        if stored is not None:
            LOGGER.debug("Spook could not read its sidebar shortcuts, starting over")
        return []

    read: list[SidebarShortcut] = []
    seen_ids: set[str] = set()
    dropped = 0
    for shortcut in shortcuts:
        if not isinstance(shortcut, Mapping):
            dropped += 1
            continue

        shortcut_id = shortcut.get("shortcut_id")
        title = shortcut.get("title")
        icon = shortcut.get("icon")
        path = shortcut.get("path")
        require_admin = shortcut.get("require_admin")
        if (
            not all(
                isinstance(value, str) and value
                for value in (shortcut_id, title, icon, path)
            )
            or not isinstance(require_admin, bool)
            or shortcut_id in seen_ids
        ):
            dropped += 1
            continue

        # Held to what adding one asks, so a title of only spaces does not
        # end up as a blank item in the sidebar.
        try:
            title = tidy_title(title)
            icon = cv.icon(icon.strip())
        except ValueError, vol.Invalid:
            dropped += 1
            continue

        # A path of one part would be a page of its own, which Home
        # Assistant tries to load. Only the shape is checked here.
        path = normalize_path(path)
        if _shape_problem(path) is not None:
            dropped += 1
            continue

        seen_ids.add(shortcut_id)
        read.append(
            SidebarShortcut(
                shortcut_id=shortcut_id,
                title=title,
                icon=icon,
                path=path,
                require_admin=require_admin,
            )
        )

    if dropped:
        LOGGER.debug("Spook dropped %s sidebar shortcuts it could not read", dropped)

    return read


# What each refusal says, in English, for whoever calls the websocket
# command without Spook's panel. The panel says it in its own words, in the
# language of who is looking, by the code.
_ERROR_MESSAGES: Final[dict[str, str]] = {
    "invalid": "Not a path inside Home Assistant, like config/tools",
    "one_part": "A path of one part is a page of its own, not a shortcut",
    "unknown_page": "Home Assistant has no page that starts like that",
    "taken": "A page or another shortcut is at that path already",
    NOT_FOUND: "Spook has no such sidebar shortcut",
}


class SidebarShortcutError(ValueError):
    """A shortcut that cannot be, with why: a path problem, or `not_found`."""

    def __init__(self, code: PathProblem | Literal["not_found"]) -> None:
        """Hold the reason, which the websocket command answers with."""
        super().__init__(_ERROR_MESSAGES[code])
        self.code = code


class SidebarShortcuts:
    """Spook's sidebar shortcuts: kept on disk, and in the sidebar while Spook runs."""

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, Any]] | None = None,
        stored: dict[str, Any] | None = None,
    ) -> None:
        """Hold what was loaded, nothing in the sidebar yet."""
        self._hass = hass
        self._store = store
        self._shortcuts = {
            shortcut.shortcut_id: shortcut for shortcut in _read_shortcuts(stored)
        }
        # The IDs of the shortcuts in the sidebar right now. One whose path
        # somebody else had first is not.
        # One another integration has put its own panel over is not either.
        self._registered: set[str] = set()
        self._running = False
        self._cancel_start: CALLBACK_TYPE | None = None

    @property
    def is_written_down(self) -> bool:
        """Return whether this is the copy that goes to disk."""
        return self._store is not None

    @callback
    def shortcuts(self) -> list[SidebarShortcut]:
        """Return every shortcut, in the order they were added."""
        return list(self._shortcuts.values())

    @callback
    def shortcut(self, shortcut_id: str) -> SidebarShortcut:
        """Return one shortcut.

        Raises `SidebarShortcutError` for a shortcut Spook does not have.
        """
        if (shortcut := self._shortcuts.get(shortcut_id)) is None:
            raise SidebarShortcutError(NOT_FOUND)

        return shortcut

    @callback
    def is_registered(self, shortcut_id: str) -> bool:
        """Return whether this shortcut is in the sidebar right now."""
        return shortcut_id in self._registered

    @callback
    def async_start(self) -> None:
        """Put every shortcut in the sidebar, once Home Assistant has started.

        Not at once: a `panel_custom` in YAML, or a panel of another
        integration, can register after Spook sets up. Finding its path
        taken, that one would fail, and break somebody else's page. Once
        Home Assistant has started, every panel is in place, and a clash
        shows on Spook's side, where the shortcut gives way.

        A reload of Spook comes after that, and puts them there at once.
        """
        self._cancel_start = async_at_started(self._hass, self._async_started)

    @callback
    def _async_started(self, _hass: HomeAssistant) -> None:
        """Put every shortcut in the sidebar, now every other panel is there."""
        self._cancel_start = None
        self._running = True
        for shortcut in self._shortcuts.values():
            self._async_register(shortcut)

    @callback
    def async_stop(self) -> None:
        """Take every shortcut out of the sidebar, for Spook unloading.

        They stay on disk, and come back with the next setup. One that
        unloads before Home Assistant started never put them there.
        """
        if self._cancel_start is not None:
            self._cancel_start()
            self._cancel_start = None

        self._running = False
        for shortcut_id in list(self._registered):
            self._async_unregister(self._shortcuts[shortcut_id])

    @callback
    def async_create(
        self, *, title: str, icon: str, path: str, require_admin: bool
    ) -> SidebarShortcut:
        """Add a shortcut, and put it in the sidebar.

        Raises `SidebarShortcutError` for a path that cannot be one, and
        nothing changes.
        """
        path = normalize_path(path)
        self._async_check_path(path)

        shortcut = SidebarShortcut(
            shortcut_id=ulid_now(),
            title=title,
            icon=icon,
            path=path,
            require_admin=require_admin,
        )
        self._shortcuts[shortcut.shortcut_id] = shortcut
        self._async_schedule_save()
        if self._running:
            self._async_register(shortcut)
        self._async_tell_frontends(shortcut)

        return shortcut

    @callback
    def async_update(
        self,
        shortcut_id: str,
        *,
        title: str,
        icon: str,
        path: str,
        require_admin: bool,
    ) -> SidebarShortcut:
        """Change a shortcut, in the sidebar too.

        Raises `SidebarShortcutError` for a shortcut Spook does not have, or
        a path that cannot be one, and nothing changes.
        """
        if (current := self._shortcuts.get(shortcut_id)) is None:
            raise SidebarShortcutError(NOT_FOUND)

        path = normalize_path(path)
        if path != current.path:
            self._async_check_path(path, skip=current.path)

        changed = replace(
            current, title=title, icon=icon, path=path, require_admin=require_admin
        )
        if changed == current:
            return current

        # Out of the sidebar under the old path, in under the new one. The
        # same path is registered again over itself, which also gives one
        # that had its path taken at startup another try.
        if path != current.path:
            self._async_unregister(current)
        self._shortcuts[shortcut_id] = changed
        self._async_schedule_save()
        if self._running:
            self._async_register(changed)
        self._async_tell_frontends(changed)

        return changed

    @callback
    def async_delete(self, shortcut_id: str) -> None:
        """Remove a shortcut, from the sidebar and from disk.

        Raises `SidebarShortcutError` for a shortcut Spook does not have.
        """
        if (shortcut := self._shortcuts.pop(shortcut_id, None)) is None:
            raise SidebarShortcutError(NOT_FOUND)

        if not self._async_unregister(shortcut):
            self._async_tell_frontends(shortcut)
        self._async_schedule_save()

    @callback
    def _async_check_path(self, path: str, *, skip: str | None = None) -> None:
        """Raise `SidebarShortcutError` when this path cannot be a shortcut.

        `skip` is the path of the shortcut being changed: it does not stand
        in its own way.
        """
        panel_paths = set(self._hass.data.get(frontend.DATA_PANELS, {}))
        taken = panel_paths | {shortcut.path for shortcut in self._shortcuts.values()}
        taken.discard(skip)

        if (problem := path_problem(path, panel_paths, taken)) is not None:
            raise SidebarShortcutError(problem)

    @callback
    def _async_register(self, shortcut: SidebarShortcut) -> None:
        """Put one shortcut in the sidebar, unless its path is somebody else's.

        A path is somebody else's when a panel was there by the time Home
        Assistant started, like one made with `panel_custom` in YAML for the
        same page. That one stays, and Spook's waits until it is changed or
        the next start.
        """
        # Another integration can put its own panel over a shortcut's, Home
        # Assistant does not ask whose it was. Then it is theirs, and Spook's
        # gives way like one whose path was taken at startup.
        if not self._async_panel_is_ours(shortcut.path):
            self._registered.discard(shortcut.shortcut_id)

        already_ours = shortcut.shortcut_id in self._registered
        try:
            frontend.async_register_built_in_panel(
                self._hass,
                COMPONENT_NAME,
                sidebar_title=shortcut.title,
                sidebar_icon=shortcut.icon,
                frontend_url_path=shortcut.path,
                require_admin=shortcut.require_admin,
                update=already_ours,
            )
        except ValueError:
            LOGGER.warning(
                "Spook could not put its sidebar shortcut %s in the sidebar: "
                "something else has a page at /%s already",
                shortcut.title,
                shortcut.path,
            )
            return

        self._registered.add(shortcut.shortcut_id)

        # Home Assistant keeps changes to a panel by path, and puts them over
        # the panel's own. Any here were made for what had this path before,
        # like a `panel_custom` since removed. An old `require_admin: false`
        # would open an admin only shortcut to everybody. A shortcut changes
        # through Spook, never through those, so they go.
        if stale := async_get_panel_changes(self._hass, shortcut.path):
            async_set_panel_changes(self._hass, shortcut.path, dict.fromkeys(stale))

    @callback
    def _async_tell_frontends(self, shortcut: SidebarShortcut) -> None:
        """Tell every open frontend a shortcut changed, when its panel did not.

        A shortcut out of the sidebar has no panel. Adding, changing or
        removing it changes no panel either, so Home Assistant tells nobody,
        and Spook's page in another tab would keep showing the old one.
        Spook's page asks the shortcuts again whenever the panels change,
        so Spook says they did. The frontends ask for the panels again, and
        find them the same.
        """
        if not self.is_registered(shortcut.shortcut_id):
            self._hass.bus.async_fire(EVENT_PANELS_UPDATED)

    @callback
    def _async_unregister(self, shortcut: SidebarShortcut) -> bool:
        """Take one shortcut out of the sidebar, if Spook put it there.

        Returns whether a panel went. Not one another integration has put
        over it since: that one stays theirs.
        """
        if shortcut.shortcut_id not in self._registered:
            return False

        self._registered.discard(shortcut.shortcut_id)
        if not self._async_panel_is_ours(shortcut.path):
            return False

        frontend.async_remove_panel(self._hass, shortcut.path, warn_if_unknown=False)
        return True

    @callback
    def _async_panel_is_ours(self, path: str) -> bool:
        """Return whether the panel at this path is a shortcut's."""
        panel = async_get_panels(self._hass).get(path)
        return panel is not None and panel.component_name == COMPONENT_NAME

    async def async_remove(self) -> None:
        """Remove what is on disk, and never write it again.

        A save still waiting would put the file back, so it goes through the
        same store. See `Settings.async_remove`.
        """
        store, self._store = self._store, None
        if store is None:
            return

        await store.async_save(self._data_to_save())
        await store.async_remove()

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        return {
            "shortcuts": [asdict(shortcut) for shortcut in self._shortcuts.values()]
        }


@callback
def async_get_sidebar_shortcuts(hass: HomeAssistant) -> SidebarShortcuts:
    """Return the shortcuts, or none that are never written down.

    None written down is for a test that never set Spook up.
    """
    if (shortcuts := hass.data.get(DATA_SIDEBAR_SHORTCUTS)) is None:
        shortcuts = hass.data[DATA_SIDEBAR_SHORTCUTS] = SidebarShortcuts(hass)

    return shortcuts


@callback
def async_describe_sidebar_shortcuts(hass: HomeAssistant) -> dict[str, Any]:
    """Return every shortcut, in the order they were added.

    `registered` is false for one that is not in the sidebar, because
    something else had a page at its path when Home Assistant started, or
    Home Assistant has not started yet.
    """
    shortcuts = async_get_sidebar_shortcuts(hass)
    return {
        "shortcuts": [
            asdict(shortcut)
            | {"registered": shortcuts.is_registered(shortcut.shortcut_id)}
            for shortcut in shortcuts.shortcuts()
        ]
    }


async def async_setup_sidebar_shortcuts(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Load the shortcuts, and put them in the sidebar once Home Assistant started.

    Loaded once and then kept, reloads included, for the same reason as the
    settings: a write waits a few seconds, and a reload that read the disk
    again inside that window would lose the latest change.

    Returns what takes them out of the sidebar again, for when Spook
    unloads.
    """
    shortcuts = hass.data.get(DATA_SIDEBAR_SHORTCUTS)
    if shortcuts is None or not shortcuts.is_written_down:
        store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        shortcuts = hass.data[DATA_SIDEBAR_SHORTCUTS] = SidebarShortcuts(
            hass, store, await store.async_load()
        )

    shortcuts.async_start()
    return shortcuts.async_stop


async def async_remove_sidebar_shortcuts(hass: HomeAssistant) -> None:
    """Remove the shortcuts, on disk too, for Spook being removed.

    They left the sidebar when Spook unloaded, which comes first.
    """
    shortcuts = hass.data.pop(DATA_SIDEBAR_SHORTCUTS, None)
    if shortcuts is not None and shortcuts.is_written_down:
        await shortcuts.async_remove()
        return

    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
