"""Spook - Your homie. Remembering what somebody set for Spook."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import timedelta
import re
from typing import TYPE_CHECKING, Any, Final, Literal

from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    floor_registry as fr,
)
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.signal_type import SignalType

from ..const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

STORAGE_KEY = f"{DOMAIN}.settings"
STORAGE_VERSION = 1

# Switching off a handful of rules in a row is one write rather than a
# handful, and nothing rides on the file being a few seconds behind.
_SAVE_DELAY = 5

DATA_SETTINGS: HassKey[Settings] = HassKey("spook_settings")

#: Sent after a rule was switched off or on, with the IDs of the rules that
#: changed. Not sent for a change that changed nothing.
SIGNAL_RULES_CHANGED: SignalType[frozenset[str]] = SignalType(f"{DOMAIN}_rules_changed")

#: Sent after Spook remembered another label as its own, with its ID.
SIGNAL_EXCLUSION_LABEL_CHANGED: SignalType[str] = SignalType(
    f"{DOMAIN}_exclusion_label_changed"
)

#: What Spook's own exclusion list holds, each by the ID Home Assistant knows
#: it by: entities, devices, areas and floors, dashboards by their URL path
#: (the default one is `lovelace`), and config entries. And each by the ID
#: the one rule about it files its issue under: a blueprint as
#: `domain:path`, an Assist pipeline, a label, a notify service by the
#: `<name>` in `notify.<name>`, a dashboard resource as `type|target`, and
#: a folder in `www` by its name, `.` for the files straight in it.
type ExclusionKind = Literal[
    "entity",
    "device",
    "area",
    "floor",
    "dashboard",
    "config_entry",
    "blueprint",
    "assist_pipeline",
    "label",
    "notify_service",
    "dashboard_resource",
    "www_folder",
]

EXCLUSION_KINDS: Final[tuple[ExclusionKind, ...]] = (
    "entity",
    "device",
    "area",
    "floor",
    "dashboard",
    "config_entry",
    "blueprint",
    "assist_pipeline",
    "label",
    "notify_service",
    "dashboard_resource",
    "www_folder",
)

#: Sent after something went on or off Spook's own exclusion list, or moved
#: on it with a rename, with its kind. Not sent for a change that changed
#: nothing.
SIGNAL_EXCLUSIONS_CHANGED: SignalType[ExclusionKind] = SignalType(
    f"{DOMAIN}_exclusions_changed"
)

#: Sent after a device went on or off X-ray's list of what is meant to be
#: always on, with its device ID. Not sent for a change that changed nothing.
SIGNAL_ALWAYS_ON_MEANT_CHANGED: SignalType[str] = SignalType(
    f"{DOMAIN}_always_on_meant_changed"
)

#: Sent after a floor or an area was marked outside, or no longer, with its
#: kind and ID. Not sent for a change that changed nothing.
SIGNAL_OUTSIDE_CHANGED: SignalType[OutsideKind, str] = SignalType(
    f"{DOMAIN}_outside_changed"
)

#: Sent after a check of Spook's happiness was switched off, or on again. Not
#: sent for a change that changed nothing.
SIGNAL_HAPPINESS_CHECKS_CHANGED: SignalType[()] = SignalType(
    f"{DOMAIN}_happiness_checks_changed"
)

#: Sent after one of Spook's own settings changed, like the level a
#: battery counts as low at, discovery switched off, or where VS Code may
#: connect from. Not sent for a change that changed nothing.
SIGNAL_SETTINGS_CHANGED: SignalType[()] = SignalType(f"{DOMAIN}_settings_changed")


@dataclass(frozen=True, slots=True)
class NumberSetting:
    """A setting that is a whole number: its default, and what it can be."""

    default: int
    lowest: int
    highest: int


#: Forever once shipped, each of them: a frontend asks for them by name, and
#: they are the keys on disk.
#:
#: A battery at or below this percentage is low.
LOW_BATTERY_LEVEL: Final = "low_battery_level"
#: Days a custom integration nothing uses is left alone after its install.
UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: Final = "unused_custom_integrations_grace_days"
#: Days a new area, floor or label, or a blueprint added or edited, is left
#: alone before the tidiness repairs judge it: time to finish setting it up.
TIDINESS_GRACE_DAYS: Final = "tidiness_grace_days"
#: Hours a low battery, an offline Zigbee, Z-Wave or Matter device, a waiting
#: restart or reboot, or an integration that keeps retrying is left alone
#: before it costs Spook's happiness.
HAPPINESS_COUNTS_AFTER_HOURS: Final = "happiness_counts_after_hours"
#: Minutes an integration that failed to set up, or one that keeps retrying,
#: is left alone before it shows on the failed integrations card. A failed
#: one costs Spook's happiness after these minutes too.
FAILED_INTEGRATIONS_AFTER_MINUTES: Final = "failed_integrations_after_minutes"
#: Days the automatic backup can be later than its schedule before it is
#: overdue and costs Spook's happiness.
BACKUP_LATE_DAYS: Final = "backup_late_days"

#: Every setting that is a whole number. Adding one here is all it takes to
#: store it, read it back, change it over the websocket and send it along.
NUMBER_SETTINGS: Final[Mapping[str, NumberSetting]] = {
    # The one number in Core (`components/homekit/const.py:81`), and the one
    # the frontend's maintenance view uses (`maintenance-view-strategy.ts:41`).
    # At 0 nothing would ever be low, at 100 everything always is.
    LOW_BATTERY_LEVEL: NumberSetting(default=20, lowest=1, highest=99),
    # A week to put a fresh install to use. Up to a year, for who installs
    # things to set them up some day. At 0 there is no grace: the first look
    # that finds it unused says so.
    UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: NumberSetting(
        default=7, lowest=0, highest=365
    ),
    # A day, so setting something up and filling it in after lunch earns no
    # repair in between. Up to a month, for who builds the house in stages.
    # Days, not hours: these repairs look once a day. At 0 there is no grace:
    # a new area, floor or label has them look, and that look reports it.
    TIDINESS_GRACE_DAYS: NumberSetting(default=1, lowest=0, highest=30),
    # A day, so an evening of a low battery or a device that is off is
    # somebody who has not got to it yet. Up to a week, for a home that is
    # looked after on the weekend. Hours: the happiness reads every five
    # minutes. At 0 a finding counts at the first look that sees it.
    HAPPINESS_COUNTS_AFTER_HOURS: NumberSetting(default=24, lowest=0, highest=168),
    # A quarter of an hour: Home Assistant waits ten minutes at most between
    # attempts (`config_entries.py:152`), so by then it tried and failed
    # several times, and somebody still setting one up had the time. Up to a
    # day, for a home that does not need to know before tomorrow.
    FAILED_INTEGRATIONS_AFTER_MINUTES: NumberSetting(
        default=15, lowest=1, highest=1440
    ),
    # A day: a run missed while the home was off is caught up the next day.
    # Up to a month, for a home that is backed up by hand in between.
    BACKUP_LATE_DAYS: NumberSetting(default=1, lowest=1, highest=30),
}

#: A battery at or below this percentage is low, unless somebody set another.
DEFAULT_LOW_BATTERY_LEVEL: Final = NUMBER_SETTINGS[LOW_BATTERY_LEVEL].default

#: Forever once shipped, like the numbers above.
#:
#: Whether Spook listens, on the network, over Bluetooth and to infrared
#: receivers, for devices that need an integration Home Assistant does not
#: have set up.
DISCOVERY: Final = "discovery"
#: Whether Spook's panel has an item in Home Assistant's sidebar, for every
#: administrator. Without it, the panel is still behind the gear on Spook's
#: card in Settings.
PANEL_IN_SIDEBAR: Final = "panel_in_sidebar"
#: Whether X-ray has an item of its own in Home Assistant's sidebar, for
#: every administrator. Without it, X-ray is still a tab of Spook's panel.
XRAY_IN_SIDEBAR: Final = "xray_in_sidebar"

#: Every setting that is a switch, with where it is until somebody flips
#: it. Adding one here is all it takes to store it, read it back, change it
#: over the websocket and send it along.
SWITCH_SETTINGS: Final[Mapping[str, bool]] = {
    # On: a device that needs a custom integration is only found by who
    # listens for it. It listens, so somebody can say no.
    DISCOVERY: True,
    # On: the gear on Spook's card is three pages deep. Each person can
    # still hide the item with Home Assistant's own sidebar editing.
    PANEL_IN_SIDEBAR: True,
    # Off: X-ray is a tab of Spook's panel, one select away from its item.
    # A second item in every administrator's sidebar is for who asks for it.
    # A default is never written down, so a home that never touched it
    # follows this one, and a home that switches it on keeps it on.
    XRAY_IN_SIDEBAR: False,
}

#: What a browser tab says in place of "Home Assistant", and the name of
#: Home Assistant installed as an app. Not set: "Home Assistant".
BROWSER_TAB_TITLE: Final = "browser_tab_title"
#: The image a browser tab shows, and the icon of Home Assistant installed
#: as an app: one uploaded in Spook's panel, by the ID Home Assistant's
#: image upload keeps it under. Not set: Home Assistant's own.
BROWSER_TAB_ICON: Final = "browser_tab_icon"

#: Long enough for "Beach house, upstairs tablet", short enough to leave
#: room for the name of the page in a tab.
BROWSER_TAB_TITLE_LONGEST: Final = 64

# What Home Assistant's image upload names an image by: 32 hexadecimal
# characters, from `secrets.token_hex(16)`.
_IMAGE_ID: Final = re.compile(r"[0-9a-f]{32}")


def check_browser_tab_title(title: str) -> str:
    """Return the title as Spook keeps it, or raise `ValueError` with why not.

    One line of text: it goes into a tab, and into the name of an app.
    """
    title = title.strip()
    if len(title) > BROWSER_TAB_TITLE_LONGEST:
        msg = f"A title is {BROWSER_TAB_TITLE_LONGEST} characters at most"
        raise ValueError(msg)

    if not title.isprintable():
        msg = "A title is one line of plain text"
        raise ValueError(msg)

    return title


def check_browser_tab_icon(image_id: str) -> str:
    """Return the image ID as Spook keeps it, or raise `ValueError` with why not.

    Only the shape of it. Whether Home Assistant holds that image, and whether
    it is Spook's, is for who sets it to check: that needs `hass`.
    """
    image_id = image_id.strip()
    if not _IMAGE_ID.fullmatch(image_id):
        msg = "An icon is an image uploaded in Spook's panel"
        raise ValueError(msg)

    return image_id


@dataclass(frozen=True, slots=True)
class ChoiceSetting:
    """A setting that is one of a few choices: its default, and the choices."""

    default: str
    choices: tuple[str, ...]


#: Forever once shipped, the key and each choice: a frontend asks for them by
#: name, and they are what is on disk.
#:
#: Where VS Code may connect to this home from, with Spook's extension:
#: `anywhere`, from the home's own network and its Tailscale
#: (`home_network_tailscale`), only from the home's own network
#: (`home_network`), or `nowhere`. Studio Code Server and the terminal of VS
#: Code in the home connect from the home's own network. See
#: `ectoplasms/spook/editor/access.py`.
VSCODE_ACCESS: Final = "vscode_access"
VSCODE_ANYWHERE: Final = "anywhere"
VSCODE_HOME_NETWORK_TAILSCALE: Final = "home_network_tailscale"
VSCODE_HOME_NETWORK: Final = "home_network"
VSCODE_NOWHERE: Final = "nowhere"

#: Every setting that is one of a few choices. Same as the numbers: adding
#: one here is all it takes to store it, read it back, change it over the
#: websocket and send it along.
CHOICE_SETTINGS: Final[Mapping[str, ChoiceSetting]] = {
    # The home network: who wants to connect from elsewhere opens that up.
    VSCODE_ACCESS: ChoiceSetting(
        default=VSCODE_HOME_NETWORK,
        choices=(
            VSCODE_ANYWHERE,
            VSCODE_HOME_NETWORK_TAILSCALE,
            VSCODE_HOME_NETWORK,
            VSCODE_NOWHERE,
        ),
    ),
}


#: Every setting that is text, with what makes it one Spook can use. Same as
#: the numbers: adding one here is all it takes to store it, read it back,
#: change it over the websocket and send it along. Not set is `None`.
TEXT_SETTINGS: Final[Mapping[str, Callable[[str], str]]] = {
    BROWSER_TAB_TITLE: check_browser_tab_title,
    BROWSER_TAB_ICON: check_browser_tab_icon,
}

_ENABLED = "enabled"
_EXCLUSION_LABEL_ID = "exclusion_label_id"
_EXCLUSIONS = "exclusions"
_ICON_UPLOADS = "browser_tab_icon_uploads"

#: Forever once shipped, it is the key on disk: the devices somebody said are
#: meant to be always on, like the fridge, by device ID. X-ray puts them
#: after the others in Always on.
ALWAYS_ON_MEANT: Final = "always_on_meant"

#: Forever once shipped, it is the key on disk: the floors and areas
#: somebody marked as outside, like the garden, the shed or the balcony,
#: each by its ID under its kind. An area on a floor marked outside is
#: outside too, see `house/outside.py`.
OUTSIDE: Final = "outside"

#: What can be marked outside: a floor, or an area.
type OutsideKind = Literal["floor", "area"]

OUTSIDE_KINDS: Final[tuple[OutsideKind, ...]] = ("floor", "area")

# Each kind of place under its own key on disk, forever once shipped.
_OUTSIDE_KEYS: Final[Mapping[OutsideKind, str]] = {
    "floor": "floors",
    "area": "areas",
}

#: Forever once shipped, it is the key on disk: the ideas of Spook's idea
#: catalogue somebody said they do not want, by the ID of the idea. Spook's
#: AI tools leave them out of what they suggest.
IDEAS_NOT_WANTED: Final = "ideas_not_wanted"

#: Forever once shipped, it is the key on disk: the checks of Spook's
#: happiness somebody switched off, by their key. Not Spook's own rules: those
#: are switched as rules.
HAPPINESS_CHECKS_OFF: Final = "happiness_checks_off"

#: Forever once shipped, it is the key on disk: what AI agents may do in this
#: house with Spook's tools. Only what differs from everything on is kept.
AGENT_TOOLS: Final = "agent_tools"
_GROUPS_OFF = "groups_off"
_TOOLS_OFF = "tools_off"
_LOOK_ONLY = "look_only"
_INSTRUCTIONS = "instructions"
_ASK_CREDIT = "ask_credit"

#: Long enough for a page of house rules.
AGENT_INSTRUCTIONS_LONGEST: Final = 2000


@dataclass(frozen=True, slots=True)
class AgentTools:
    """What AI agents may do in this house with Spook's tools.

    What is off, not what is on: a tool or group a later Spook adds is on
    until somebody switches it off. A name Spook does not know is no harm,
    it matches nothing, and is kept: a tool that failed to load this run is
    still switched off once it loads fine again.
    """

    #: The groups of tools switched off, by their key.
    groups_off: frozenset[str] = field(default_factory=frozenset)
    #: The tools switched off one by one, by their name, like `spook__notes`.
    tools_off: frozenset[str] = field(default_factory=frozenset)
    #: Whether agents only get the tools that look, never one that changes.
    look_only: bool = False
    #: What the people of this house tell agents. Empty is nothing.
    instructions: str = ""
    #: Whether Spook asks agents to say when it helped, in the prompt and in
    #: every answer of a tool.
    ask_credit: bool = True


def check_agent_instructions(text: str) -> str:
    """Return the instructions as Spook keeps them, or raise `ValueError` with why not."""
    text = text.strip()
    if len(text) > AGENT_INSTRUCTIONS_LONGEST:
        msg = f"Instructions are {AGENT_INSTRUCTIONS_LONGEST} characters at most"
        raise ValueError(msg)

    return text


def _read_rules(stored: object) -> dict[str, dict[str, Any]]:
    """Return the settings per rule, read back from disk, minus what makes no sense.

    The file can be edited by hand, or come back from an old backup. Whatever
    is in it, Spook sets up, and a rule it cannot read the setting of is on.

    Rules Spook does not know of are kept. A repair that failed to load this
    run is not known either, and forgetting it was switched off would bring
    it back on with the next Spook that loads it fine.
    """
    rules = stored.get("rules") if isinstance(stored, Mapping) else None
    if not isinstance(rules, Mapping):
        if stored is not None:
            LOGGER.debug("Spook could not read its settings, starting over")
        return {}

    read: dict[str, dict[str, Any]] = {}
    dropped = 0
    for rule_id, rule in rules.items():
        if not isinstance(rule_id, str) or not isinstance(rule, Mapping):
            dropped += 1
            continue

        # On is what a rule is without a word about it, so only off is kept,
        # and anything that is not a plain yes or no is no word at all.
        setting = dict(rule)
        enabled = setting.pop(_ENABLED, True)
        if enabled is False:
            setting[_ENABLED] = False
        elif enabled is not True:
            dropped += 1

        if setting:
            read[rule_id] = setting

    if dropped:
        LOGGER.debug("Spook dropped %s settings it could not read", dropped)

    return read


def _read_exclusion_label_id(stored: object) -> str | None:
    """Return the ID of Spook's label, read back from disk, if it makes sense.

    A file from before Spook had a label has none, and neither has one that
    holds anything but a plain string there. Spook then looks for its label
    again, and finds it by its name if it is still there.
    """
    label_id = stored.get(_EXCLUSION_LABEL_ID) if isinstance(stored, Mapping) else None
    if label_id is not None and not isinstance(label_id, str):
        LOGGER.debug("Spook could not read the ID of its label, looking again")
        return None

    return label_id or None


def _read_numbers(stored: object) -> dict[str, int]:
    """Return every setting that is a whole number, read back from disk.

    The default for one without a value, or with one Spook cannot use: a
    setting is a whole number, and one outside what it can be is no value.
    """
    read: dict[str, int] = {}
    for key, setting in NUMBER_SETTINGS.items():
        value = stored.get(key) if isinstance(stored, Mapping) else None
        if value is None:
            read[key] = setting.default
            continue

        if (
            not isinstance(value, int)
            or isinstance(value, bool)
            or not setting.lowest <= value <= setting.highest
        ):
            LOGGER.debug("Spook could not read its %s, using the default", key)
            read[key] = setting.default
            continue

        read[key] = value

    return read


def _read_switches(stored: object) -> dict[str, bool]:
    """Return every setting that is a switch, read back from disk.

    The default for one without a value, or with anything but a yes or a no.
    """
    read: dict[str, bool] = {}
    for key, default in SWITCH_SETTINGS.items():
        value = stored.get(key) if isinstance(stored, Mapping) else None
        if value is None:
            read[key] = default
            continue

        if not isinstance(value, bool):
            LOGGER.debug("Spook could not read its %s, using the default", key)
            read[key] = default
            continue

        read[key] = value

    return read


def _read_texts(stored: object) -> dict[str, str | None]:
    """Return every setting that is text, read back from disk.

    Not set for one without a value, or with one Spook would not take from
    a frontend either.
    """
    read: dict[str, str | None] = {}
    for key, check in TEXT_SETTINGS.items():
        value = stored.get(key) if isinstance(stored, Mapping) else None
        read[key] = None
        if value is None:
            continue

        if not isinstance(value, str):
            LOGGER.debug("Spook could not read its %s, leaving it unset", key)
            continue

        # Nothing but spaces is unset, same as from a frontend: no word about
        # that. Only text Spook would refuse is one it could not read.
        try:
            read[key] = check(value) or None
        except ValueError:
            LOGGER.debug("Spook could not read its %s, leaving it unset", key)

    return read


def _read_choices(stored: object) -> dict[str, str]:
    """Return every setting that is one of a few choices, read back from disk.

    The default for one without a value, or with one that is not a choice.
    """
    read: dict[str, str] = {}
    for key, setting in CHOICE_SETTINGS.items():
        value = stored.get(key) if isinstance(stored, Mapping) else None
        if value is None:
            read[key] = setting.default
            continue

        if value not in setting.choices:
            LOGGER.debug("Spook could not read its %s, using the default", key)
            read[key] = setting.default
            continue

        read[key] = value

    return read


def _read_icon_uploads(stored: object) -> set[str]:
    """Return the IDs of the images Spook uploaded as an icon, read back from disk.

    An ID that is not the shape of one is no ID Spook ever kept, so it is
    not Spook's to delete either.
    """
    uploads = stored.get(_ICON_UPLOADS) if isinstance(stored, Mapping) else None
    if uploads is None:
        return set()

    if not isinstance(uploads, list):
        LOGGER.debug("Spook could not read its uploaded icons, forgetting them")
        return set()

    read: set[str] = set()
    dropped = 0
    for image_id in uploads:
        if not isinstance(image_id, str) or not _IMAGE_ID.fullmatch(image_id):
            dropped += 1
            continue

        read.add(image_id)

    if dropped:
        LOGGER.debug("Spook dropped %s uploaded icons it could not read", dropped)

    return read


def _read_always_on_meant(stored: object) -> set[str]:
    """Return the devices meant to be always on, read back from disk.

    An ID that is not text is no device, and is dropped.
    """
    device_ids = stored.get(ALWAYS_ON_MEANT) if isinstance(stored, Mapping) else None
    if device_ids is None:
        return set()

    if not isinstance(device_ids, list):
        LOGGER.debug("Spook could not read what is meant to be on, forgetting it")
        return set()

    read = {
        device_id
        for device_id in device_ids
        if isinstance(device_id, str) and device_id
    }
    if dropped := sum(
        not isinstance(device_id, str) or not device_id for device_id in device_ids
    ):
        LOGGER.debug(
            "Spook dropped %s devices meant to be on it could not read", dropped
        )

    return read


def _read_outside(stored: object) -> dict[OutsideKind, set[str]]:
    """Return the floors and areas marked outside, read back from disk.

    An ID that is not text is no floor or area, and is dropped. One Home
    Assistant does not know, removed while Spook was off, is forgotten once
    Spook starts: see `async_setup_forgetting_what_is_removed`.
    """
    read: dict[OutsideKind, set[str]] = {kind: set() for kind in OUTSIDE_KINDS}
    outside = stored.get(OUTSIDE) if isinstance(stored, Mapping) else None
    if outside is None:
        return read

    if not isinstance(outside, Mapping):
        LOGGER.debug("Spook could not read what is outside, forgetting it")
        return read

    dropped = 0
    for kind, key in _OUTSIDE_KEYS.items():
        if (place_ids := outside.get(key)) is None:
            continue

        if not isinstance(place_ids, list):
            LOGGER.debug("Spook could not read the %s that are outside", key)
            continue

        for place_id in place_ids:
            if isinstance(place_id, str) and place_id:
                read[kind].add(place_id)
            else:
                dropped += 1

    if dropped:
        LOGGER.debug("Spook dropped %s places outside it could not read", dropped)

    return read


def _read_happiness_checks_off(stored: object) -> set[str]:
    """Return the checks of the happiness that are off, read back from disk.

    A key that is not text is no check, and is dropped. One the catalogue no
    longer knows is kept: a later Spook may know it again.
    """
    keys = stored.get(HAPPINESS_CHECKS_OFF) if isinstance(stored, Mapping) else None
    if keys is None:
        return set()

    if not isinstance(keys, list):
        LOGGER.debug("Spook could not read the checks that are off, forgetting them")
        return set()

    read = {key for key in keys if isinstance(key, str) and key}
    if dropped := sum(not isinstance(key, str) or not key for key in keys):
        LOGGER.debug("Spook dropped %s checks that are off it could not read", dropped)

    return read


def _read_ideas_not_wanted(stored: object) -> set[str]:
    """Return the ideas somebody does not want, read back from disk.

    An ID that is not text is no idea, and is dropped. One the catalogue no
    longer knows is kept: a later Spook may know it again.
    """
    idea_ids = stored.get(IDEAS_NOT_WANTED) if isinstance(stored, Mapping) else None
    if idea_ids is None:
        return set()

    if not isinstance(idea_ids, list):
        LOGGER.debug("Spook could not read the ideas nobody wants, forgetting them")
        return set()

    read = {idea_id for idea_id in idea_ids if isinstance(idea_id, str) and idea_id}
    if dropped := sum(
        not isinstance(idea_id, str) or not idea_id for idea_id in idea_ids
    ):
        LOGGER.debug("Spook dropped %s ideas nobody wants it could not read", dropped)

    return read


def _read_names(stored: object, what: str) -> frozenset[str]:
    """Return a list of names read back from disk, minus what is no name."""
    if stored is None:
        return frozenset()

    if not isinstance(stored, list):
        LOGGER.debug("Spook could not read the %s switched off for agents", what)
        return frozenset()

    read = frozenset(name for name in stored if isinstance(name, str) and name)
    if dropped := sum(not isinstance(name, str) or not name for name in stored):
        LOGGER.debug("Spook dropped %s %s it could not read", dropped, what)

    return read


def _read_agent_tools(stored: object) -> AgentTools:
    """Return what AI agents may do, read back from disk.

    Everything on for what is missing, or what Spook cannot read: an agent
    that suddenly gets less is a surprise, the way it was is not.
    """
    agent_tools = stored.get(AGENT_TOOLS) if isinstance(stored, Mapping) else None
    if agent_tools is None:
        return AgentTools()

    if not isinstance(agent_tools, Mapping):
        LOGGER.debug("Spook could not read what agents may do, starting over")
        return AgentTools()

    look_only = agent_tools.get(_LOOK_ONLY, False)
    if not isinstance(look_only, bool):
        LOGGER.debug("Spook could not read whether agents only look, they do not")
        look_only = False

    ask_credit = agent_tools.get(_ASK_CREDIT, True)
    if not isinstance(ask_credit, bool):
        LOGGER.debug("Spook could not read whether to ask for credit, it does")
        ask_credit = True

    return AgentTools(
        groups_off=_read_names(agent_tools.get(_GROUPS_OFF), "groups"),
        tools_off=_read_names(agent_tools.get(_TOOLS_OFF), "tools"),
        look_only=look_only,
        instructions=_read_instructions(agent_tools.get(_INSTRUCTIONS)),
        ask_credit=ask_credit,
    )


def _read_instructions(stored: object) -> str:
    """Return the instructions for agents read back from disk, or none.

    None for text Spook would not take from the panel either.
    """
    if stored is None:
        return ""

    if isinstance(stored, str):
        try:
            return check_agent_instructions(stored)
        except ValueError:
            pass

    LOGGER.debug("Spook could not read the instructions for agents, leaving them out")
    return ""


def _outside_to_save(outside: Mapping[OutsideKind, set[str]]) -> dict[str, Any]:
    """Return what goes on disk of what is outside: nothing while nothing is."""
    if not any(outside.values()):
        return {}

    return {
        OUTSIDE: {key: sorted(outside[kind]) for kind, key in _OUTSIDE_KEYS.items()}
    }


def _agent_tools_to_save(agent_tools: AgentTools) -> dict[str, Any]:
    """Return what goes on disk of what agents may do: only what is not on.

    Nothing at all while everything is on, so a later Spook that changes
    what on means finds nothing in its way.
    """
    data: dict[str, Any] = {}
    if agent_tools.groups_off:
        data[_GROUPS_OFF] = sorted(agent_tools.groups_off)

    if agent_tools.tools_off:
        data[_TOOLS_OFF] = sorted(agent_tools.tools_off)

    if agent_tools.look_only:
        data[_LOOK_ONLY] = True

    if agent_tools.instructions:
        data[_INSTRUCTIONS] = agent_tools.instructions

    if not agent_tools.ask_credit:
        data[_ASK_CREDIT] = False

    return {AGENT_TOOLS: data} if data else {}


def _switched(off: frozenset[str], switches: Mapping[str, bool]) -> frozenset[str]:
    """Return what is off once these are switched, by name: on is True."""
    switched_on = {name for name, on in switches.items() if on}
    switched_off = {name for name, on in switches.items() if not on}
    return (off - switched_on) | switched_off


def _check_switches(values: Mapping[str, Any]) -> dict[str, bool]:
    """Return switch settings as Spook stores them, or refuse them all.

    A key Spook does not have raises `ValueError`, anything but a yes or a
    no raises `TypeError`.
    """
    for key, value in values.items():
        if key not in SWITCH_SETTINGS:
            msg = f"Spook has no setting {key}"
            raise ValueError(msg)

        if not isinstance(value, bool):
            msg = f"{key} is on or off, not {value!r}"
            raise TypeError(msg)

    return dict(values)


def _check_numbers(values: Mapping[str, Any]) -> dict[str, int]:
    """Return whole number settings as Spook stores them, or refuse them all.

    A key Spook does not have, or a value outside what it can be, raises
    `ValueError`.
    """
    for key, value in values.items():
        if (setting := NUMBER_SETTINGS.get(key)) is None:
            msg = f"Spook has no setting {key}"
            raise ValueError(msg)

        if (
            not isinstance(value, int)
            or isinstance(value, bool)
            or not setting.lowest <= value <= setting.highest
        ):
            msg = (
                f"{key} is a whole number from {setting.lowest} to "
                f"{setting.highest}, not {value!r}"
            )
            raise ValueError(msg)

    return dict(values)


def _check_choices(values: Mapping[str, Any]) -> dict[str, str]:
    """Return settings that are one of a few choices as Spook stores them.

    Or refuse them all: a key Spook does not have, or a value that is not
    one of its choices, raises `ValueError`.
    """
    for key, value in values.items():
        if (setting := CHOICE_SETTINGS.get(key)) is None:
            msg = f"Spook has no setting {key}"
            raise ValueError(msg)

        if value not in setting.choices:
            msg = f"{key} is one of {', '.join(setting.choices)}, not {value!r}"
            raise ValueError(msg)

    return dict(values)


def _check_texts(values: Mapping[str, Any]) -> dict[str, str | None]:
    """Return text settings as Spook stores them, or refuse them all.

    `None` or nothing but spaces is unset. A key Spook does not have, or a
    value it cannot use, raises `ValueError`. Not text at all is one it
    cannot use: a caller that passes a list gets the same error as one that
    passes a title too long.
    """
    checked: dict[str, str | None] = {}
    for key, value in values.items():
        if (check := TEXT_SETTINGS.get(key)) is None:
            msg = f"Spook has no setting {key}"
            raise ValueError(msg)

        if value is None:
            checked[key] = None
            continue

        if not isinstance(value, str):
            # A value it cannot use, same as the others: one error to catch.
            msg = f"{key} is text, not {value!r}"
            raise ValueError(msg)  # noqa: TRY004

        checked[key] = check(value) if value.strip() else None

    return checked


def _read_exclusions(
    stored: object,
) -> tuple[dict[ExclusionKind, set[str]], dict[str, Any]]:
    """Return Spook's own exclusion list read back from disk, and what it skipped.

    Same as the rules: whatever is in the file, Spook sets up, and an ID it
    cannot read is not excluded.

    The second half is the kinds Spook does not know of, kept exactly as they
    are. A later Spook may exclude more kinds of things, and going back to
    this one for a while should not forget them.
    """
    exclusions = stored.get(_EXCLUSIONS) if isinstance(stored, Mapping) else None
    read: dict[ExclusionKind, set[str]] = {kind: set() for kind in EXCLUSION_KINDS}
    if exclusions is None:
        return read, {}

    if not isinstance(exclusions, Mapping):
        LOGGER.debug("Spook could not read its exclusions, starting over")
        return read, {}

    unknown = {
        kind: thing_ids
        for kind, thing_ids in exclusions.items()
        if kind not in EXCLUSION_KINDS
    }

    dropped = 0
    for kind in EXCLUSION_KINDS:
        if (thing_ids := exclusions.get(kind)) is None:
            continue

        if not isinstance(thing_ids, list):
            dropped += 1
            continue

        for thing_id in thing_ids:
            if isinstance(thing_id, str) and thing_id:
                read[kind].add(thing_id)
            else:
                dropped += 1

    if dropped:
        LOGGER.debug("Spook dropped %s exclusions it could not read", dropped)

    return read, unknown


class Settings:  # pylint: disable=too-many-instance-attributes,too-many-public-methods
    """What somebody set for Spook: its rules, its exclusions, and its label.

    A rule is one repair, named the way the repair names itself. Every rule
    is on unless somebody switched it off, so only those are written down.

    The exclusions are Spook's own list of what to keep out of its sight,
    by kind. An ID can be on it before there is anything by that ID, like
    an entity that is only there sometimes.

    The label is the other way to keep things out of Spook's sight,
    remembered by its ID. Somebody can rename it, and Spook still knows it.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, Any]] | None = None,
        stored: dict[str, Any] | None = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store
        self._rules = _read_rules(stored)
        self._exclusion_label_id = _read_exclusion_label_id(stored)
        self._exclusions, self._unknown_exclusions = _read_exclusions(stored)
        self._numbers = _read_numbers(stored)
        self._switches = _read_switches(stored)
        self._texts = _read_texts(stored)
        self._choices = _read_choices(stored)
        self._icon_uploads = _read_icon_uploads(stored)
        self._always_on_meant = _read_always_on_meant(stored)
        self._outside = _read_outside(stored)
        self._ideas_not_wanted = _read_ideas_not_wanted(stored)
        self._happiness_checks_off = _read_happiness_checks_off(stored)
        self._agent_tools = _read_agent_tools(stored)

        #: Since when nothing follows renames for the exclusion list: from
        #: loading it, and again from every time Spook stops following. Only
        #: a rename from then on is one the list missed.
        self.exclusions_unfollowed_since = dt_util.utcnow()

    @property
    def is_written_down(self) -> bool:
        """Return whether this is the copy that goes to disk."""
        return self._store is not None

    @property
    def exclusion_label_id(self) -> str | None:
        """Return the ID of Spook's label, or `None` before it made one.

        The ID stays when somebody removes the label. Spook made it once,
        and making it again would undo what they did.
        """
        return self._exclusion_label_id

    @callback
    def async_set_exclusion_label_id(self, label_id: str) -> None:
        """Remember the ID of Spook's label, and tell who follows it.

        Told, because nothing else says so. Home Assistant announced the
        label when it was made, before Spook knew its ID to remember, and a
        label that was already there is not announced at all.
        """
        if label_id == self._exclusion_label_id:
            return

        self._exclusion_label_id = label_id
        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_EXCLUSION_LABEL_CHANGED, label_id)

    @callback
    def excluded(self, kind: ExclusionKind) -> frozenset[str]:
        """Return the IDs of this kind on Spook's own exclusion list."""
        return frozenset(self._exclusions[kind])

    @callback
    def async_add_exclusion(self, kind: ExclusionKind, thing_id: str) -> None:
        """Put one on Spook's own exclusion list, and tell who follows it.

        One that is on it already is no change, and nobody is told.
        """
        if thing_id in self._exclusions[kind]:
            return

        self._exclusions[kind].add(thing_id)
        self._async_exclusions_changed(kind)

    @callback
    def async_remove_exclusion(self, kind: ExclusionKind, thing_id: str) -> None:
        """Take one off Spook's own exclusion list, and tell who follows it.

        One that is not on it is no change, and nobody is told.
        """
        if thing_id not in self._exclusions[kind]:
            return

        self._exclusions[kind].discard(thing_id)
        self._async_exclusions_changed(kind)

    @callback
    def async_rename_excluded_entity(
        self, old_entity_id: str, new_entity_id: str
    ) -> None:
        """Move an excluded entity along to the ID it was renamed to.

        Excluded was the entity, not the name it had. One write and one
        signal for the move, not one for each half of it.
        """
        entity_ids = self._exclusions["entity"]
        if old_entity_id not in entity_ids:
            return

        entity_ids.discard(old_entity_id)
        entity_ids.add(new_entity_id)
        self._async_exclusions_changed("entity")

    @callback
    def _async_exclusions_changed(self, kind: ExclusionKind) -> None:
        """Write the exclusion list down, and tell who follows it."""
        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_EXCLUSIONS_CHANGED, kind)

    @property
    def low_battery_level(self) -> int:
        """Return the percentage a battery counts as low at, or below."""
        return self._numbers[LOW_BATTERY_LEVEL]

    @property
    def happiness_counts_after(self) -> timedelta:
        """Return how long a finding of a waiting check lasts before it counts."""
        return timedelta(hours=self._numbers[HAPPINESS_COUNTS_AFTER_HOURS])

    @property
    def failed_integrations_after(self) -> timedelta:
        """Return how long an integration in trouble waits before it shows."""
        return timedelta(minutes=self._numbers[FAILED_INTEGRATIONS_AFTER_MINUTES])

    @property
    def backup_late(self) -> timedelta:
        """Return how late the automatic backup can be before it is overdue."""
        return timedelta(days=self._numbers[BACKUP_LATE_DAYS])

    @callback
    def number(self, key: str) -> int:
        """Return a setting that is a whole number, by its key."""
        return self._numbers[key]

    @callback
    def async_set_numbers(self, values: Mapping[str, int]) -> None:
        """Set whole number settings, and tell who follows them.

        The same as `async_set`, with only numbers.
        """
        self.async_set(numbers=values)

    @callback
    def switch(self, key: str) -> bool:
        """Return a setting that is a switch, by its key: whether it is on."""
        return self._switches[key]

    @callback
    def async_set_switches(self, values: Mapping[str, bool]) -> None:
        """Flip switch settings, and tell who follows them.

        The same as `async_set`, with only switches.
        """
        self.async_set(switches=values)

    @callback
    def text(self, key: str) -> str | None:
        """Return a setting that is text, by its key, or `None` while unset."""
        return self._texts[key]

    @callback
    def async_set_texts(self, values: Mapping[str, str | None]) -> None:
        """Set text settings, and tell who follows them.

        The same as `async_set`, with only texts.
        """
        self.async_set(texts=values)

    @callback
    def choice(self, key: str) -> str:
        """Return a setting that is one of a few choices, by its key."""
        return self._choices[key]

    @callback
    def async_set(
        self,
        *,
        numbers: Mapping[str, int] | None = None,
        switches: Mapping[str, bool] | None = None,
        texts: Mapping[str, str | None] | None = None,
        choices: Mapping[str, str] | None = None,
    ) -> None:
        """Set whole number, switch, text and choice settings, and tell who follows them.

        A text of `None` or nothing but spaces unsets it. All of them at once
        are one write and one signal. A value that already is what it is
        asked to be is no change, and nobody is told. A key Spook does not
        have, or a value it cannot use, raises `ValueError`, a switch that
        gets anything but a yes or a no raises `TypeError`, and nothing
        changes.
        """
        # Checked before anything changes: all of them, or none.
        checked_numbers = _check_numbers(numbers or {})
        checked_switches = _check_switches(switches or {})
        checked_texts = _check_texts(texts or {})
        checked_choices = _check_choices(choices or {})

        changed = False
        for key, number in checked_numbers.items():
            if self._numbers[key] != number:
                self._numbers[key] = number
                changed = True

        for key, flipped in checked_switches.items():
            if self._switches[key] != flipped:
                self._switches[key] = flipped
                changed = True

        for key, text in checked_texts.items():
            if self._texts[key] != text:
                self._texts[key] = text
                changed = True

        for key, picked in checked_choices.items():
            if self._choices[key] != picked:
                self._choices[key] = picked
                changed = True

        if not changed:
            return

        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_SETTINGS_CHANGED)

    @property
    def icon_uploads(self) -> frozenset[str]:
        """Return the IDs of the images Spook uploaded as an icon.

        Set or not. The only images Spook takes as an icon, and the only
        ones it ever deletes: an image is Spook's because Spook uploaded it,
        not because of its name, which anybody can give an image.
        """
        return frozenset(self._icon_uploads)

    @callback
    def async_add_icon_upload(self, image_id: str) -> None:
        """Remember an image Spook just uploaded as an icon."""
        if image_id in self._icon_uploads:
            return

        self._icon_uploads.add(image_id)
        self._async_schedule_save()

    @callback
    def async_forget_icon_upload(self, image_id: str) -> None:
        """Forget an image Spook uploaded as an icon, once it is deleted."""
        if image_id not in self._icon_uploads:
            return

        self._icon_uploads.discard(image_id)
        self._async_schedule_save()

    @property
    def always_on_meant(self) -> frozenset[str]:
        """Return the devices somebody said are meant to be always on."""
        return frozenset(self._always_on_meant)

    @callback
    def async_set_always_on_meant(self, device_id: str, *, meant: bool) -> None:
        """Say a device is meant to be always on, or not, and tell who follows it.

        A device that already is what it is asked to be is no change, and
        nobody is told.
        """
        if (device_id in self._always_on_meant) == meant:
            return

        if meant:
            self._always_on_meant.add(device_id)
        else:
            self._always_on_meant.discard(device_id)

        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_ALWAYS_ON_MEANT_CHANGED, device_id)

    @property
    def outside_floors(self) -> frozenset[str]:
        """Return the floors somebody marked as outside, by ID."""
        return frozenset(self._outside["floor"])

    @property
    def outside_areas(self) -> frozenset[str]:
        """Return the areas somebody marked as outside themselves, by ID.

        Not the areas on a floor marked outside: see `house/outside.py`
        for what is outside in the end.
        """
        return frozenset(self._outside["area"])

    @callback
    def async_set_outside(
        self, kind: OutsideKind, place_id: str, *, outside: bool
    ) -> None:
        """Mark a floor or an area as outside, or not, and tell who follows it.

        A place that already is what it is asked to be is no change, and
        nobody is told.
        """
        marked = self._outside[kind]
        if (place_id in marked) == outside:
            return

        if outside:
            marked.add(place_id)
        else:
            marked.discard(place_id)

        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_OUTSIDE_CHANGED, kind, place_id)

    @property
    def ideas_not_wanted(self) -> frozenset[str]:
        """Return the ideas somebody said they do not want, by ID."""
        return frozenset(self._ideas_not_wanted)

    @callback
    def async_set_ideas_wanted(self, idea_ids: Iterable[str], *, wanted: bool) -> bool:
        """Say these ideas are wanted again, or not wanted, and return if that changed.

        Several at once: an idea can be on the list by more than one ID, an
        old one included, and taking it back takes all of them.
        """
        idea_ids = set(idea_ids)
        changed = (
            idea_ids & self._ideas_not_wanted
            if wanted
            else idea_ids - self._ideas_not_wanted
        )
        if not changed:
            return False

        if wanted:
            self._ideas_not_wanted -= changed
        else:
            self._ideas_not_wanted |= changed

        self._async_schedule_save()
        return True

    @property
    def happiness_checks_off(self) -> frozenset[str]:
        """Return the checks of the happiness somebody switched off, by key."""
        return frozenset(self._happiness_checks_off)

    @callback
    def async_set_happiness_checks_enabled(self, switches: Mapping[str, bool]) -> None:
        """Switch checks of the happiness off or on, and tell who follows them.

        One write and one signal, however many there are. A check that already
        is what it is asked to be is no change, and nobody is told.
        """
        switched_off = {key for key, enabled in switches.items() if not enabled}
        checks_off = (self._happiness_checks_off - set(switches)) | switched_off
        if checks_off == self._happiness_checks_off:
            return

        self._happiness_checks_off = checks_off
        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_HAPPINESS_CHECKS_CHANGED)

    @property
    def agent_tools(self) -> AgentTools:
        """Return what AI agents may do in this house with Spook's tools."""
        return self._agent_tools

    @callback
    def async_set_agent_tools(
        self,
        *,
        groups: Mapping[str, bool] | None = None,
        tools: Mapping[str, bool] | None = None,
        look_only: bool | None = None,
        instructions: str | None = None,
        ask_credit: bool | None = None,
    ) -> bool:
        """Switch what AI agents may do, and return if that changed anything.

        Groups by key and tools by name, each on (True) or off (False), and
        what is left out stays as it is. All of it is one write. The names
        are not checked here: which tools there are is known where they are
        handed out. Instructions too long raise `ValueError`, and nothing
        changes.
        """
        current = self._agent_tools
        updated = AgentTools(
            groups_off=_switched(current.groups_off, groups or {}),
            tools_off=_switched(current.tools_off, tools or {}),
            look_only=current.look_only if look_only is None else look_only,
            instructions=(
                current.instructions
                if instructions is None
                else check_agent_instructions(instructions)
            ),
            ask_credit=current.ask_credit if ask_credit is None else ask_credit,
        )
        if updated == current:
            return False

        self._agent_tools = updated
        self._async_schedule_save()
        return True

    @callback
    def is_enabled(self, rule_id: str) -> bool:
        """Return whether this rule is on."""
        return self._rules.get(rule_id, {}).get(_ENABLED, True) is not False

    @callback
    def async_set_rules_enabled(self, enabled: Mapping[str, bool]) -> None:
        """Switch these rules on or off, and tell who follows them.

        Several at once are one write and one signal. A rule that already is
        what it is asked to be is no change, and nobody is told about it.
        """
        changed: set[str] = set()
        for rule_id, enable in enabled.items():
            if self.is_enabled(rule_id) == enable:
                continue

            changed.add(rule_id)
            if not enable:
                self._rules.setdefault(rule_id, {})[_ENABLED] = False
                continue

            # The rule keeps any other setting it has, if it has any left.
            setting = self._rules[rule_id]
            del setting[_ENABLED]
            if not setting:
                del self._rules[rule_id]

        if not changed:
            return

        self._async_schedule_save()
        async_dispatcher_send(self._hass, SIGNAL_RULES_CHANGED, frozenset(changed))

    async def async_remove(self) -> None:
        """Remove what is on disk, and never write it again.

        A save still waiting would put the file back, a few seconds later or
        on the way down. Removing through the same store calls that off.
        """
        store, self._store = self._store, None
        if store is None:
            return

        # Saving waits for a write that is under way, and leaves none behind.
        # Not every Home Assistant that Spook runs on waits for one before it
        # removes the file, and a write landing after would put the file back.
        await store.async_save(self._data_to_save())
        await store.async_remove()

    async def async_write_down(self) -> None:
        """Write it down now, not in a moment, and wait for it to land.

        For a change that something on disk is about to follow, like a
        deleted icon: Home Assistant stopping in between must not find the
        settings pointing at what is gone. Takes the place of a save that
        was waiting.
        """
        if self._store is not None:
            await self._store.async_save(self._data_to_save())

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        data: dict[str, Any] = {
            "rules": {rule_id: dict(rule) for rule_id, rule in self._rules.items()}
        }
        if self._exclusion_label_id is not None:
            data[_EXCLUSION_LABEL_ID] = self._exclusion_label_id

        exclusions: dict[str, Any] = {
            kind: sorted(thing_ids)
            for kind, thing_ids in self._exclusions.items()
            if thing_ids
        }
        exclusions.update(self._unknown_exclusions)
        if exclusions:
            data[_EXCLUSIONS] = exclusions

        # Only once somebody set another: a default written down would stay
        # put when a later Spook moves the default.
        for key, setting in NUMBER_SETTINGS.items():
            if (value := self._numbers[key]) != setting.default:
                data[key] = value

        for key, default in SWITCH_SETTINGS.items():
            if (flipped := self._switches[key]) != default:
                data[key] = flipped

        data.update(
            {key: value for key, value in self._texts.items() if value is not None}
        )

        for key, setting in CHOICE_SETTINGS.items():
            if (picked := self._choices[key]) != setting.default:
                data[key] = picked

        listed = {
            _ICON_UPLOADS: self._icon_uploads,
            ALWAYS_ON_MEANT: self._always_on_meant,
            IDEAS_NOT_WANTED: self._ideas_not_wanted,
            HAPPINESS_CHECKS_OFF: self._happiness_checks_off,
        }
        data.update({key: sorted(ids) for key, ids in listed.items() if ids})

        data.update(_outside_to_save(self._outside))
        data.update(_agent_tools_to_save(self._agent_tools))
        return data


