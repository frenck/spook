"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from bisect import insort
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
import re
from stat import S_ISREG
import time
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote

from homeassistant.components.frontend import DATA_THEMES
from homeassistant.components.lovelace import DOMAIN
from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.const import EVENT_LOVELACE_UPDATED, EVENT_THEMES_UPDATED
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ....const import LOGGER, YIELD_AFTER
from ....repairs import AbstractSpookRepair, CouldNotLook

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from homeassistant.components.lovelace.dashboard import (
        LovelaceStorage,
        LovelaceYAML,
    )
    from homeassistant.core import HomeAssistant

_LOCAL_PREFIX = "/local/"

# Where the Marketplace, and HACS before it, installs dashboard cards.
_MARKETPLACE_FOLDER = "community"

# What the frontend loads as code. A folder holding any of it is a card or
# a theme somebody put up on purpose, images and all.
_FRONTEND_CODE = frozenset({".cjs", ".css", ".js", ".map", ".mjs"})

# Files straight in `www`. No folder can be called this.
_ROOT = "."

# Enough to recognise what it is, without turning the issue into a listing.
_SHOWN = 10

# Only automations and scripts keep the configuration they were made from.
_CONFIGURED_DOMAINS = ("automation", "script")

# A link that something fills in when it runs: a Jinja template, a JavaScript
# one, or a quoted start that a template joins the rest onto, as in
# `'/local/icons/' ~ kind`, in JavaScript with a backtick too. Read up to the
# first space, so a template elsewhere in the same text, like the value in a
# notification, is not taken for a part of the link. And no further than a
# `?` or `#`: what is filled in behind those, like a version to get around
# the cache, does not change which file it is.
_BUILT_LINK = re.compile(r"""/local/([^\s'"`?#]*?)(?:\{\{|\{%|\$\{|['"`]\s*[~+])""")

# A link into `www` written without its leading slash, as in `local/x.png`.
# Not part of a longer path or name: `/media/local/` and `mylocal/` are not it.
_BARE_LINK = re.compile(r"(?<![\w.%/-])local/")

# What the frontend loads from a resource as code. Not a source map: what
# that names, nothing runs.
_RESOURCE_CODE = frozenset({".cjs", ".css", ".js", ".mjs"})

# How much of the code behind a `/local/` is kept as the link. Where a link
# ends cannot be told from the outside, as a file may be called
# `plan (1).png`, and code may carry on building it on the next line. A
# bundle squeezed onto one line would otherwise come along whole.
_CODE_LINK_LENGTH = 512

# How many links of one file are kept. A card made by hand has a handful,
# and each costs a look at what follows it.
_CODE_LINKS_KEPT = 1000

# What is joined onto a link that only adds a query or a fragment, like a
# version to get around the cache: `"/local/icons/a.png" + "?v=" + version`.
# That does not change which file it is, so it does not open up the folder.
_ADDS_QUERY = re.compile(r"""['"`]\s*[~+]\s*['"`][?#]""")

# The code of a resource is read up to this size. A card written by hand is
# a fraction of it, and what is bigger is a bundle: built by a tool, not by
# the person who put the image next to it.
_CODE_READ_LIMIT = 2 * 1024 * 1024

# Media in Home Assistant's media folder, picked with the media selector. Its
# `local` is the media folder, not `www`. Up to where the link ends in HTML
# or Markdown, so a link into `www` right behind it stays.
_MEDIA_SOURCE = re.compile(r"""media-source://[^\s'"()<>]*""")


def _paths_into(www: Path) -> re.Pattern[str]:
    """Return how a path on disk into `www` starts.

    Through the configuration folder as Home Assistant knows it, and as it
    is when that is a link to another folder. With slashes doubled, as the
    file system reads them as one. Or from the folder Home Assistant runs
    in, which is the configuration folder: `www/` or `./www/`. Not part of
    a longer path, as `/media/www/` is another folder. Up to the slash
    behind `www`, so `wwwold` is not it.
    """
    spellings = {www.as_posix(), www.resolve().as_posix()}
    absolute = "|".join(
        "/+".join(re.escape(part) for part in spelling.split("/"))
        for spelling in sorted(spellings)
    )
    return re.compile(rf"(?<![\w.%/-])(?:{absolute}|(?:\./+)?www)/+")


