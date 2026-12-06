"""Spook - Your homie. Changing the files of the `my:` icons in `spook/icons/`.

Everything that writes a file there goes through here: the Icons tab of the
panel and the tools for AI agents. The file is the truth, there is nothing
next to it. Its keywords and the names it had before go inside it, in
`<metadata>`, the way the drawings of `design/icons/` keep their keywords:

    <metadata>
      <keywords>sailboat, harbour</keywords>
      <aliases>boat</aliases>
    </metadata>

A file is written whole or not at all: to a file of its own next to it
first, which the reader passes over, then put in its place. Before that,
the strict reader reads what is going to be written. When it does not come
back as the same icon with the words asked for, nothing is written.

The rest of a file stays as it was, as far as XML lets it: the comments in
the drawing, the notes of an editor and the prefixes it wrote them with.
What goes is what comes before the `<svg>`, like an XML declaration, and
how attributes were quoted.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Final
from xml.etree import ElementTree as ET
from xml.parsers import expat

from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.file import write_utf8_file
from homeassistant.util.hass_dict import HassKey

from .local_icons import (
    ALIASES,
    DATA_LOCAL_ICONS,
    KEYWORDS,
    LOCAL_ICONS_FOLDER,
    MAX_FILE_SIZE,
    METADATA,
    LocalIcon,
    LocalIcons,
    UnusableIconError,
    async_get_local_icons,
    is_icon_name,
    parse_icon,
    tidy_keywords,
)

if TYPE_CHECKING:
    from collections.abc import Iterable
    from pathlib import Path

    from homeassistant.core import HomeAssistant

_SVG_NAMESPACE: Final = "http://www.w3.org/2000/svg"

# Why a change was not made, for the panel to say in the user's language.
NOT_FOUND: Final = "not_found"
NAME_TAKEN: Final = "name_taken"
INVALID_NAME: Final = "invalid_name"
TOO_BIG: Final = "too_big"
NOT_WRITTEN: Final = "not_written"

# One change at a time, from the panel or an agent: a rename that checks a
# name is free, while another takes it, would put two icons on one name.
DATA_WRITE_LOCK: HassKey[asyncio.Lock] = HassKey("spook_local_icons_write_lock")


class LocalIconWriteError(HomeAssistantError):
    """A change to an icon that was not made, with a code and why."""

    def __init__(self, code: str, message: str) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class LocalIconChange:
    """What changes in an icon's file. What is None stays as it is."""

    new_name: str | None = None
    keywords: tuple[str, ...] | None = None


def _namespaces(content: bytes) -> dict[str, str]:
    """Return the prefix each namespace is written with in the file.

    ElementTree forgets them, and would write `ns0:` for every namespace
    an editor added. Only those that have one prefix in all of the file.
    """
    prefixes: dict[str, set[str]] = {}

    def _declared(prefix: str | None, uri: str) -> None:
        if prefix:
            prefixes.setdefault(uri, set()).add(prefix)

    # Namespaces are only told apart by expat with a separator to put them in.
    parser = expat.ParserCreate(namespace_separator=" ")
    parser.StartNamespaceDeclHandler = _declared
    parser.Parse(content, True)  # noqa: FBT003

    taken: dict[str, str] = {}
    for uri, found in prefixes.items():
        if len(found) == 1 and (prefix := next(iter(found))) not in taken.values():
            taken[uri] = prefix
    return taken


def _qualified(name: str, namespaces: dict[str, str]) -> str:
    """Return a name the way it goes in the file.

    The SVG namespace is the file's own: none at all. Another with the
    prefix the file gave it, or the namespace for ElementTree to name.
    """
    if not name.startswith("{"):
        return name
    uri, _, local = name[1:].partition("}")
    if uri == _SVG_NAMESPACE:
        return local
    if (prefix := namespaces.get(uri)) is not None:
        return f"{prefix}:{local}"
    return name


def _with_prefixes(svg: ET.Element, namespaces: dict[str, str]) -> None:
    """Write every name with its prefix, and declare those on the `<svg>`."""
    for element in svg.iter():
        # Comments and instructions have a function for a tag.
        if isinstance(element.tag, str):
            element.tag = _qualified(element.tag, namespaces)
        # In the order they were, which a new dictionary keeps.
        element.attrib = {
            _qualified(key, namespaces): value for key, value in element.attrib.items()
        }

    declared = {"xmlns": _SVG_NAMESPACE}
    declared |= {f"xmlns:{prefix}": uri for uri, prefix in namespaces.items()}
    svg.attrib = declared | svg.attrib


def _named(element: ET.Element, name: str) -> bool:
    """Return whether an element is this element of SVG."""
    return isinstance(element.tag, str) and element.tag in {
        name,
        f"{{{_SVG_NAMESPACE}}}{name}",
    }


def _new(svg: ET.Element, name: str) -> ET.Element:
    """Return a new element of SVG, in the namespace of the file."""
    if svg.tag.startswith("{"):
        return ET.Element(f"{{{_SVG_NAMESPACE}}}{name}")
    return ET.Element(name)


