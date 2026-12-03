"""A benchmark of how Spook's catalog search finds what to do, next to core's.

Home Assistant has a search of its own for actions, `homeassistant__search_actions`:
every word has to be in the ID, the name or the description, in English.
It has nothing for triggers or conditions. Spook's search only earns its
place by finding clearly more of what people ask for. Each question below
is one a person asks, in English, Dutch or German, in a house that speaks
that language, with the answer they mean and how high it has to come.
Where several are right, any of them counts.

The natural questions were written before the ranking was, and the ranking
was not tuned on them afterwards. They are reported on their own.

The catalog is a real one: Home Assistant's own integrations, and Spook,
with their own descriptions and translations. See `catalog_search_catalog`.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
import time
from typing import TYPE_CHECKING, Any

import pytest

from homeassistant.helpers import service as service_helper, translation

from custom_components.spook.catalog_search import (
    CatalogIndex,
    async_read_source,
    read_items,
)
from tests.catalog_search_catalog import async_load_catalog

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant

    from custom_components.spook.catalog_search import CatalogItem

# A few of the integrations poll their entities on an interval.
pytestmark = pytest.mark.parametrize("expected_lingering_timers", [True])


@dataclass(frozen=True, slots=True)
class Case:
    """A question, what it means, and how high that has to come."""

    capability: str
    language: str
    queries: tuple[str, ...]
    #: Any of these is right. Nothing at all for a question about something
    #: Home Assistant cannot do.
    expected: tuple[str, ...] = ()
    within: int = 1
    filters: dict[str, Any] = field(default_factory=dict)
    #: A tempting wrong answer, that must not come first.
    not_first: str | None = None


# pylint: disable-next=too-many-arguments
def _case(  # noqa: PLR0913
    capability: str,
    language: str,
    queries: list[str],
    expected: str | tuple[str, ...] = (),
    within: int = 1,
    *,
    not_first: str | None = None,
    **filters: Any,
) -> Case:
    """Return a question of the benchmark.

    An action is named by its ID, a trigger or condition by its kind and
    ID: `light.turn_on`, `trigger:sun.sunset`, `condition:state`.
    """
    return Case(
        capability,
        language,
        tuple(queries),
        (expected,) if isinstance(expected, str) else expected,
        within,
        filters,
        not_first,
    )


_TURNED_ON = tuple(
    f"trigger:{domain}.turned_on"
    for domain in ("light", "switch", "fan", "climate", "media_player")
)
_TURN_ON_FOR = tuple(
    f"{domain}.turn_on_for"
    for domain in (
        "homeassistant",
        "light",
        "switch",
        "fan",
        "climate",
        "media_player",
        "input_boolean",
        "automation",
    )
)
_COVER_OPENED = tuple(
    f"trigger:cover.{kind}_opened"
    for kind in ("awning", "blind", "curtain", "shade", "shutter")
)
_WAITING = ("delay", "spook.wait_for_condition", "wait_template", "wait_for_trigger")

# Written before the ranking, and not tuned on.
NATURAL: list[Case] = [
    _case(
        "natural",
        "en",
        ["dim the lights"],
        ("light.decrease_brightness", "light.turn_on", "light.set_brightness"),
        3,
    ),
    _case("natural", "en", ["send a message to my phone"], "notify.send_message", 3),
    _case("natural", "en", ["when the sun sets"], "trigger:sun.sunset"),
    _case(
        "natural",
        "en",
        ["if someone is home"],
        (
            "condition:zone.in_zone",
            "condition:zone.occupancy_is_detected",
            "condition:state",
        ),
        3,
    ),
    _case(
        "natural",
        "en",
        ["wait until"],
        ("spook.wait_for_condition", "wait_template", "wait_for_trigger"),
        3,
    ),
    _case("natural", "en", ["turn off all the lights"], "light.turn_off", 2),
    _case("natural", "en", ["open the garage door"], "cover.open_cover", 3),
    _case(
        "natural",
        "en",
        ["set the thermostat to 21 degrees"],
        "climate.set_temperature",
        3,
    ),
    _case("natural", "en", ["play music on the speaker"], "media_player.play_media", 3),
    _case(
        "natural",
        "en",
        ["turn up the volume"],
        ("media_player.volume_up", "media_player.increase_volume"),
        3,
    ),
    _case("natural", "en", ["restart home assistant"], "homeassistant.restart"),
    _case(
        "natural",
        "en",
        ["show a notification in the sidebar"],
        ("persistent_notification.create", "notify.persistent_notification"),
        3,
    ),
    _case("natural", "en", ["when a light turns on"], "trigger:light.turned_on"),
    _case("natural", "en", ["every 5 minutes"], "trigger:time_pattern", 3),
    _case("natural", "en", ["at 7 in the morning"], "trigger:time", 3),
    _case(
        "natural",
        "en",
        ["when the temperature goes above 25"],
        "trigger:numeric_state",
        3,
    ),
    _case("natural", "en", ["run a script"], "script.turn_on", 3),
    _case("natural", "en", ["activate a scene"], "scene.turn_on"),
    _case("natural", "en", ["start a timer for 10 minutes"], "timer.start"),
    _case("natural", "en", ["lock the front door"], "lock.lock", 3),
    _case(
        "natural", "en", ["when I leave home"], ("trigger:zone.left", "trigger:zone"), 3
    ),
    _case(
        "natural",
        "en",
        ["only during the day"],
        ("condition:sun.is_up", "condition:sun", "condition:time"),
        3,
    ),
    _case(
        "natural",
        "en",
        ["lower the blinds"],
        ("cover.close_cover", "cover.set_cover_position", "cover.decrease_position"),
        3,
    ),
    _case("natural", "en", ["vacuum the house"], "vacuum.start", 3),
    _case("natural", "en", ["add something to the shopping list"], "todo.add_item", 3),
    _case("natural", "en", ["when Home Assistant starts"], "trigger:homeassistant", 3),
    _case("natural", "en", ["pause for 30 seconds"], "delay", 3),
    _case("natural", "en", ["random chance"], "condition:spook.chance"),
    _case("natural", "en", ["snooze an automation"], "automation.snooze"),
    _case("natural", "en", ["fade the lights slowly"], "light.fade", 3),
    _case(
        "natural",
        "nl",
        ["lampen dimmen"],
        ("light.decrease_brightness", "light.turn_on", "light.set_brightness"),
        3,
    ),
    _case(
        "natural",
        "nl",
        ["stuur een melding naar mijn telefoon"],
        "notify.send_message",
        3,
    ),
    _case("natural", "nl", ["als de zon ondergaat"], "trigger:sun.sunset", 3),
    _case("natural", "nl", ["wanneer iemand thuiskomt"], "trigger:zone.entered", 3),
    _case(
        "natural",
        "nl",
        ["zet de verwarming op 20 graden"],
        "climate.set_temperature",
        3,
    ),
    _case("natural", "nl", ["herstart Home Assistant"], "homeassistant.restart"),
    _case("natural", "nl", ["gordijnen dicht"], "cover.close_cover", 3),
    _case(
        "natural",
        "nl",
        ["wacht tot de deur dicht is"],
        ("spook.wait_for_condition", "wait_template"),
        3,
    ),
    _case("natural", "nl", ["scène activeren"], "scene.turn_on"),
    _case("natural", "de", ["Licht einschalten"], "light.turn_on"),
    _case(
        "natural",
        "de",
        ["Benachrichtigung aufs Handy schicken"],
        "notify.send_message",
        3,
    ),
    _case("natural", "de", ["wenn die Sonne aufgeht"], "trigger:sun.sunrise", 3),
    _case("natural", "de", ["Rollladen schließen"], "cover.close_cover", 3),
    _case("natural", "de", ["Lautstärke einstellen"], "media_player.volume_set", 3),
    _case("natural", "de", ["Timer starten"], "timer.start"),
    _case(
        "natural",
        "de",
        ["wenn jemand zu Hause ist"],
        (
            "condition:zone.occupancy_is_detected",
            "condition:zone.in_zone",
            "condition:state",
        ),
        3,
    ),
    _case(
        "natural",
        "de",
        ["Musik abspielen"],
        ("media_player.play_media", "media_player.media_play"),
        3,
    ),
    _case(
        "natural",
        "de",
        ["warten bis"],
        ("spook.wait_for_condition", "wait_template", "wait_for_trigger"),
        3,
    ),
    _case(
        "natural", "de", ["Heizung auf 21 Grad stellen"], "climate.set_temperature", 3
    ),
]

CASES: list[Case] = [
    # An ID, as an automation has it.
    _case("id", "en", ["light.turn_on"], "light.turn_on"),
    _case("id", "en", ["notify.send_message"], "notify.send_message"),
    _case("id", "en", ["spook.wait_for_condition"], "spook.wait_for_condition"),
    _case("id", "en", ["sun.sunset"], "trigger:sun.sunset"),
    _case("id", "en", ["zone.in_zone"], "condition:zone.in_zone"),
    _case("id", "en", ["numeric_state"], "trigger:numeric_state"),
    _case("id", "en", ["time_pattern"], "trigger:time_pattern"),
    _case("id", "en", ["homeassistant.restart"], "homeassistant.restart"),
    _case("id", "en", ["media_player.volume_set"], "media_player.volume_set"),
    _case("id", "en", ["cover.set_cover_position"], "cover.set_cover_position"),
    _case("id", "en", ["wait_for_trigger"], "wait_for_trigger"),
    _case("id", "en", ["timer start"], "timer.start"),
    _case("id", "nl", ["light.turn_off"], "light.turn_off"),
    _case("id", "de", ["climate.set_hvac_mode"], "climate.set_hvac_mode"),
    # A name, in the house's language.
    _case("name", "en", ["Turn on light"], "light.turn_on"),
    _case(
        "name",
        "en",
        ["Send a persistent notification"],
        "notify.persistent_notification",
    ),
    _case("name", "en", ["Sunset"], "trigger:sun.sunset"),
    _case("name", "en", ["Sun is up"], "condition:sun.is_up"),
    _case("name", "en", ["Snooze"], "automation.snooze"),
    _case("name", "en", ["Activate scene"], "scene.turn_on"),
    _case("name", "en", ["Zone entered"], "trigger:zone.entered"),
    _case("name", "en", ["Entity fell silent"], "trigger:spook.stale"),
    _case("name", "en", ["Chance"], "condition:spook.chance"),
    _case("name", "en", ["Watchdog"], "trigger:spook.watchdog"),
    _case("name", "en", ["Cron schedule"], "trigger:spook.cron"),
    _case("name", "en", ["Play media"], "media_player.media_play"),
    _case("name", "en", ["Delay"], "delay"),
    _case("name", "nl", ["Licht aanzetten"], "light.turn_on"),
    _case("name", "nl", ["Zonsondergang"], "trigger:sun.sunset"),
    _case("name", "nl", ["Herstarten"], "homeassistant.restart"),
    _case("name", "nl", ["Helderheid verlagen"], "light.decrease_brightness"),
    _case("name", "nl", ["Wachten op een voorwaarde"], "spook.wait_for_condition"),
    _case("name", "nl", ["Kans"], "condition:spook.chance"),
    _case("name", "nl", ["Zone betreden"], "trigger:zone.entered"),
    _case("name", "nl", ["Een notificatiebericht sturen"], "notify.send_message"),
    _case("name", "de", ["Leuchte einschalten"], "light.turn_on"),
    _case("name", "de", ["Sonnenuntergang"], "trigger:sun.sunset"),
    _case("name", "de", ["Neu starten"], "homeassistant.restart"),
    _case("name", "de", ["Helligkeit einstellen"], "light.set_brightness"),
    _case("name", "de", ["Auf eine Bedingung warten"], "spook.wait_for_condition"),
    _case("name", "de", ["Wahrscheinlichkeit"], "condition:spook.chance"),
    _case("name", "de", ["Zone betreten"], "trigger:zone.entered"),
    _case("name", "de", ["Schlummern"], "automation.snooze"),
    _case("name", "de", ["Szene aktivieren"], "scene.turn_on"),
    # The English name, in a house that speaks another language.
    _case("english", "nl", ["Turn on light"], "light.turn_on"),
    _case("english", "de", ["Sunset"], "trigger:sun.sunset"),
    _case("english", "nl", ["Snooze"], "automation.snooze"),
    _case("english", "de", ["Set brightness"], "light.set_brightness"),
    # Everyday words.
    _case("everyday", "en", ["lights on"], "light.turn_on", 2),
    _case("everyday", "en", ["switch off the plug"], "switch.turn_off", 2),
    _case("everyday", "en", ["close the curtains"], "cover.close_cover", 2),
    _case("everyday", "en", ["open the blinds"], "cover.open_cover", 2),
    _case("everyday", "en", ["set the temperature"], "climate.set_temperature", 2),
    _case("everyday", "en", ["set the volume"], "media_player.volume_set", 2),
    _case("everyday", "en", ["mute the tv"], "media_player.volume_mute", 2),
    _case("everyday", "en", ["next track"], "media_player.media_next_track"),
    _case("everyday", "en", ["notify"], "notify.send_message", 3),
    _case("everyday", "en", ["send a notification"], "notify.send_message", 2),
    _case(
        "everyday", "en", ["create a notification"], "persistent_notification.create", 2
    ),
    _case(
        "everyday", "en", ["dismiss notification"], "persistent_notification.dismiss", 2
    ),
    _case(
        "everyday", "en", ["when the light turns off"], "trigger:light.turned_off", 2
    ),
    _case("everyday", "en", ["if the light is on"], "condition:light.is_on", 2),
    _case("everyday", "en", ["when the timer finishes"], "trigger:timer.finished", 2),
    _case("everyday", "en", ["when the sun rises"], "trigger:sun.sunrise", 2),
    _case(
        "everyday",
        "en",
        ["after sunset"],
        ("condition:sun", "condition:sun.is_set", "trigger:sun.sunset"),
        3,
    ),
    _case("everyday", "en", ["is it night"], "condition:sun.is_night", 2),
    _case("everyday", "en", ["when someone arrives"], "trigger:zone.entered", 3),
    _case("everyday", "en", ["wait for a condition"], "spook.wait_for_condition"),
    _case("everyday", "en", ["repeat actions"], "repeat", 2),
    _case("everyday", "en", ["choose between options"], "choose", 2),
    _case("everyday", "en", ["stop the vacuum"], "vacuum.stop", 2),
    _case("everyday", "en", ["return to dock"], "vacuum.return_to_base", 2),
    _case("everyday", "en", ["create an area"], "homeassistant.create_area"),
    _case(
        "everyday",
        "en",
        ["add a label to an entity"],
        "homeassistant.add_label_to_entity",
    ),
    _case("everyday", "en", ["hide an entity"], "homeassistant.hide_entity"),
    _case("everyday", "en", ["turn on for 10 minutes"], _TURN_ON_FOR, 3),
    _case("everyday", "en", ["increase the brightness"], "light.increase_brightness"),
    _case(
        "everyday",
        "en",
        ["play something on the speaker"],
        ("media_player.play_media", "media_player.media_play"),
        3,
    ),
    _case("everyday", "en", ["when the door is unlocked"], "trigger:lock.unlocked", 3),
    _case("everyday", "en", ["if the lock is jammed"], "condition:lock.is_jammed", 2),
    _case(
        "everyday",
        "en",
        ["when an automation is turned off"],
        "trigger:spook.automation_turned_off",
        2,
    ),
    _case(
        "everyday",
        "en",
        ["when a repair issue is created"],
        "trigger:spook.repair_issue_created",
    ),
    _case("everyday", "en", ["add to my to-do list"], "todo.add_item", 2),
    _case("everyday", "en", ["increment counter"], "counter.increment"),
    _case("everyday", "nl", ["lampen uit"], "light.turn_off", 2),
    _case("everyday", "nl", ["stopcontact aanzetten"], "switch.turn_on", 2),
    _case("everyday", "nl", ["rolluik openen"], "cover.open_cover", 2),
    _case(
        "everyday",
        "nl",
        ["thermostaat temperatuur instellen"],
        "climate.set_temperature",
        2,
    ),
    _case("everyday", "nl", ["melding sturen"], "notify.send_message", 3),
    _case("everyday", "nl", ["wanneer de zon opkomt"], "trigger:sun.sunrise", 3),
    _case("everyday", "nl", ["als de lamp aan is"], "condition:light.is_on", 3),
    _case("everyday", "nl", ["wachten"], _WAITING, 3),
    _case("everyday", "nl", ["timer starten"], "timer.start"),
    _case(
        "everyday",
        "nl",
        ["geluid harder"],
        ("media_player.volume_up", "media_player.increase_volume"),
        3,
    ),
    _case("everyday", "nl", ["ruimte aanmaken"], "homeassistant.create_area", 2),
    _case("everyday", "nl", ["automatisering uitzetten"], "automation.turn_off", 2),
    _case("everyday", "nl", ["herhalen"], "repeat"),
    _case("everyday", "de", ["Licht aus"], "light.turn_off", 2),
    _case("everyday", "de", ["Steckdose einschalten"], "switch.turn_on", 2),
    _case("everyday", "de", ["Rollladen öffnen"], "cover.open_cover", 2),
    _case("everyday", "de", ["Temperatur einstellen"], "climate.set_temperature", 3),
    _case("everyday", "de", ["Benachrichtigung senden"], "notify.send_message", 3),
    _case("everyday", "de", ["wenn die Sonne untergeht"], "trigger:sun.sunset", 3),
    _case(
        "everyday",
        "de",
        ["wenn das Licht eingeschaltet ist"],
        ("condition:light.is_on", "trigger:light.turned_on"),
        2,
    ),
    _case(
        "everyday",
        "de",
        ["Lautstärke erhöhen"],
        ("media_player.volume_up", "media_player.increase_volume"),
        3,
    ),
    _case("everyday", "de", ["Bereich anlegen"], "homeassistant.create_area", 2),
    _case("everyday", "de", ["Automation ausschalten"], "automation.turn_off", 2),
    _case("everyday", "de", ["warten"], _WAITING, 3),
    # Plurals.
    _case("plural", "en", ["turn on lights"], "light.turn_on"),
    _case(
        "plural",
        "en",
        ["notifications"],
        (
            "notify.send_message",
            "notify.persistent_notification",
            "persistent_notification.create",
        ),
        3,
    ),
    _case(
        "plural",
        "en",
        ["dismiss all notifications"],
        "persistent_notification.dismiss_all",
    ),
    _case("plural", "en", ["start timers"], "timer.start"),
    _case("plural", "nl", ["lampen aanzetten"], "light.turn_on", 2),
    _case("plural", "de", ["Leuchten einschalten"], "light.turn_on", 2),
    # Typos.
    _case("typo", "en", ["turn on the lampp"], "light.turn_on", 2),
    _case("typo", "en", ["sunsett"], "trigger:sun.sunset"),
    _case(
        "typo",
        "en",
        ["notifcation"],
        (
            "notify.send_message",
            "notify.persistent_notification",
            "persistent_notification.create",
        ),
        3,
    ),
    _case(
        "typo",
        "en",
        ["set brigthness"],
        "light.set_brightness",
    ),
    _case("typo", "en", ["snoozee"], "automation.snooze"),
    _case("typo", "nl", ["herstrarten"], "homeassistant.restart"),
    _case("typo", "de", ["Sonnenuntergnag"], "trigger:sun.sunset"),
    # Several phrasings at once.
    _case(
        "phrasings",
        "en",
        ["dim", "brightness"],
        ("light.decrease_brightness", "light.set_brightness", "light.turn_on"),
        3,
    ),
    _case(
        "phrasings",
        "nl",
        ["lampen dimmen", "dim lights"],
        ("light.decrease_brightness", "light.set_brightness", "light.turn_on"),
        3,
    ),
    _case(
        "phrasings", "en", ["when the sun sets", "sunset trigger"], "trigger:sun.sunset"
    ),
    _case(
        "phrasings", "de", ["Rollladen schließen", "close cover"], "cover.close_cover"
    ),
    # Filters.
    _case("filter", "en", ["turn on"], _TURNED_ON, 3, kind="trigger"),
    _case(
        "filter",
        "en",
        ["light"],
        (
            "condition:light.is_on",
            "condition:light.is_off",
            "condition:light.is_brightness",
        ),
        3,
        kind="condition",
    ),
    _case("filter", "en", ["turn on"], "switch.turn_on", integration="switch"),
    _case(
        "filter",
        "en",
        ["sun"],
        ("condition:sun", "condition:sun.is_up", "condition:sun.is_set"),
        3,
        kind="condition",
    ),
    _case(
        "filter", "en", ["open"], _COVER_OPENED, 3, kind="trigger", integration="cover"
    ),
    _case(
        "filter",
        "en",
        ["restart"],
        "homeassistant.restart",
        integration="homeassistant",
    ),
    _case("filter", "en", ["state"], "condition:state", kind="condition"),
    _case(
        "filter",
        "en",
        ["finished"],
        "trigger:timer.finished",
        kind="trigger",
        integration="Timer",
    ),
    # A word that matches nothing, and the rest does.
    _case("partial", "en", ["turn on the kitchen light"], "light.turn_on", 2),
    _case("partial", "en", ["snooze the hallway automation"], "automation.snooze", 2),
    _case(
        "partial", "en", ["send a notification to grandma"], "notify.send_message", 3
    ),
    _case("partial", "nl", ["zet de keukenlamp aan"], "light.turn_on", 3),
    _case("partial", "de", ["Wohnzimmer Rollladen schließen"], "cover.close_cover", 3),
    # Nothing there, or a tempting wrong answer.
    _case("negative", "en", ["xyzzy"]),
    _case("negative", "en", ["feed the goldfish"]),
    _case("negative", "en", ["bake a cake"]),
    _case("negative", "nl", ["fietsenstalling"]),
    _case(
        "negative",
        "en",
        ["turn on light"],
        "light.turn_on",
        not_first="light.turn_on_for",
    ),
    _case(
        "negative",
        "en",
        ["sunset"],
        "trigger:sun.sunset",
        not_first="condition:sun.is_set",
    ),
    _case(
        "negative",
        "en",
        ["restart"],
        "homeassistant.restart",
        not_first="trigger:homeassistant.restart_required",
    ),
    _case(
        "negative",
        "en",
        ["dim"],
        ("light.decrease_brightness", "light.set_brightness", "light.turn_on"),
        3,
        not_first="light.increase_brightness",
    ),
    # Kinds of question a held-out set found weak, in other words than it
    # used: Home Assistant named along, the object of a command after its
    # verb, and time that comes back.
    _case(
        "home_assistant",
        "en",
        ["turn on the lights in home assistant"],
        "light.turn_on",
        2,
    ),
    _case(
        "home_assistant",
        "en",
        ["send a notification with home assistant"],
        "notify.send_message",
        2,
    ),
    _case("home_assistant", "en", ["hass snooze automation"], "automation.snooze"),
    _case(
        "home_assistant",
        "nl",
        ["lampen aanzetten in Home Assistant"],
        "light.turn_on",
        2,
    ),
    _case("home_assistant", "de", ["HA Timer starten"], "timer.start"),
    _case(
        "home_assistant",
        "en",
        ["home assistant"],
        (
            "trigger:homeassistant",
            "trigger:homeassistant.updated",
            "homeassistant.restart",
        ),
        3,
    ),
    _case(
        "object",
        "en",
        ["pick an option from the dropdown"],
        ("input_select.select_option", "select.select_option"),
        3,
    ),
    _case(
        "object",
        "nl",
        ["kies een optie in de keuzelijst"],
        ("input_select.select_option", "select.select_option"),
        3,
    ),
    _case(
        "object",
        "de",
        ["Option in der Auswahlliste wählen"],
        ("input_select.select_option", "select.select_option"),
        3,
    ),
    _case("object", "en", ["blinds halfway"], "cover.set_cover_position", 3),
    _case("object", "en", ["curtains to 40 percent"], "cover.set_cover_position", 3),
    _case("object", "nl", ["rolluik half open"], "cover.set_cover_position", 3),
    _case("object", "de", ["Rollladen halb schließen"], "cover.set_cover_position", 3),
    _case("object", "en", ["turn on the fan"], "fan.turn_on"),
    _case("object", "en", ["set the fan speed"], "fan.set_percentage", 2),
    _case("recurring", "en", ["every hour"], "trigger:time_pattern", 3),
    _case("recurring", "en", ["hourly"], "trigger:time_pattern", 3),
    _case("recurring", "en", ["every 15 minutes"], "trigger:time_pattern", 3),
    _case("recurring", "nl", ["elke 5 minuten"], "trigger:time_pattern", 3),
    _case("recurring", "nl", ["ieder uur"], "trigger:time_pattern", 3),
    _case("recurring", "de", ["alle 10 Minuten"], "trigger:time_pattern", 3),
    _case("recurring", "de", ["stündlich"], "trigger:time_pattern", 3),
    # Home Assistant named along says nothing, a home on its own does.
    _case("home_assistant", "en", ["home-assistant restart"], "homeassistant.restart"),
    _case(
        "home_assistant",
        "en",
        ["when the timer finishes in home assistant"],
        "trigger:timer.finished",
    ),
    _case(
        "home",
        "en",
        ["when I get home"],
        ("trigger:zone.entered", "trigger:zone.occupancy_detected", "trigger:zone"),
        3,
    ),
    _case(
        "home",
        "nl",
        ["wanneer ik thuiskom"],
        ("trigger:zone.entered", "trigger:zone.occupancy_detected", "trigger:zone"),
        3,
    ),
    _case(
        "home",
        "de",
        ["wenn ich nach Hause komme"],
        ("trigger:zone.entered", "trigger:zone.occupancy_detected", "trigger:zone"),
        3,
    ),
    _case(
        "home",
        "en",
        ["home"],
        ("trigger:zone", "trigger:zone.entered", "trigger:zone.left"),
        3,
        kind="trigger",
    ),
    _case(
        "home",
        "nl",
        ["is iemand thuis"],
        (
            "condition:zone.occupancy_is_detected",
            "condition:zone.in_zone",
            "condition:zone",
        ),
        3,
    ),
    # Numbers written out say how much, like digits do.
    _case("number", "en", ["every five minutes"], "trigger:time_pattern", 3),
    _case("number", "nl", ["elke tien minuten"], "trigger:time_pattern", 3),
    _case("number", "de", ["alle fünf Minuten"], "trigger:time_pattern", 3),
    _case(
        "number",
        "en",
        ["set the thermostat to twenty degrees"],
        "climate.set_temperature",
        3,
    ),
    # Helpers, found by the need they answer. Every helper Spook ships has
    # a question here.
    _case(
        "helper",
        "en",
        ["my temperature sensor reads two degrees too high"],
        "helper:spook_calibration",
        3,
    ),
    _case("helper", "nl", ["sensor kalibreren"], "helper:spook_calibration", 3),
    _case("helper", "de", ["Sensor kalibrieren"], "helper:spook_calibration", 3),
    _case(
        "helper",
        "en",
        ["how long has the door been open"],
        "helper:spook_time_in_state",
        3,
    ),
    _case("helper", "en", ["invert a binary sensor"], "helper:spook_inverse", 3),
    _case("helper", "nl", ["schakelaar omkeren"], "helper:spook_inverse", 3),
    _case(
        "helper",
        "en",
        ["attribute as a sensor"],
        "helper:spook_attribute_as_sensor",
        3,
    ),
    _case(
        "helper",
        "en",
        ["read only copy of a lock"],
        "helper:spook_read_only",
        3,
    ),
    _case(
        "helper",
        "en",
        ["write a note on a device"],
        "helper:spook_device_note",
        3,
    ),
    _case(
        "helper",
        "en",
        ["average of several temperature sensors"],
        "helper:min_max",
        3,
    ),
    _case("helper", "en", ["energy from power"], "helper:integration", 3),
    # People name the device, not what it measures, and ask for a count in
    # more ways than "count".
    _case("helper", "en", ["hygrometer reads too low"], "helper:spook_calibration", 3),
    _case(
        "helper",
        "en",
        ["my smart plug measures too much power"],
        "helper:spook_calibration",
        3,
    ),
    _case(
        "helper",
        "en",
        ["how many times did the washing machine run"],
        "helper:history_stats",
        3,
    ),
    _case(
        "helper",
        "en",
        ["how often was the front door opened"],
        "helper:counter",
        3,
    ),
    _case("helper", "nl", ["hoe vaak ging de deurbel"], "helper:counter", 3),
    *NATURAL,
]

# At least this many questions, and natural ones, of which Spook gets at
# least this share right. On actions alone, this much more than core does.
_QUESTIONS = 120
_NATURAL_QUESTIONS = 40
_HIT_RATE = 0.9
_AHEAD_OF_CORE = 0.3

# What reading the catalog, getting the index ready and a search may take,
# generous for a slow runner.
_READ_SECONDS = 1
_INDEX_SECONDS = 3
_SEARCH_SECONDS = 0.5

# Core's search hands over this many actions.
_CORE_LIMIT = 3

_LANGUAGES = ("en", "nl", "de")


def _key(item: CatalogItem) -> str:
    """Return how a case names an item: an action by its ID, else kind and ID."""
    if item.kind == "action":
        return item.id
    return f"{item.kind}:{item.id}"


def _kind(case: Case) -> str:
    """Return the kind of what a case expects, or none for nothing."""
    if not case.expected:
        return "none"
    first = case.expected[0]
    return first.partition(":")[0] if ":" in first else "action"


def _passed(found: list[str], case: Case) -> bool:
    """Return whether what a search found answers the case."""
    if case.not_first is not None and found[:1] == [case.not_first]:
        return False
    if not case.expected:
        return not found
    return bool(set(case.expected) & set(found[: case.within]))


type _CoreAction = tuple[str, str, str]


def _core_text(
    description: dict[str, Any], translations: dict[str, str], key: str, item: str
) -> str:
    """Return a text of an action the way core's search reads it.

    `_describe_action` in `homeassistant/components/homeassistant/llm.py` of
    Home Assistant 2026.11: what the description says itself, else the
    English translation, with the placeholders filled in.
    """
    value = description.get(item) or translations.get(f"{key}.{item}", "")
    for placeholder, replacement in description.get(
        "description_placeholders", {}
    ).items():
        value = value.replace(f"{{{placeholder}}}", replacement)
    return value


def _core_actions(
    descriptions: dict[str, dict[str, Any]], translations: dict[str, str]
) -> list[_CoreAction]:
    """Return what core's search reads of each action: ID, name, description."""
    actions = []
    for domain, domain_actions in descriptions.items():
        for action, description in domain_actions.items():
            key = f"component.{domain}.services.{action}"
            actions.append(
                (
                    f"{domain}.{action}",
                    _core_text(description, translations, key, "name"),
                    _core_text(description, translations, key, "description"),
                )
            )
    return actions


