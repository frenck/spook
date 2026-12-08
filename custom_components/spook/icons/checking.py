"""Spook - Your homie. Telling an icon the frontend has from one it does not.

An `mdi:` icon is drawn from a list of names the frontend ships with, read
from files of its own. A name that is not on that list is drawn as nothing at
all: no error, no log, just an empty spot where the icon should be.

The list is read from the frontend Home Assistant has installed, so it is
always the one the browser gets, at the version it gets. Removed icons stay
on that list while the frontend still draws them, so being on it is exactly
being drawn.

A `spook:` icon is drawn by Spook's dashboard bundle, from the names in
`icon_sets/spook/`, a file a family, generated with the drawings. Only when
that bundle was built: without it nothing on the page knows the prefix.

A `my:` icon is drawn by that same bundle, from the SVG files in
`spook/icons/` of the configuration. Judged when the bundle is there and
that folder exists: without the folder, nobody asked for the set.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
import importlib
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import CONF_ACTION, CONF_ENABLED, CONF_SERVICE
from homeassistant.helpers.service import async_get_all_descriptions
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER, SPOOK_ROOT
from ..frontend.dashboard_bundle import async_has_dashboard_bundle
from ..references.attribute_checking import suggest_name
from ..references.extraction import VALUE_KEYS
from ..repairs import CouldNotLook
from .local_icons import LOCAL_ICONS_FOLDER, LOCAL_PREFIX, async_get_local_icons

if TYPE_CHECKING:
    import asyncio
    from collections.abc import Iterable, Iterator

    from homeassistant.core import HomeAssistant

# The prefixes judged. The frontend reads `hass`, `hassio` and `hademo` from
# the same list as `mdi`, but those are older names Spook leaves alone. Every
# other prefix is a set of icons somebody added, which Spook has no list of,
# apart from its own.
MDI_PREFIX: Final = "mdi"
SPOOK_PREFIX: Final = "spook"

# Spook's own icons, one file a family, written by `design/icons/icons.py`.
_SPOOK_ICONS: Final = SPOOK_ROOT / "icon_sets" / "spook"

# Logos the frontend draws under the MDI prefix from its own code, not from
# the list. Kept in sync with `CUSTOM_ICONS` in its `ha-icon.ts`.
_FRONTEND_OWN_ICONS: Final = frozenset(
    {"esphome", "home-assistant", "matter", "mqtt", "music-assistant"}
)

# What a template or a card's own variables turn into is not known until they
# run. Jinja, button-card's `[[[ ]]]`, decluttering-card's `[[ ]]` and
# config-template-card's `${ }`.
_TEMPLATE_MARKERS: Final = ("{{", "{%", "{#", "[[", "${")

# How an action's description says a field takes an icon.
_ICON_SELECTOR: Final = "icon"

# Where a step keeps what it hands to its action. `data_template` is the old
# name, still read by Home Assistant.
_ACTION_DATA_KEYS: Final = ("data", "data_template")

DATA_MDI_ICONS: HassKey[asyncio.Future[MdiIcons | None]] = HassKey("spook_mdi_icons")


@dataclass(frozen=True, slots=True)
class MdiIcons:
    """The Material Design Icons the installed frontend draws."""

    version: str
    names: frozenset[str]

    # The names of the `spook:` icons, or None while nothing draws them: the
    # prefix is then left alone, like any other set somebody added.
    spook_names: frozenset[str] | None = None

    # The names of the icons in `spook/icons/`, and those of the files there
    # that cannot be one. None while nothing draws them, or there is no such
    # folder: the prefix is then left alone.
    local_names: frozenset[str] | None = None
    local_unusable_names: frozenset[str] = frozenset()

    # Worked out once per `mdi:` name. Looking for the closest of thousands
    # of names takes a moment, and the same mistake shows up round after round.
    suggestions: dict[str, str | None] = field(default_factory=dict, compare=False)

    def unknown_name(self, icon: Any) -> str | None:
        """Return the name of an `mdi:` icon the frontend does not draw.

        Read the way the frontend reads it: split on colons, the first part
        the prefix and the second the name. Anything after a second colon is
        dropped, so `mdi:lightbulb:old` is drawn as a lightbulb.
        """
        if not isinstance(icon, str) or any(
            marker in icon for marker in _TEMPLATE_MARKERS
        ):
            return None

        prefix, _, rest = icon.partition(":")
        name = rest.split(":", 1)[0]

        # Without a name the frontend draws nothing, and does not look.
        if not name:
            return None

        # Spook's own sets, while there is a list of them to judge by.
        known = {SPOOK_PREFIX: self.spook_names, LOCAL_PREFIX: self.local_names}
        if (names := known.get(prefix)) is not None:
            return None if name in names else name

        if prefix != MDI_PREFIX:
            return None

        if name in self.names or name in _FRONTEND_OWN_ICONS:
            return None

        return name

    def describe(self, icon: str) -> str:
        """Return an unknown icon for an issue, with its likely meaning."""
        name = self.unknown_name(icon)
        if (
            name is not None
            and self.spook_names is not None
            and icon.startswith(f"{SPOOK_PREFIX}:")
        ):
            # The issue speaks of Material Design Icons, so say whose it is.
            # A dozen names: no need to work it out ahead.
            if (suggestion := suggest_name(name, self.spook_names)) is None:
                return f"`{icon}` (not one of Spook's icons)"
            return (
                f"`{icon}` (not one of Spook's icons, "
                f"did you mean `{SPOOK_PREFIX}:{suggestion}`?)"
            )

        if (
            name is not None
            and self.local_names is not None
            and icon.startswith(f"{LOCAL_PREFIX}:")
        ):
            return _describe_local(
                icon, name, self.local_names, self.local_unusable_names
            )

        if name is None or (suggestion := self.suggestions.get(name)) is None:
            return f"`{icon}`"
        return f"`{icon}` (did you mean `{MDI_PREFIX}:{suggestion}`?)"


def _describe_local(
    icon: str, name: str, names: frozenset[str], unusable: frozenset[str]
) -> str:
    """Return an unknown `my:` icon for an issue, and why."""
    if name in unusable:
        return (
            f"`{icon}` (its file in `{LOCAL_ICONS_FOLDER}` cannot be used, "
            "Spook raised a repair about it)"
        )

    # A few hundred names at most: no need to work it out ahead.
    if (suggestion := suggest_name(name, names)) is None:
        return f"`{icon}` (there is no `{name}.svg` in `{LOCAL_ICONS_FOLDER}`)"
    return (
        f"`{icon}` (there is no `{name}.svg` in `{LOCAL_ICONS_FOLDER}`, "
        f"did you mean `{LOCAL_PREFIX}:{suggestion}`?)"
    )


def frontend_static_folder() -> Path | None:
    """Return the static folder of the installed frontend, if there is one."""
    try:
        frontend = importlib.import_module("hass_frontend")
        return Path(frontend.where()) / "static"
    except ImportError, AttributeError, TypeError:
        return None


def _load_mdi_icons() -> MdiIcons | None:
    """Read the icons the installed frontend draws, or None if it cannot say.

    A frontend built for development leaves the list out, and an incomplete
    list would turn every icon it misses into a finding. So anything less
    than all of it means nothing is judged.
    """
    if (static := frontend_static_folder()) is None:
        LOGGER.debug("Spook found no frontend, so icons are not checked")
        return None

    folder = static / "mdi"
    names: set[str] = set()
    try:
        metadata = json.loads((folder / "iconMetadata.json").read_text("utf-8"))
        version = str(metadata["version"])
        for part in metadata["parts"]:
            chunk = json.loads((folder / f"{part['file']}.json").read_text("utf-8"))
            # The frontend's build never writes an empty part, so one is
            # broken, and the names it should hold would all look unknown.
            if not isinstance(chunk, dict) or not chunk:
                return None
            names.update(chunk)
    except OSError, ValueError, KeyError, TypeError:
        LOGGER.debug("Spook could not read the frontend icons, so none are checked")
        return None

    if not names:
        return None

    return MdiIcons(
        version=version, names=frozenset(names), spook_names=_load_spook_icons()
    )


def _load_spook_icons() -> frozenset[str] | None:
    """Read the names of Spook's own icons, or None if they cannot be read."""
    # Not one file is as unreadable as a broken one: no name can be told.
    if not (families := sorted(_SPOOK_ICONS.glob("*.json"))):
        LOGGER.debug("Spook could not find its own icons, so those are not checked")
        return None
    try:
        # Each a name with its keywords. The notice that it is generated is
        # no name: a name never starts with an underscore.
        return frozenset(
            name
            for family in families
            for name in json.loads(family.read_text("utf-8"))
            if not name.startswith("_")
        )
    except OSError, ValueError, TypeError:
        LOGGER.debug("Spook could not read its own icons, so those are not checked")
        return None