def _append(parent: ET.Element, child: ET.Element) -> None:
    """Add an element at the end, indented like the ones before it."""
    if len(parent):
        child.tail = parent[-1].tail
        parent[-1].tail = parent.text
    elif "\n" in (parent.tail or ""):
        # Its end tag on a line of its own, as deep as its start.
        child.tail = parent.tail
    parent.append(child)


def _metadata(svg: ET.Element) -> ET.Element:
    """Return the `<metadata>` of an SVG, a new one first in it if it has none."""
    for child in svg:
        if _named(child, METADATA):
            return child

    metadata = _new(svg, METADATA)
    # Indented like the file is, if it is: `design/icons/` writes two spaces.
    if "\n" in (indent := svg.text or ""):
        metadata.text = indent + indent.rsplit("\n", 1)[1]
        metadata.tail = indent
    svg.insert(0, metadata)
    return metadata


def _set_words(svg: ET.Element, name: str, words: tuple[str, ...]) -> None:
    """Put these words in the `<metadata>`, or take the element out without."""
    found = [
        (metadata, element)
        for metadata in svg
        if _named(metadata, METADATA)
        for element in metadata
        if _named(element, name)
    ]
    if not words:
        for metadata, element in found:
            metadata.remove(element)
        return

    if found:
        found[0][1].text = ", ".join(words)
        for metadata, element in found[1:]:
            metadata.remove(element)
        return

    element = _new(svg, name)
    element.text = ", ".join(words)
    _append(_metadata(svg), element)


def _drop_empty_metadata(svg: ET.Element) -> None:
    """Take out a `<metadata>` that holds nothing anymore."""
    for metadata in list(svg):
        if (
            _named(metadata, METADATA)
            and len(metadata) == 0
            and not (metadata.text or "").strip()
        ):
            svg.remove(metadata)


def with_words(
    content: bytes, *, keywords: Iterable[str], aliases: Iterable[str]
) -> bytes:
    """Return the content of an SVG file, with these keywords and old names.

    What was there of either is replaced. Without any, the element goes,
    and a `<metadata>` left empty with it. Everything else stays.

    Raises `UnusableIconError` for content that is no XML, the same way
    `parse_icon` would.
    """
    keywords = tidy_keywords(keywords)
    aliases = tuple(dict.fromkeys(aliases))

    # Refused for what `parse_icon` refuses, entities first, before anything
    # else reads it. So ElementTree never sees an XML bomb.
    parse_icon(content)

    namespaces = _namespaces(content)
    builder = ET.TreeBuilder(insert_comments=True, insert_pis=True)
    svg = ET.fromstring(content, parser=ET.XMLParser(target=builder))  # noqa: S314

    _set_words(svg, KEYWORDS, keywords)
    _set_words(svg, ALIASES, aliases)
    _drop_empty_metadata(svg)
    _with_prefixes(svg, namespaces)

    return (ET.tostring(svg, encoding="unicode").rstrip("\n") + "\n").encode()


def _checked(content: bytes, expected: LocalIcon) -> bytes:
    """Return the content, after the reader read it back as what is expected.

    Raises `LocalIconWriteError` for content that would not be that icon.
    """
    if len(content) > MAX_FILE_SIZE:
        msg = (
            f"With these words the file would be over {MAX_FILE_SIZE // 1024} "
            "KB, and an icon can be that at most. Use fewer keywords."
        )
        raise LocalIconWriteError(TOO_BIG, msg)

    try:
        read = parse_icon(content)
    except UnusableIconError as err:
        msg = f"Spook would write a file it cannot read back: {err}."
        raise LocalIconWriteError(NOT_WRITTEN, msg) from err

    if read != expected:
        msg = "Spook would write a file that reads back as another icon."
        raise LocalIconWriteError(NOT_WRITTEN, msg)
    return content


def write_icon_file(file: Path, content: bytes) -> None:
    """Write a file in the folder, whole or not at all.

    In the executor: it touches the disk. The file is written next to its
    place first, under a name the reader passes over, then put in place.
    """
    try:
        write_utf8_file(str(file), content, mode="wb")
    except HomeAssistantError as err:
        msg = f"Spook could not write {file.name}: {err}"
        raise LocalIconWriteError(NOT_WRITTEN, msg) from err


def _read_file(file: Path) -> bytes:
    """Return what is in a file of the folder now, or say why not."""
    try:
        with file.open("rb") as handle:
            return handle.read(MAX_FILE_SIZE + 1)
    except FileNotFoundError as err:
        msg = f"{file.name} is not in {LOCAL_ICONS_FOLDER} anymore."
        raise LocalIconWriteError(NOT_FOUND, msg) from err
    except OSError as err:
        msg = f"Spook could not read {file.name}: {err.strerror}"
        raise LocalIconWriteError(NOT_WRITTEN, msg) from err