def _core_search(actions: list[_CoreAction], case: Case) -> list[str]:
    """Return what core's search finds for a case, best first.

    The rule of `SearchActionsTool` in Home Assistant 2026.11, as it is:
    every word of the query, case-folded, in the ID, name or description.
    The exact ID or name first, then all words in the ID and name, then the
    rest, each by ID. It hands over the first three. It takes one query,
    so it is handed each phrasing, and an action counts at the best rank
    any gives it, which is kinder than a model calling it once. It has no
    filters, and only actions.
    """
    best: dict[str, int] = {}
    for query in case.queries:
        folded = query.strip().casefold()
        query_words = folded.replace("_", " ").split()
        for action, name, description in actions:
            head = f"{action} {name}".replace("_", " ").casefold()
            text = f"{head} {description.casefold()}"
            if not all(word in text for word in query_words):
                continue
            if folded in (action, name.casefold()):
                rank = 0
            elif all(word in head for word in query_words):
                rank = 1
            else:
                rank = 2
            best[action] = min(rank, best.get(action, rank))
    return sorted(best, key=lambda action: (best[action], action))[:_CORE_LIMIT]


def _rate(
    results: Iterable[tuple[Case, bool]], by: Callable[[Case], str | None]
) -> dict[str, tuple[int, int]]:
    """Return how many cases passed of how many, by a property of the case."""
    rates: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for case, passed in results:
        if (name := by(case)) is None:
            continue
        rates[name][0] += passed
        rates[name][1] += 1
    return {name: (passed, total) for name, (passed, total) in rates.items()}