async def async_get_mdi_icons(hass: HomeAssistant) -> MdiIcons | None:
    """Return the icons the installed frontend draws, or None if unknown.

    Read once, in the executor: it is a few dozen files. The frontend cannot
    change without a restart, so neither can the answer.
    """
    if (loading := hass.data.get(DATA_MDI_ICONS)) is None:
        loading = hass.async_add_executor_job(_load_mdi_icons)
        hass.data[DATA_MDI_ICONS] = loading
    return await loading


async def async_require_mdi_icons(hass: HomeAssistant) -> MdiIcons:
    """Return the icons the installed frontend draws, for a repair to judge by.

    Without them there is nothing to tell an icon by, while what a repair
    reported before may well still be wrong. So the round could not look,
    rather than found nothing. A frontend built for development has no list
    at all, and never will until it is replaced.
    """
    if (icons := await async_get_mdi_icons(hass)) is None:
        msg = "The icons of the frontend could not be read"
        raise CouldNotLook(msg)

    # Spook's own icons are drawn by its dashboard bundle. A checkout nobody
    # built has none, and there the prefix is like any set somebody added.
    if not await async_has_dashboard_bundle(hass):
        return replace(icons, spook_names=None)

    # There, but without its names, what a repair reported about them may well
    # still be wrong: the round could not look, rather than found nothing.
    if icons.spook_names is None:
        msg = "The names of Spook's own icons could not be read"
        raise CouldNotLook(msg)

    # The folder can change at any moment, so it is read for every round.
    # Only what changed is read again, so that is cheap.
    try:
        local = await async_get_local_icons(hass)
    except OSError as err:
        msg = f"The icons in {LOCAL_ICONS_FOLDER} could not be read"
        raise CouldNotLook(msg) from err

    if not local.folder_exists:
        return icons
    # An old name of a renamed icon still draws it: no unknown icon.
    return replace(
        icons,
        local_names=frozenset(local.icons) | frozenset(local.aliases),
        local_unusable_names=local.unusable_names,
    )