@callback
def async_get_settings(hass: HomeAssistant) -> Settings:
    """Return the settings, or the defaults that are never written down.

    The defaults are for a repair manager working without Spook having been
    set up around it, which is a test and not a house.
    """
    if (settings := hass.data.get(DATA_SETTINGS)) is None:
        settings = hass.data[DATA_SETTINGS] = Settings(hass)

    return settings


async def async_setup_settings(hass: HomeAssistant) -> None:
    """Load what was set before, before any repair is set up.

    A rule that is off is never set up at all, so the repair manager has to
    know which ones are before it starts.

    Loaded once and then kept, reloads included. Writing is put off for a few
    seconds, and a reload inside that window that read the disk again would
    start from before the latest change. Worse, the old and the new copy
    would each write their own idea of it later, and whichever went last
    would quietly throw away the other's.
    """
    settings = hass.data.get(DATA_SETTINGS)
    if settings is not None and settings.is_written_down:
        return

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    hass.data[DATA_SETTINGS] = Settings(hass, store, await store.async_load())


@callback
def _async_forget_what_went_while_off(hass: HomeAssistant) -> None:
    """Forget a floor or area marked outside that Home Assistant no longer has.

    Removed while Spook was off, so no removal was heard for it. The
    registries are loaded before any integration is set up.
    """
    settings = async_get_settings(hass)
    floors = fr.async_get(hass)
    for floor_id in settings.outside_floors:
        if floors.async_get_floor(floor_id) is None:
            settings.async_set_outside("floor", floor_id, outside=False)

    areas = ar.async_get(hass)
    for area_id in settings.outside_areas:
        if areas.async_get_area(area_id) is None:
            settings.async_set_outside("area", area_id, outside=False)