def _actions_only(case: Case) -> str | None:
    """Return whether a case is about actions only, the ones core can find."""
    if case.expected and all(":" not in key for key in case.expected):
        return "actions"
    return None


def _report(spook: list[tuple[Case, bool]], core: list[tuple[Case, bool]]) -> str:
    """Return both hit rates: overall, natural, by language, kind and capability."""
    lines = []
    for title, by in (
        ("overall", lambda _: "all"),
        ("natural", lambda case: "natural" if case.capability == "natural" else "rest"),
        ("only", _actions_only),
        ("language", lambda case: case.language),
        ("kind", _kind),
        ("capability", lambda case: case.capability),
    ):
        ours = _rate(spook, by)
        theirs = _rate(core, by)
        for name in sorted(ours):
            passed, total = ours[name]
            core_passed, _ = theirs[name]
            lines.append(
                f"{title:<10} {name:<10} spook {passed:>3}/{total:<3} "
                f"{passed / total:6.1%}   core {core_passed:>3}/{total:<3} "
                f"{core_passed / total:6.1%}"
            )
    return "\n".join(lines)


@pytest.fixture
async def catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,  # noqa: ARG001 # pylint: disable=unused-argument
) -> Any:
    """Set up the real catalog, and stop Spook's actions after the test.

    Setting up a dependency is skipped: Spook's need a frontend and a
    database, which a catalog does not.
    """
    stop = await async_load_catalog(hass, monkeypatch)
    yield
    stop()