def _as_browsers_read_it(
    text: str, paths_into_www: re.Pattern[str], *, bare_links: bool
) -> str:
    r"""Return this text with its links into `www` written the one same way.

    A browser reads a backslash in a web address as a slash, so
    `/local\icons\x.png` loads `/local/icons/x.png`.

    A link without the leading slash, `local/x.png` or `local\x.png`, does
    not even load: the browser looks for it under the dashboard instead. But
    a dashboard naming the file says somebody put it there on purpose, and
    that is what this repair asks. Whether the link works is another
    question. Only in dashboards: elsewhere `local/` is just as often the
    start of something else, like an MQTT topic, and one with a template in
    it would pass for a link that can point at any file.

    A path on disk into `www`, like the file a Local File camera shows, is
    read as the link to that file. Whoever put the path there means that
    file. #3199.
    """
    if "\\" in text:
        text = text.replace("\\", "/")

    if "media-source://" in text:
        text = _MEDIA_SOURCE.sub("", text)

    if "www" in text:
        text = paths_into_www.sub(_LOCAL_PREFIX, text)

    if bare_links:
        text = _BARE_LINK.sub(_LOCAL_PREFIX, text)

    return text


def _collect_local_links(
    node: Any,
    found: set[str],
    paths_into_www: re.Pattern[str],
    *,
    bare_links: bool = False,
) -> None:
    """Collect every text in this config that links into `www`.

    Cards keep their images under all sorts of keys, custom cards most of all,
    so every string is looked at rather than a list of known keys. The same
    goes for state attributes and what automations and scripts send along.
    The text is kept whole: where a link ends cannot be told from the outside,
    as a file may be called `plan (1).png`. A file is in use when its own link
    is somewhere in there, written out or encoded the way a URL is. Decoding
    comes later, and once: here only the slashes are put the way a browser
    reads them, as they are before it decodes anything.
    """
    if isinstance(node, str):
        if "local" not in node and "www" not in node:
            return

        link = _as_browsers_read_it(node, paths_into_www, bare_links=bare_links)
        if _LOCAL_PREFIX in link:
            found.add(link)
    elif isinstance(node, Mapping):
        for value in node.values():
            _collect_local_links(value, found, paths_into_www, bare_links=bare_links)
    elif isinstance(node, (list, tuple, set)):
        for value in node:
            _collect_local_links(value, found, paths_into_www, bare_links=bare_links)


def _folders_built_into(links: Iterable[str]) -> set[str] | None:
    """Return the folders that links filled in when they run point into.

    Which file `/local/icons/{{ kind }}.png` ends up at is only known when it
    runs, so every file in `icons` may be the one. When the folder itself is
    filled in, or the file straight in `www`, any file may be: then this
    returns nothing at all, and nothing can be said about any of them.
    """
    folders: set[str] = set()
    for link in links:
        for match in _BUILT_LINK.finditer(link):
            if _ADDS_QUERY.match(link, match.end(1)):
                continue

            folder, slash, _ = match[1].partition("/")
            if not slash:
                return None

            # The folder is called what the link decodes to: `my%20icons`
            # in a link is `my icons` on disk.
            folders.add(unquote(folder))

    return folders


@dataclass(frozen=True, slots=True)
class _CodeLinks:
    """What the code in one file links to, and the file as it was then."""

    modified: int
    changed: int
    size: int
    links: frozenset[str]
    folders: frozenset[str]


def _code_of_resource(url: str, www: Path) -> Path | None:
    """Return the file in `www` this resource loads, when it is code.

    Like `/local/my-card.js?v=2`. Nothing for a resource from elsewhere, or
    one that climbs out of `www`.
    """
    path = url.partition("#")[0].partition("?")[0]
    if not path.startswith(_LOCAL_PREFIX):
        return None

    relative = Path(unquote(path.removeprefix(_LOCAL_PREFIX)))
    if (
        relative.is_absolute()
        or ".." in relative.parts
        or relative.suffix.lower() not in _RESOURCE_CODE
    ):
        return None

    return www / relative