def _change_file(
    folder: Path, file_name: str, name: str, change: LocalIconChange
) -> None:
    """Write the change into the file of an icon, renamed if asked.

    In the executor. Read again from the disk, not from what the reader
    knew: whatever changed in the file since stays.
    """
    file = folder / file_name
    content = _read_file(file)
    try:
        icon = parse_icon(content)
    except UnusableIconError as err:
        msg = f"{file.name} cannot be used anymore: {err}."
        raise LocalIconWriteError(NOT_FOUND, msg) from err

    new_name = change.new_name or name
    keywords = change.keywords if change.keywords is not None else icon.keywords
    # The old name stays, so what has it keeps drawing the icon. A name it
    # gets back is its own again.
    aliases = tuple(
        alias
        for alias in dict.fromkeys(
            (*icon.aliases, name) if new_name != name else icon.aliases
        )
        if alias != new_name
    )
    expected = replace(icon, keywords=tidy_keywords(keywords), aliases=aliases)
    try:
        written = with_words(content, keywords=keywords, aliases=aliases)
    except UnusableIconError as err:
        msg = f"{file.name} cannot be used anymore: {err}."
        raise LocalIconWriteError(NOT_FOUND, msg) from err
    written = _checked(written, expected)

    if new_name == name:
        write_icon_file(file, written)
        return

    target = folder / f"{new_name}.svg"
    if target.exists():
        msg = f"There is a file called {target.name} already."
        raise LocalIconWriteError(NAME_TAKEN, msg)
    write_icon_file(target, written)

    try:
        file.unlink()
    except FileNotFoundError:
        pass
    except OSError as err:
        # Two files of one icon would be worse than none renamed.
        target.unlink(missing_ok=True)
        msg = f"Spook could not remove {file.name}: {err.strerror}"
        raise LocalIconWriteError(NOT_WRITTEN, msg) from err


def _delete_file(file: Path) -> None:
    """Remove the file of an icon. In the executor."""
    try:
        file.unlink()
    except FileNotFoundError:
        # Gone already: what was asked for.
        pass
    except OSError as err:
        msg = f"Spook could not remove {file.name}: {err.strerror}"
        raise LocalIconWriteError(NOT_WRITTEN, msg) from err


def _lock(hass: HomeAssistant) -> asyncio.Lock:
    """Return the lock every change to the folder takes."""
    if (lock := hass.data.get(DATA_WRITE_LOCK)) is None:
        lock = hass.data[DATA_WRITE_LOCK] = asyncio.Lock()
    return lock


async def _async_read_again(hass: HomeAssistant) -> LocalIcons:
    """Have the reader read the folder now: the repairs hear of it at once."""
    return await hass.data[DATA_LOCAL_ICONS].async_read(hass)


async def async_change_local_icon(
    hass: HomeAssistant, name: str, change: LocalIconChange
) -> tuple[str, LocalIcon]:
    """Change the keywords or the name of a `my:` icon, in its file.

    Returns its name and the icon, as the folder has them after. Raises
    `LocalIconWriteError` with why, for a change that is not made.
    """
    async with _lock(hass):
        found = await async_get_local_icons(hass)
        if name not in found.icons:
            msg = f"There is no icon {name} in {LOCAL_ICONS_FOLDER}."
            raise LocalIconWriteError(NOT_FOUND, msg)

        new_name = change.new_name
        if new_name is not None and new_name != name:
            if not is_icon_name(new_name):
                msg = (
                    f"{new_name} is not a name an icon can have: lower case "
                    "letters, digits, and hyphens between words."
                )
                raise LocalIconWriteError(INVALID_NAME, msg)
            if new_name in found.icons:
                msg = f"There is an icon {new_name} already."
                raise LocalIconWriteError(NAME_TAKEN, msg)
            # An old name of another icon is still in use by that one.
            if found.aliases.get(new_name, name) != name:
                msg = (
                    f"{new_name} is an old name of {found.aliases[new_name]}, "
                    "and still draws that icon."
                )
                raise LocalIconWriteError(NAME_TAKEN, msg)
            # A file that cannot be used is still somebody's file.
            if any(file.lower() == f"{new_name}.svg" for file in found.unusable):
                msg = f"There is a file called {new_name}.svg already."
                raise LocalIconWriteError(NAME_TAKEN, msg)

        reader = hass.data[DATA_LOCAL_ICONS]
        await hass.async_add_executor_job(
            _change_file, reader.folder, found.files[name], name, change
        )
        found = await _async_read_again(hass)

    final = new_name or name
    if (icon := found.icons.get(final)) is None:
        msg = f"Spook wrote {final}.svg, but cannot read it back."
        raise LocalIconWriteError(NOT_WRITTEN, msg)
    return final, icon


async def async_delete_local_icon(hass: HomeAssistant, name: str) -> None:
    """Remove the file of a `my:` icon.

    Raises `LocalIconWriteError` with why, for one that is not removed.
    """
    async with _lock(hass):
        found = await async_get_local_icons(hass)
        if name not in found.icons:
            msg = f"There is no icon {name} in {LOCAL_ICONS_FOLDER}."
            raise LocalIconWriteError(NOT_FOUND, msg)

        reader = hass.data[DATA_LOCAL_ICONS]
        await hass.async_add_executor_job(
            _delete_file, reader.folder / found.files[name]
        )
        await _async_read_again(hass)