async def _async_index(hass: HomeAssistant, language: str) -> CatalogIndex:
    """Return the index of the catalog, in a house that speaks a language.

    Spook puts the texts of its actions into a language right after Home
    Assistant loads that language, so the house speaks it a moment first.
    """
    hass.config.language = language
    await async_read_source(hass)
    await hass.async_block_till_done()
    return CatalogIndex(read_items(await async_read_source(hass)))


@pytest.mark.usefixtures("catalog")
async def test_benchmark(hass: HomeAssistant) -> None:
    """Test Spook finds what each question means, clearly more often than core."""
    indexes = {language: await _async_index(hass, language) for language in _LANGUAGES}
    core_actions = _core_actions(
        await service_helper.async_get_all_descriptions(hass),
        await translation.async_get_translations(
            hass,
            "en",
            "services",
            set(await service_helper.async_get_all_descriptions(hass)),
        ),
    )

    spook: list[tuple[Case, bool]] = []
    core: list[tuple[Case, bool]] = []
    misses = []
    for case in CASES:
        found = [
            _key(hit.thing)
            for hit in indexes[case.language].search(case.queries, **case.filters)
        ]
        passed = _passed(found, case)
        spook.append((case, passed))
        if not passed:
            misses.append(
                f"{case.capability} {case.language} {list(case.queries)} "
                f"{case.filters}: {found[:5]}"
            )
        core.append((case, _passed(_core_search(core_actions, case), case)))

    report = _report(spook, core)
    rate = sum(passed for _, passed in spook) / len(CASES)
    actions = [(case, passed) for case, passed in spook if _actions_only(case)]
    core_actions_passed = [
        (case, passed) for case, passed in core if _actions_only(case)
    ]
    actions_rate = sum(passed for _, passed in actions) / len(actions)
    core_actions_rate = sum(passed for _, passed in core_actions_passed) / len(actions)
    print(report, "Misses:", *misses, sep="\n")  # noqa: T201

    assert len(CASES) >= _QUESTIONS
    assert len(NATURAL) >= _NATURAL_QUESTIONS
    assert rate >= _HIT_RATE, f"{report}\nMisses:\n" + "\n".join(misses)
    assert actions_rate >= core_actions_rate + _AHEAD_OF_CORE, report