def _links_in_code(
    text: str, paths_into_www: re.Pattern[str]
) -> tuple[frozenset[str], frozenset[str]]:
    """Return the links into `www` this code holds, and the folders it builds into.

    A link the code builds into a folder counts for that folder, as one a
    template fills in does. One built from `/local/` alone does not count
    at all. Code builds links to whatever it likes, and taking that for any
    file in `www` would leave no file to ever report again.
    """
    text = _as_browsers_read_it(text, paths_into_www, bare_links=False)

    links: set[str] = set()
    folders: set[str] = set()
    for link in _code_links(text):
        links.add(link)

        match = _BUILT_LINK.match(link)
        if not match or _ADDS_QUERY.match(link, match.end(1)):
            continue

        folder, slash, _ = match[1].partition("/")
        if slash and folder:
            folders.add(unquote(folder))

    return frozenset(links), frozenset(folders)


def _code_links(text: str) -> Iterator[str]:
    """Yield every `/local/` in this code, with what follows it.

    No more of them than are kept, each no longer than a link is kept. A
    single pattern over the whole file would look at the rest of it again
    for each one, and a file of nothing but `/local/` takes minutes then.
    """
    start = text.find(_LOCAL_PREFIX)
    for _ in range(_CODE_LINKS_KEPT):
        if start == -1:
            return

        yield text[start : start + _CODE_LINK_LENGTH]
        start = text.find(_LOCAL_PREFIX, start + 1)


def _read_code(
    files: Iterable[Path],
    paths_into_www: re.Pattern[str],
    read_before: Mapping[Path, _CodeLinks],
) -> dict[Path, _CodeLinks]:
    """Return what the code in these files links to.

    A file that did not change since it was read last is not read again:
    this runs every hour, and on every change to a dashboard or a theme.
    """
    read: dict[Path, _CodeLinks] = {}
    for file in files:
        try:
            stat = file.stat()
        # A null in its name: no file can be called that.
        except OSError, ValueError:
            continue

        # Not something that waits for a writer, like a named pipe.
        if not S_ISREG(stat.st_mode):
            continue

        # The time it last changed in any way, besides the one it says it
        # was modified: a copy can keep that one, and the size, both.
        as_it_is = (stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size)
        known = read_before.get(file)
        if known and (known.modified, known.changed, known.size) == as_it_is:
            read[file] = known
            continue

        # Read up to the limit, and one more: it may have grown since.
        code = b""
        if stat.st_size <= _CODE_READ_LIMIT:
            try:
                with file.open("rb") as handle:
                    code = handle.read(_CODE_READ_LIMIT + 1)
            except OSError:
                continue

        if stat.st_size > _CODE_READ_LIMIT or len(code) > _CODE_READ_LIMIT:
            LOGGER.debug(
                "Spook does not read %s for links into www, it is too big", file
            )
            continue

        links, folders = _links_in_code(
            code.decode("utf-8", errors="replace"), paths_into_www
        )
        read[file] = _CodeLinks(*as_it_is, links, folders)

    return read


def _is_code(path: Path) -> bool:
    """Return whether the frontend loads this file as code."""
    return path.suffix.lower() in _FRONTEND_CODE


def _is_hidden(path: Path, www: Path) -> bool:
    """Return whether a file is, or sits in, something hidden."""
    return any(part.startswith(".") for part in path.relative_to(www).parts)


@dataclass(slots=True)
class _Found:
    """The files found in one folder: how many, and the first few by name.

    Not all of them. An integration that keeps writing here can leave tens of
    thousands behind, and only a handful are shown.
    """

    count: int = 0
    first: list[str] = field(default_factory=list)

    def add(self, file: str) -> None:
        """Count a file, and keep it when it is among the first by name."""
        self.count += 1
        if len(self.first) == _SHOWN and file > self.first[-1]:
            return

        insort(self.first, file)
        del self.first[_SHOWN:]