@callback
def async_setup_forgetting_what_is_removed(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Forget a device, floor or area Spook remembers something of, once removed.

    A device meant to be always on, and a floor or area marked outside.
    From the start, not from the first look at X-ray: a place removed while
    nobody looks is gone all the same.

    Forgotten, not only passed by as unknown: an area's ID is a slug of its
    name, and a floor's too. A "Garden" removed, and a new "Garden" made
    later, gets the same ID, and would quietly come back outside if Spook
    only ignored IDs it does not know. For the same reason, a floor or area
    removed while Spook was off is forgotten right away, at the start: no
    removal was heard for it.
    """
    _async_forget_what_went_while_off(hass)

    @callback
    def _removed(
        data: dr.EventDeviceRegistryUpdatedData
        | ar.EventAreaRegistryUpdatedData
        | fr.EventFloorRegistryUpdatedData,
    ) -> bool:
        return data["action"] == "remove"

    @callback
    def _async_forget_device(event: Event[dr.EventDeviceRegistryUpdatedData]) -> None:
        async_get_settings(hass).async_set_always_on_meant(
            event.data["device_id"], meant=False
        )

    @callback
    def _async_forget_area(event: Event[ar.EventAreaRegistryUpdatedData]) -> None:
        if (area_id := event.data["area_id"]) is not None:
            async_get_settings(hass).async_set_outside("area", area_id, outside=False)

    @callback
    def _async_forget_floor(event: Event[fr.EventFloorRegistryUpdatedData]) -> None:
        if (floor_id := event.data.get("floor_id")) is not None:
            async_get_settings(hass).async_set_outside("floor", floor_id, outside=False)

    stops = [
        hass.bus.async_listen(
            dr.EVENT_DEVICE_REGISTRY_UPDATED,
            _async_forget_device,
            event_filter=_removed,
        ),
        hass.bus.async_listen(
            ar.EVENT_AREA_REGISTRY_UPDATED, _async_forget_area, event_filter=_removed
        ),
        hass.bus.async_listen(
            fr.EVENT_FLOOR_REGISTRY_UPDATED, _async_forget_floor, event_filter=_removed
        ),
    ]

    @callback
    def _async_stop() -> None:
        for stop in stops:
            stop()

    return _async_stop


async def async_read_settings(hass: HomeAssistant) -> Settings:
    """Return the settings, read from disk if this run did not load them.

    Like for Spook being removed while it was disabled: what it uploaded is
    on disk only. Read, not loaded: nothing of it is ever written back.
    """
    settings = hass.data.get(DATA_SETTINGS)
    if settings is not None and settings.is_written_down:
        return settings

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    return Settings(hass, stored=await store.async_load())


async def async_remove_settings(hass: HomeAssistant) -> None:
    """Remove what was set, on disk too, for Spook being removed.

    Out of `hass.data` as well, so Spook added again in the same run starts
    from nothing rather than from what was kept across reloads.
    """
    settings = hass.data.pop(DATA_SETTINGS, None)
    if settings is not None and settings.is_written_down:
        await settings.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart. The
    # file is still there.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