def _suggestions(names: Iterable[str], known: frozenset[str]) -> dict[str, str | None]:
    """Return the closest known name for each, when it is near certain."""
    return {name: suggest_name(name, known) for name in names}


async def async_icon_fields(hass: HomeAssistant) -> dict[str, frozenset[str]]:
    """Return, per action, the fields that take an icon.

    Only what an action says takes one, with an icon selector in its
    description. A field that is merely called `icon` can be anything: the
    notifications of `html5` and `ntfy` take a picture's address there.
    """
    descriptions = await async_get_all_descriptions(hass)
    return {
        f"{domain}.{service}": fields
        for domain, services in descriptions.items()
        for service, description in services.items()
        if (fields := frozenset(_icon_fields(description.get("fields") or {})))
    }


def _icon_fields(fields: Mapping[str, Any]) -> Iterator[str]:
    """Yield the fields with an icon selector, from inside sections too."""
    for name, spec in fields.items():
        if not isinstance(spec, Mapping):
            continue
        if isinstance(nested := spec.get("fields"), Mapping):
            yield from _icon_fields(nested)
        elif isinstance(selector := spec.get("selector"), Mapping) and (
            _ICON_SELECTOR in selector
        ):
            yield name


def icons_in_actions(
    config: Any, icon_fields: Mapping[str, frozenset[str]]
) -> set[str]:
    """Return the icons that the actions in a configuration hand over.

    Walks the configuration as written, so every kind of nested block is
    covered without naming them. A step that is turned off never runs, so
    neither does anything inside it. Variables, event data and the rest of
    what only holds values are not walked: a mapping in there shaped like a
    step is data somebody hands over, not something that runs.
    """
    icons: set[str] = set()

    if isinstance(config, list):
        for item in config:
            icons |= icons_in_actions(item, icon_fields)
        return icons

    if not isinstance(config, Mapping) or config.get(CONF_ENABLED) is False:
        return icons

    action = config.get(CONF_ACTION, config.get(CONF_SERVICE))
    for key in _ACTION_DATA_KEYS:
        if not isinstance(action, str) or not isinstance(
            data := config.get(key), Mapping
        ):
            continue
        # Lowered, the way Home Assistant reads an action name.
        for field_name in icon_fields.get(action.lower(), ()):
            if isinstance(icon := data.get(field_name), str):
                icons.add(icon)

    for key, value in config.items():
        if key not in VALUE_KEYS:
            icons |= icons_in_actions(value, icon_fields)

    return icons


def icons_of_automation(
    config: Any, icon_fields: Mapping[str, frozenset[str]]
) -> set[str]:
    """Return the icons the actions of an automation hand over."""
    if not isinstance(config, Mapping):
        return set()
    return icons_in_actions(config.get("actions", config.get("action")), icon_fields)


def icons_of_script(config: Any, icon_fields: Mapping[str, frozenset[str]]) -> set[str]:
    """Return the icon of a script itself, and those its actions hand over."""
    if not isinstance(config, Mapping):
        return set()

    icons = icons_in_actions(config.get("sequence"), icon_fields)
    if isinstance(own_icon := config.get("icon"), str):
        icons.add(own_icon)
    return icons


async def async_suggest(
    hass: HomeAssistant, icons: MdiIcons, found: Iterable[str]
) -> None:
    """Work out what each unknown icon most likely meant, before describing it.

    In the executor: comparing a name against every icon takes long enough to
    be noticed on the event loop, and a round can have a few.
    """
    names = {
        name
        for icon in found
        if icon.startswith(f"{MDI_PREFIX}:")
        and (name := icons.unknown_name(icon)) is not None
        and name not in icons.suggestions
    }
    if not names:
        return

    icons.suggestions.update(
        await hass.async_add_executor_job(_suggestions, names, icons.names)
    )