def _found_among(
    paths: Iterable[Path], www: Path, links: str, *, code_clears: bool
) -> _Found | None:
    """Return the files among these that nobody seems to have put up on purpose.

    Nothing at all for a folder that holds code: that is a card or a theme,
    images and all.
    """
    found = _Found()
    for path in paths:
        if not path.is_file() or _is_hidden(path, www):
            continue

        if _is_code(path):
            if code_clears:
                return None
            continue

        file = path.relative_to(www).as_posix()
        if f"{_LOCAL_PREFIX}{file}" not in links:
            found.add(file)

    return found if found.count else None


def _public_files(www: Path, links: str, folders_in_use: set[str]) -> dict[str, _Found]:
    """Return the files nobody seems to have put up on purpose, by folder."""
    if not www.is_dir():
        return {}

    entries = [
        entry
        for entry in www.iterdir()
        if not entry.name.startswith(".")
        and entry.name != _MARKETPLACE_FOLDER
        and entry.name not in folders_in_use
    ]

    # Files straight in `www` are judged one by one: a card next to them says
    # nothing about them.
    in_folders = {_ROOT: _found_among(entries, www, links, code_clears=False)}
    for entry in entries:
        if entry.is_dir() and not entry.is_symlink():
            in_folders[entry.name] = _found_among(
                entry.rglob("*"), www, links, code_clears=True
            )

    return {folder: found for folder, found in in_folders.items() if found}


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds files in `www` that anyone can download.

    Home Assistant serves the `www` folder at `/local/` without asking anyone
    to log in, as browsers load cards and images from it with a plain link.
    That is fine for those, but integrations store camera snapshots, print
    previews and the like there too, often without the user knowing.
    """

    domain = DOMAIN
    repair = "lovelace_public_www_files"
    # Not when a component loads: that happens hundreds of times while Home
    # Assistant starts, and each look walks all of `www`. It is looked at
    # once when Spook starts anyway.
    inspect_events = {
        EVENT_LOVELACE_UPDATED,
        EVENT_THEMES_UPDATED,
    }
    # Integrations write here at any moment, and nothing announces it.
    inspect_interval = timedelta(hours=1)
    automatically_clean_up_issues = True
    # By the folder straight in `www` every issue is filed under, `.` for
    # the files in `www` itself.
    excluded_by_label = "www_folder"

    _dashboards: dict[str | None, LovelaceStorage | LovelaceYAML]

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair."""
        super().__init__(hass)

        # The dashboards somebody was already told could not be read. A
        # broken one stays broken until it is fixed, and this looks every
        # hour.
        self._unreadable_dashboards: set[str] = set()

        # What the code of each resource links to, by its file, kept so a
        # file is read again only once it changed.
        self._code: dict[Path, _CodeLinks] = {}

    async def async_activate(self) -> None:
        """Handle the activating a repair."""
        self._dashboards = self.hass.data[DOMAIN].dashboards
        await super().async_activate()

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        www = Path(self.hass.config.path("www"))
        # Following a link to the configuration folder touches the disk.
        paths_into_www = await self.hass.async_add_executor_job(_paths_into, www)

        # Collect what dashboards and themes link to, what runs: states,
        # automations, scripts and config entries, and the code of the cards
        # and stylesheets the dashboards load. Those files are left alone.
        in_use: set[str] = set()
        for key, dashboard in list(self._dashboards.items()):
            # The old default dashboard, a leftover nobody can open. #1593.
            if key is None and "lovelace" in self._dashboards:
                continue
            url_path = dashboard.url_path or "lovelace"
            try:
                config = await dashboard.async_load(force=False)
            except ConfigNotFound:
                # Made up on the fly, so it links to nothing in `www`.
                continue
            except HomeAssistantError as err:
                # Without its links, files it shows would be reported wrongly.
                # Said once per dashboard, with its name, which the reason
                # below cannot hold. After that the round could not look,
                # quietly, until the dashboard reads again.
                if url_path not in self._unreadable_dashboards:
                    self._unreadable_dashboards.add(url_path)
                    LOGGER.warning(
                        "Spook could not read dashboard %s, so it skips looking "
                        "for public files in www until it can",
                        url_path,
                    )

                msg = "A dashboard could not be read, so what it links to is not known"
                raise CouldNotLook(msg) from err

            self._unreadable_dashboards.discard(url_path)
            _collect_local_links(config, in_use, paths_into_www, bare_links=True)

            # Every text of a dashboard is looked at, and loading one Home
            # Assistant stores hands the event loop no turn of its own.
            await asyncio.sleep(0)

        _collect_local_links(
            self.hass.data.get(DATA_THEMES, {}), in_use, paths_into_www
        )
        await self._async_collect_running_links(in_use, paths_into_www)

        # Issues raised before go as well. Unlike a dashboard that cannot be
        # read, a template is here to stay.
        if (folders_in_use := _folders_built_into(in_use)) is None:
            LOGGER.debug(
                "Spook found a link into www that a template fills in, "
                "so any file there may be in use"
            )
            return

        # After the templates: what code builds a link to is never every file.
        folders_in_use |= await self._async_collect_code_links(
            www, paths_into_www, in_use
        )

        public = await self.hass.async_add_executor_job(
            _public_files,
            www,
            # As written and decoded both: a link may spell a file's name out,
            # or encode it the way a URL does.
            "\n".join(in_use | {unquote(link) for link in in_use}),
            folders_in_use,
        )

        # Keyed to the folder and not to the files in it: an integration that
        # keeps adding files would otherwise bring an ignored issue back with
        # every one of them.
        for folder, found in public.items():
            url = _LOCAL_PREFIX if folder == _ROOT else f"{_LOCAL_PREFIX}{folder}/"
            self.async_create_issue(
                issue_id=folder,
                translation_placeholders={
                    "folder": url,
                    "count": str(found.count),
                    "files": "\n".join(
                        f"- `{_LOCAL_PREFIX}{file}`" for file in found.first
                    ),
                },
            )

    async def _async_collect_code_links(
        self, www: Path, paths_into_www: re.Pattern[str], found: set[str]
    ) -> set[str]:
        """Collect what the code of the dashboard resources in `www` links to.

        A card made by hand can show an image from `www` that only its code
        names, like a background. #3273. Only a registered resource: a file
        nobody loads proves nothing about the files next to it. Returns the
        folders the code builds links into.
        """
        files: set[Path] = set()
        if (
            resources := getattr(self.hass.data.get(DOMAIN), "resources", None)
        ) is not None:
            # Stored resources load the first time somebody asks for them.
            await resources.async_get_info()
            for item in resources.async_items() or []:
                if isinstance(url := item.get("url"), str) and (
                    file := _code_of_resource(url, www)
                ):
                    files.add(file)

        self._code = await self.hass.async_add_executor_job(
            _read_code, files, paths_into_www, self._code
        )
        folders: set[str] = set()
        for code in self._code.values():
            found.update(code.links)
            folders.update(code.folders)

        return folders

    async def _async_collect_running_links(
        self, found: set[str], paths_into_www: re.Pattern[str]
    ) -> None:
        """Collect what states, automations, scripts and config entries link to.

        A picture set with `customize:` or by an integration ends up in a
        state, a notification image in an automation, a picture of a helper
        made in the UI in its config entry. Thousands of states on a large
        installation, so the event loop gets a turn in between.
        """
        slice_started = time.monotonic()
        for config in self._running_configs():
            _collect_local_links(config, found, paths_into_www)
            if time.monotonic() - slice_started > YIELD_AFTER:
                await asyncio.sleep(0)
                slice_started = time.monotonic()

    def _running_configs(self) -> Iterator[Any]:
        """Yield the states, configurations and entry contents to look at."""
        for state in self.hass.states.async_all():
            yield state.state
            yield state.attributes

        for domain in _CONFIGURED_DOMAINS:
            if component := self.hass.data.get(DATA_INSTANCES, {}).get(domain):
                # A copy: the event loop gets turns in between, and a reload
                # in one of them would change what is being walked.
                for entity in list(component.entities):
                    yield getattr(entity, "raw_config", None)

        for entry in self.hass.config_entries.async_entries():
            yield entry.data
            yield entry.options