def _time(function: Callable[[], Any], rounds: int) -> float:
    """Return the best time a function took of a few rounds, in seconds."""
    best = float("inf")
    for _ in range(rounds):
        started = time.perf_counter()
        function()
        best = min(best, time.perf_counter() - started)
    return best


@pytest.mark.usefixtures("catalog")
async def test_timing(hass: HomeAssistant) -> None:
    """Test the catalog reads, indexes and searches in good time."""
    hass.config.language = "nl"

    started = time.perf_counter()
    source = await async_read_source(hass)
    first_read = time.perf_counter() - started
    started = time.perf_counter()
    await async_read_source(hass)
    read = time.perf_counter() - started

    items = read_items(source)
    build = _time(lambda: CatalogIndex(read_items(source)), 3)
    index = CatalogIndex(items)
    first = _time(lambda: index.search(["dim the lights"]), 1)
    searches = {
        query: _time(lambda query=query: index.search([query]), 5)
        for query in (
            "dim the lights",
            "when the sun sets",
            "zet de verwarming op 20 graden",
            "turn on the kitchen light",
            "notifcation",
        )
    }
    several = _time(
        lambda: index.search(["dim the lights", "lampen dimmen", "Licht dimmen"]), 5
    )

    timings = (
        f"{len(items)} items, first read {first_read * 1000:.0f} ms, read "
        f"{read * 1000:.0f} ms, index {build * 1000:.0f} ms, first search "
        f"{first * 1000:.0f} ms, "
        + ", ".join(
            f"{query!r} {seconds * 1000:.0f} ms" for query, seconds in searches.items()
        )
        + f", three phrasings {several * 1000:.0f} ms"
    )
    print(timings)  # noqa: T201
    assert read < _READ_SECONDS, timings
    assert build < _INDEX_SECONDS, timings
    assert max(first, *searches.values(), several) < _SEARCH_SECONDS, timings
