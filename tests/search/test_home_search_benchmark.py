"""A benchmark of how Spook's search finds things in a home, next to core's.

Home Assistant has a search tool of its own, `search__search`: a substring
of the name, case aside. Spook's only earns its place by finding clearly
more of what people ask for. Each question below is one a person asks, in
English, Dutch or German, with the answer they mean and how high it has to
come. Where several things are right, like "the lights in the kitchen", any
of them counts.

The same questions go through core's rule, read from
`homeassistant/components/search/llm.py`, and both hit rates are printed.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
import time
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import area_registry as ar, floor_registry as fr

from custom_components.spook.search.home_search import HomeIndex, async_snapshot
from tests.search.home_search_homes import (
    Home,
    async_load_home,
    large_home,
    medium_home,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant

    from custom_components.spook.search.home_search import Thing


@dataclass(frozen=True, slots=True)
class Where:
    """The entities of the medium home that fit, any of which is right."""

    domain: str | None = None
    device_class: str | None = None
    area: str | None = None
    floor: str | None = None


@dataclass(frozen=True, slots=True)
class Case:
    """A question, what it means, and how high that has to come."""

    capability: str
    language: str
    queries: tuple[str, ...]
    #: Any of these is right. Nothing at all for a question about something
    #: the home does not have.
    expected: tuple[str, ...] | Where = ()
    within: int = 1
    filters: dict[str, Any] = field(default_factory=dict)
    #: A tempting wrong answer, that must not come first.
    not_first: str | None = None


# pylint: disable-next=too-many-arguments
def _case(  # noqa: PLR0913
    capability: str,
    language: str,
    queries: list[str],
    expected: str | tuple[str, ...] | Where = (),
    within: int = 1,
    *,
    not_first: str | None = None,
    **filters: Any,
) -> Case:
    """Return a question of the benchmark."""
    return Case(
        capability,
        language,
        tuple(queries),
        (expected,) if isinstance(expected, str) else expected,
        within,
        filters,
        not_first,
    )


KITCHEN_LIGHTS = Where(domain="light", area="kitchen")
LIVING_ROOM_LIGHTS = Where(domain="light", area="living_room")
BEDROOM_LIGHTS = Where(domain="light", area="master_bedroom")
UPSTAIRS_TEMPERATURE = Where(device_class="temperature", floor="first")
ATTIC_LIGHTS = Where(domain="light", floor="attic")
OUTLETS = Where(domain="switch", device_class="outlet")

CASES: list[Case] = [
    # A name, as it is.
    _case("name", "nl", ["Leeslamp"], "light.reading_lamp"),
    _case("name", "de", ["Stehlampe"], "light.living_room_floor_lamp"),
    _case("name", "en", ["Kitchen Island"], "light.kitchen_island"),
    _case("name", "en", ["front door lock"], "lock.front_door"),
    _case("name", "en", ["Garage Door"], "cover.garage_door"),
    _case("name", "en", ["Roborock S8"], "vacuum.roborock_s8"),
    _case("name", "nl", ["Gazonmaaier"], "lawn_mower.gazonmaaier"),
    _case("name", "nl", ["Kerstboom"], "switch.christmas_tree"),
    _case("name", "nl", ["Deurbel"], "camera.deurbel"),
    _case("name", "nl", ["Wasmachine"], "switch.washing_machine"),
    _case("name", "nl", ["Warmtepomp"], "climate.warmtepomp"),
    _case("name", "de", ["Nachtlicht"], "light.night_light"),
    _case("name", "de", ["Rollladen Kinderzimmer"], "cover.kids_shutter"),
    _case("name", "de", ["Spielkonsole"], "switch.game_console"),
    _case("name", "en", ["electricity price"], "sensor.electricity_price"),
    _case("name", "en", ["outside temperature"], "sensor.outside_temperature"),
    _case("name", "en", ["light.kitchen_ceiling"], "light.kitchen_ceiling"),
    _case("name", "nl", ["Vijverpomp"], "switch.pond_pump"),
    _case("name", "de", ["Toniebox"], "media_player.kids_speaker"),
    _case("name", "en", ["Synology NAS"], "device:Synology NAS"),
    _case("name", "de", ["Heizung Kinderzimmer"], "climate.heizung_kinderzimmer"),
    _case("name", "nl", ["Rolluik Eetkamer"], "cover.dining_room_shutter"),
    # An alias.
    _case("alias", "en", ["Big light"], "light.living_room_ceiling"),
    _case("alias", "nl", ["Keukenlamp"], "light.kitchen_ceiling"),
    _case("alias", "en", ["desk lamp"], "light.desk_lamp"),
    _case("alias", "en", ["coffee machine"], "switch.coffee_machine"),
    _case("alias", "de", ["Wallbox"], "switch.easee_charger"),
    _case("alias", "en", ["car charger"], "switch.easee_charger"),
    _case("alias", "de", ["Fernseher"], "media_player.samsung_the_frame"),
    _case("alias", "nl", ["Stofzuiger"], "vacuum.roborock_s8"),
    _case("alias", "en", ["heat pump"], "climate.warmtepomp"),
    _case("alias", "de", ["Wärmepumpe"], "climate.warmtepomp"),
    _case("alias", "de", ["Rasenmäher"], "lawn_mower.gazonmaaier"),
    _case("alias", "en", ["night light"], "light.night_light"),
    _case("alias", "en", ["pond pump"], "switch.pond_pump"),
    _case("alias", "nl", ["Zonnescherm"], "cover.awning"),
    _case("alias", "nl", ["Stroomprijs"], "sensor.electricity_price"),
    _case("alias", "de", ["Strompreis"], "sensor.electricity_price"),
    _case("alias", "nl", ["Buitentemperatuur"], "sensor.outside_temperature"),
    _case("alias", "de", ["Außentemperatur"], "sensor.outside_temperature"),
    _case("alias", "de", ["Alarmanlage"], "alarm_control_panel.alarmo"),
    _case("alias", "en", ["hot water"], "water_heater.boiler"),
    _case("alias", "nl", ["Vakantiemodus"], "input_boolean.vacation_mode"),
    _case("alias", "de", ["Urlaubsmodus"], "input_boolean.vacation_mode"),
    _case("alias", "en", ["blackout blinds"], "cover.bedroom_blinds"),
    _case("alias", "en", ["washing machine"], "switch.washing_machine"),
    _case("alias", "de", ["Trockner"], "switch.dryer"),
    _case("alias", "nl", ["Beregening"], "valve.sprinkler"),
    _case("alias", "en", ["doorbell"], "camera.deurbel"),
    _case("alias", "nl", ["slot voordeur"], "lock.front_door"),
    # A place and a kind of thing: the home as a graph.
    _case("graph", "en", ["kitchen light"], KITCHEN_LIGHTS),
    _case("graph", "en", ["kitchen lights"], KITCHEN_LIGHTS),
    _case("graph", "nl", ["keuken lamp"], KITCHEN_LIGHTS),
    _case("graph", "de", ["Küche Licht"], KITCHEN_LIGHTS),
    _case("graph", "en", ["bedroom lights"], BEDROOM_LIGHTS),
    _case(
        "graph", "en", ["office temperature"], Where("sensor", "temperature", "office")
    ),
    _case("graph", "en", ["living room blinds"], "cover.living_room_blinds"),
    _case("graph", "nl", ["woonkamer gordijnen"], "cover.living_room_curtains"),
    _case("graph", "en", ["garage light"], "light.garage"),
    _case("graph", "nl", ["tuin lampen"], Where(domain="light", area="garden")),
    _case("graph", "en", ["bathroom fan"], "fan.afzuiging_badkamer"),
    _case("graph", "nl", ["badkamer ventilator"], "fan.afzuiging_badkamer"),
    _case("graph", "de", ["Kinderzimmer Heizung"], "climate.heizung_kinderzimmer"),
    _case("graph", "en", ["kitchen speaker"], "media_player.kitchen_speaker"),
    _case("graph", "en", ["hallway motion"], "binary_sensor.hallway_motion"),
    _case(
        "graph",
        "nl",
        ["slaapkamer temperatuur"],
        Where(device_class="temperature", area="master_bedroom"),
    ),
    _case("graph", "de", ["Büro Steckdose"], Where("switch", "outlet", "office")),
    _case("graph", "nl", ["washok stopcontact"], Where("switch", "outlet", "washok")),
    _case("graph", "en", ["dining room window"], "binary_sensor.dining_room_window"),
    _case("graph", "en", ["guest room radiator"], "climate.guest_room_radiator"),
    _case("graph", "de", ["Garten Bewässerung"], "valve.sprinkler"),
    _case("graph", "en", ["office lights"], Where(domain="light", area="office")),
    _case("graph", "en", ["landing motion"], "binary_sensor.landing_motion"),
    _case("graph", "de", ["Schlafzimmer Fenster"], Where("binary_sensor", "window")),
    _case("graph", "nl", ["kinderkamer lamp"], Where("light", area="kinderzimmer")),
    _case("graph", "en", ["garage plug"], Where("switch", area="garage")),
    _case("graph", "en", ["hallway battery"], Where("sensor", "battery", "hallway")),
    # A floor and a kind of thing.
    _case("floor", "en", ["upstairs temperature"], UPSTAIRS_TEMPERATURE),
    _case("floor", "nl", ["boven temperatuur"], UPSTAIRS_TEMPERATURE),
    _case("floor", "de", ["Obergeschoss Temperatur"], UPSTAIRS_TEMPERATURE),
    _case(
        "floor",
        "en",
        ["downstairs motion"],
        Where("binary_sensor", "motion", floor="ground"),
    ),
    _case(
        "floor",
        "en",
        ["ground floor windows"],
        Where("binary_sensor", "window", floor="ground"),
    ),
    _case("floor", "nl", ["zolder lampen"], ATTIC_LIGHTS),
    _case("floor", "de", ["Dachboden Licht"], ATTIC_LIGHTS),
    _case("floor", "en", ["upstairs blinds"], Where("cover", floor="first")),
    _case("floor", "en", ["attic humidity"], "sensor.washok_humidity"),
    _case("floor", "en", ["first floor lights"], Where("light", floor="first")),
    _case("floor", "de", ["Erdgeschoss Rollladen"], Where("cover", floor="ground")),
    _case(
        "floor",
        "nl",
        ["begane grond ramen"],
        Where(device_class="window", floor="ground"),
    ),
    # The words people use for a kind of thing.
    _case("synonym", "en", ["sockets"], OUTLETS),
    _case("synonym", "nl", ["stopcontacten"], OUTLETS),
    _case("synonym", "de", ["Steckdosen"], OUTLETS),
    _case("synonym", "en", ["plugs"], OUTLETS),
    _case("synonym", "en", ["outlets"], OUTLETS),
    _case("synonym", "en", ["lamps"], Where(domain="light")),
    _case("synonym", "nl", ["lampen"], Where(domain="light")),
    _case("synonym", "de", ["Leuchten"], Where(domain="light")),
    _case("synonym", "en", ["thermostats"], Where(domain="climate")),
    _case("synonym", "nl", ["thermostaat"], Where(domain="climate")),
    _case("synonym", "de", ["Heizung"], Where(domain="climate")),
    _case("synonym", "en", ["blinds"], Where(domain="cover")),
    _case("synonym", "en", ["shades"], Where(domain="cover")),
    _case("synonym", "nl", ["rolluiken"], Where(domain="cover")),
    _case("synonym", "de", ["Rollladen"], Where(domain="cover")),
    _case("synonym", "en", ["temperature"], Where(device_class="temperature")),
    _case("synonym", "nl", ["temperatuur"], Where(device_class="temperature")),
    _case("synonym", "de", ["Temperatur"], Where(device_class="temperature")),
    _case("synonym", "nl", ["luchtvochtigheid"], Where(device_class="humidity")),
    _case("synonym", "de", ["Bewegung"], Where(device_class="motion")),
    _case(
        "synonym",
        "en",
        ["tv"],
        Where(domain="media_player"),
        not_first="light.tv_backlight",
    ),
    _case("synonym", "nl", ["televisie"], Where(domain="media_player")),
    _case("synonym", "en", ["speakers"], Where(domain="media_player")),
    _case("synonym", "en", ["lock"], "lock.front_door"),
    _case("synonym", "de", ["Schloss"], "lock.front_door"),
    _case("synonym", "nl", ["batterij"], Where(device_class="battery")),
    _case("synonym", "de", ["Akku"], Where(device_class="battery")),
    _case("synonym", "en", ["smoke detector"], Where(device_class="smoke")),
    _case("synonym", "de", ["Rauchmelder"], Where(device_class="smoke")),
    _case("synonym", "en", ["vacuum"], "vacuum.roborock_s8"),
    _case("synonym", "de", ["Staubsauger"], "vacuum.roborock_s8"),
    _case("synonym", "en", ["heating"], Where(domain="climate")),
    _case("synonym", "nl", ["verwarming"], Where(domain="climate")),
    _case("synonym", "en", ["leak"], Where(device_class="moisture")),
    _case("synonym", "de", ["Fenster"], Where(device_class="window")),
    _case("synonym", "nl", ["deuren"], Where(device_class="door")),
    _case("synonym", "nl", ["vermogen"], Where(device_class="power")),
    _case("synonym", "de", ["Verbrauch"], Where(device_class="energy")),
    _case("synonym", "en", ["motion sensor"], Where(device_class="motion")),
    _case("synonym", "de", ["Bewegungsmelder"], Where(device_class="motion")),
    _case("synonym", "nl", ["rookmelders"], Where(device_class="smoke")),
    # Plurals.
    _case("plural", "en", ["switches"], Where(domain="switch")),
    _case("plural", "en", ["batteries"], Where(device_class="battery")),
    _case("plural", "en", ["motion sensors"], Where(device_class="motion")),
    _case("plural", "en", ["covers"], Where(domain="cover")),
    _case("plural", "en", ["scenes"], Where(domain="scene")),
    _case("plural", "en", ["automations"], Where(domain="automation")),
    _case("plural", "en", ["scripts"], Where(domain="script")),
    _case("plural", "en", ["lights upstairs"], Where("light", floor="first")),
    _case("plural", "nl", ["slaapkamer lampen"], BEDROOM_LIGHTS),
    _case("plural", "de", ["Kinderzimmer Lampen"], Where("light", area="kinderzimmer")),
    # Typos.
    _case("typo", "en", ["temprature"], Where(device_class="temperature")),
    _case("typo", "en", ["kitchn light"], KITCHEN_LIGHTS),
    _case("typo", "nl", ["thermostaat woonkamr"], "climate.living_room_thermostat"),
    _case("typo", "de", ["Schlafzimer Licht"], BEDROOM_LIGHTS),
    _case("typo", "en", ["dishwaser"], "switch.dishwasher"),
    _case("typo", "nl", ["Gazonmaier"], "lawn_mower.gazonmaaier"),
    _case("typo", "en", ["bathrom fan"], "fan.afzuiging_badkamer"),
    _case("typo", "en", ["roborok"], "vacuum.roborock_s8"),
    _case("typo", "en", ["electrcity price"], "sensor.electricity_price"),
    _case("typo", "en", ["garaje door"], "cover.garage_door"),
    _case("typo", "en", ["sprinker"], "valve.sprinkler"),
    _case("typo", "de", ["Kinderzimer"], "area:Kinderzimmer"),
    _case("typo", "nl", ["Warmtepmp"], "climate.warmtepomp"),
    # Words typed together, or apart.
    _case("joined", "en", ["livingroom"], "area:Living Room"),
    _case("joined", "en", ["living room"], "area:Living Room"),
    _case("joined", "en", ["masterbedroom"], "area:Master Bedroom"),
    _case("joined", "de", ["Kinder Zimmer"], "area:Kinderzimmer"),
    _case("joined", "en", ["guestroom radiator"], "climate.guest_room_radiator"),
    _case("joined", "en", ["frontdoor lock"], "lock.front_door"),
    _case("joined", "nl", ["woonkamerlamp"], LIVING_ROOM_LIGHTS),
    _case("joined", "de", ["Küchenlicht"], KITCHEN_LIGHTS),
    _case("joined", "nl", ["badkamerspiegel"], "light.bathroom_mirror"),
    _case("joined", "nl", ["tuin verlichting"], "light.garden_spots"),
    _case(
        "joined", "en", ["ebike"], ("switch.bike_charger", "device:E-Bike Ladegerät")
    ),
    _case("joined", "en", ["livingroom lamp"], LIVING_ROOM_LIGHTS),
    _case("joined", "nl", ["kerst boom"], "switch.christmas_tree"),
    # Filters.
    _case(
        "filter",
        "en",
        ["temperature"],
        Where(device_class="temperature", area="office"),
        kind="entity",
        area="Office",
    ),
    _case("filter", "en", ["light"], ATTIC_LIGHTS, domain="light", floor="Attic"),
    _case(
        "filter",
        "en",
        ["battery"],
        Where(device_class="battery", area="hallway"),
        device_class="battery",
        area="Hallway",
    ),
    _case(
        "filter",
        "en",
        ["kitchen"],
        "automation.kitchen_lights_on_motion",
        kind="automation",
    ),
    _case(
        "filter",
        "en",
        ["kitchen"],
        (
            "device:Kitchen Island",
            "device:Kitchen Cabinet Lighting",
            "device:Kitchen Motion Sensor",
            "device:Kitchen Climate",
            "device:Kitchen Speaker",
        ),
        kind="device",
    ),
    _case("filter", "en", ["Frenck"], "person.frenck", kind="entity"),
    _case("filter", "en", ["movie"], "scene.movie_night", kind="scene"),
    _case("filter", "en", ["movie"], "script.movie_time", kind="script"),
    _case(
        "filter",
        "en",
        ["window"],
        Where("binary_sensor", "window", floor="first"),
        domain="binary_sensor",
        floor="First Floor",
    ),
    _case("filter", "en", ["plug"], Where("switch", area="garage"), area="Garage"),
    _case("filter", "en", ["security"], "label:Security", kind="label"),
    _case(
        "filter",
        "en",
        ["upstairs"],
        (
            "area:Master Bedroom",
            "area:Kinderzimmer",
            "area:Guest Room",
            "area:Bathroom",
            "area:Landing",
        ),
        kind="area",
    ),
    _case("filter", "en", ["power"], Where(device_class="power"), device_class="power"),
    _case("filter", "nl", ["lamp"], Where("light", area="office"), area="Office"),
    _case(
        "filter", "de", ["Licht"], Where("light", floor="first"), floor="First Floor"
    ),
    _case(
        "filter", "en", ["oude stekker"], "switch.oude_stekker", include_disabled=True
    ),
    _case(
        "filter",
        "en",
        ["old hallway bulb"],
        "light.old_hallway_bulb",
        include_disabled=True,
    ),
    # Several phrasings, the best one counts.
    _case(
        "phrasings",
        "en",
        ["mower", "lawn mower", "grasmaaier"],
        "lawn_mower.gazonmaaier",
    ),
    _case(
        "phrasings",
        "nl",
        ["laadpaal", "car charger", "wallbox"],
        "switch.easee_charger",
    ),
    _case(
        "phrasings",
        "de",
        ["Waschmaschine", "washing machine", "wasmachine"],
        "switch.washing_machine",
    ),
    _case("phrasings", "en", ["solar", "zonnepanelen", "pv"], "sensor.solar_power"),
    _case("phrasings", "nl", ["warmtepomp", "heat pump"], "climate.warmtepomp"),
    _case("phrasings", "en", ["front door", "voordeur"], "binary_sensor.front_door"),
    _case(
        "phrasings",
        "en",
        ["gas meter", "gas usage", "gasverbruik"],
        "sensor.p1_meter_gas",
    ),
    _case(
        "phrasings",
        "de",
        ["Alarmanlage", "alarm system", "alarm"],
        "alarm_control_panel.alarmo",
    ),
    _case("phrasings", "en", ["robot vacuum", "stofzuiger"], "vacuum.roborock_s8"),
    _case(
        "phrasings",
        "en",
        ["house power", "power usage", "stroomverbruik"],
        "sensor.p1_meter_power",
    ),
    # Words that say little.
    _case("filler", "en", ["the lights in the kitchen"], KITCHEN_LIGHTS),
    _case("filler", "nl", ["de lampen in de keuken"], KITCHEN_LIGHTS),
    _case("filler", "de", ["die Lampen in der Küche"], KITCHEN_LIGHTS),
    _case("filler", "en", ["where is my vacuum"], "vacuum.roborock_s8"),
    _case("filler", "nl", ["alle rolluiken"], Where(domain="cover")),
    _case("filler", "en", ["all temperature sensors upstairs"], UPSTAIRS_TEMPERATURE),
    _case("filler", "de", ["der Staubsauger"], "vacuum.roborock_s8"),
    _case("filler", "nl", ["het weer"], "weather.forecast_home"),
    # Areas, floors, labels, devices, automations, scripts and scenes.
    _case("kinds", "en", ["Kitchen"], "area:Kitchen"),
    _case("kinds", "nl", ["Keuken"], "area:Kitchen"),
    _case("kinds", "de", ["Küche"], "area:Kitchen"),
    _case("kinds", "en", ["upstairs"], "floor:First Floor"),
    _case("kinds", "nl", ["Zolder"], "floor:Attic"),
    _case("kinds", "de", ["Erdgeschoss"], "floor:Ground Floor"),
    _case("kinds", "en", ["energy monitoring"], "label:Energy monitoring"),
    _case("kinds", "nl", ["Kerstverlichting"], "label:Kerstverlichting"),
    _case("kinds", "en", ["security"], "label:Security"),
    _case("kinds", "en", ["good morning"], "automation.good_morning"),
    _case("kinds", "en", ["goodnight"], "automation.goodnight"),
    _case("kinds", "en", ["leaving home"], "script.leaving_home"),
    _case("kinds", "nl", ["alle lichten uit"], "script.all_lights_off"),
    _case("kinds", "en", ["relax"], "scene.relax"),
    _case("kinds", "nl", ["ontspannen"], "scene.relax"),
    _case("kinds", "de", ["Entspannen"], "scene.relax"),
    _case("kinds", "de", ["Schlafenszeit"], "automation.kids_bedtime"),
    _case("kinds", "en", ["garden"], "area:Garden"),
    _case("kinds", "de", ["Garten"], "area:Garden"),
    _case("kinds", "nl", ["kinderkamer"], "area:Kinderzimmer"),
    _case("kinds", "en", ["kitchen room"], "area:Kitchen"),
    _case("kinds", "en", ["Pixel 9"], ("device_tracker.pixel_9", "device:Pixel 9")),
    _case(
        "kinds",
        "en",
        ["hue go"],
        (
            "device:Stehlampe",
            "device:Nachtkastje Frenck",
            "device:Nachtkastje Partner",
            "device:Bureaulamp",
            "device:Nachtlicht",
        ),
    ),
    _case(
        "kinds",
        "en",
        ["tado"],
        (
            "climate.living_room_thermostat",
            "climate.office_thermostat",
            "climate.bedroom_thermostat",
            "climate.heizung_kinderzimmer",
            "climate.guest_room_radiator",
        ),
    ),
    _case("kinds", "en", ["CPU temperature"], "sensor.udm_cpu_temperature"),
    _case("kinds", "en", ["guest mode"], "input_boolean.guest_mode"),
    _case("kinds", "nl", ["logeermodus"], "input_boolean.guest_mode"),
    _case("kinds", "en", ["laundry timer"], "timer.laundry"),
    # Whole questions, the way people ask them.
    _case("asked", "en", ["is the garage door open"], "cover.garage_door"),
    _case(
        "asked",
        "en",
        ["temperature in the bedroom"],
        Where(device_class="temperature", area="master_bedroom"),
    ),
    _case(
        "asked",
        "en",
        ["which windows are open upstairs"],
        Where(device_class="window", floor="first"),
    ),
    _case("asked", "nl", ["staat de verwarming aan"], Where(domain="climate")),
    _case("asked", "de", ["ist die Haustür zu"], "binary_sensor.front_door"),
    _case("asked", "en", ["energy usage"], Where(device_class="energy")),
    _case("asked", "en", ["power of the dishwasher"], "sensor.dishwasher_power"),
    _case("asked", "en", ["fridge"], "binary_sensor.fridge_door"),
    _case("asked", "nl", ["koelkast"], "binary_sensor.fridge_door"),
    _case("asked", "en", ["humidity bathroom"], "sensor.bathroom_humidity"),
    _case(
        "asked",
        "de",
        ["Wie warm ist es im Büro"],
        Where(device_class="temperature", area="office"),
    ),
    _case("asked", "en", ["front door camera"], "camera.deurbel"),
    # Written before the engine was tuned on them, and not tuned on after:
    # single phrasings as people type them. Ten hold one word the home does
    # not know.
    _case("natural", "en", ["is the porch light on"], "light.porch"),
    _case(
        "natural",
        "en",
        ["how warm is it in the office"],
        Where(device_class="temperature", area="office"),
    ),
    _case(
        "natural",
        "en",
        ["living room temperature"],
        Where(device_class="temperature", area="living_room"),
    ),
    _case("natural", "en", ["kids room light"], Where("light", area="kinderzimmer")),
    _case("natural", "en", ["garden sprinkler"], "valve.sprinkler"),
    _case(
        "natural",
        "en",
        ["electricity usage"],
        ("sensor.p1_meter_power", "sensor.p1_meter_energy_import"),
    ),
    _case("natural", "en", ["cozy lamp"], Where(domain="light")),
    _case("natural", "en", ["washing machine power"], "sensor.washing_machine_power"),
    _case(
        "natural",
        "en",
        ["front door battery"],
        ("sensor.front_door_battery", "sensor.front_door_lock_battery"),
    ),
    _case("natural", "en", ["smart tv"], "media_player.samsung_the_frame"),
    _case("natural", "en", ["bedroom window sensor"], "binary_sensor.bedroom_window"),
    _case("natural", "en", ["the coffee machine"], "switch.coffee_machine"),
    _case("natural", "en", ["upstairs bathroom fan"], "fan.afzuiging_badkamer"),
    _case("natural", "en", ["kitchen motion"], "binary_sensor.kitchen_motion"),
    _case("natural", "en", ["freezer plug"], "switch.freezer"),
    _case(
        "natural",
        "en",
        ["outdoor temperature"],
        (
            "sensor.outside_temperature",
            "sensor.weerstation_tuin_temperature",
            "sensor.warmtepomp_outside_temperature",
        ),
    ),
    _case("natural", "en", ["robot vacuum battery"], "sensor.roborock_s8_battery"),
    _case("natural", "en", ["doorbell camera"], "camera.deurbel"),
    _case("natural", "en", ["ac"], Where(domain="climate")),
    _case("natural", "en", ["noisy fan in the toilet"], "fan.toilet"),
    _case(
        "natural",
        "nl",
        ["temperatuur woonkamer"],
        Where(device_class="temperature", area="living_room"),
    ),
    _case("natural", "nl", ["lamp in de gang"], Where("light", area="hallway")),
    _case("natural", "nl", ["luchtvochtigheid badkamer"], "sensor.bathroom_humidity"),
    _case("natural", "nl", ["staat de wasmachine aan"], "switch.washing_machine"),
    _case("natural", "nl", ["stroomverbruik"], "sensor.p1_meter_power"),
    _case(
        "natural",
        "nl",
        ["zonnepanelen vandaag"],
        ("sensor.solar_power", "sensor.solar_energy_today"),
    ),
    _case(
        "natural", "nl", ["rolluik slaapkamer"], Where("cover", area="master_bedroom")
    ),
    _case("natural", "nl", ["beweging overloop"], "binary_sensor.landing_motion"),
    _case("natural", "nl", ["robotstofzuiger"], "vacuum.roborock_s8"),
    _case("natural", "nl", ["batterij deurbel"], "sensor.deurbel_battery"),
    _case("natural", "nl", ["gezellige lamp"], Where(domain="light")),
    _case("natural", "nl", ["verwarming kantoor"], "climate.office_thermostat"),
    _case("natural", "nl", ["slimme stekker"], OUTLETS),
    _case("natural", "nl", ["vochtigheid zolder"], "sensor.washok_humidity"),
    _case("natural", "nl", ["lekmelder"], "binary_sensor.lekmelder_washok"),
    _case(
        "natural",
        "de",
        ["Temperatur Wohnzimmer"],
        Where(device_class="temperature", area="living_room"),
    ),
    _case("natural", "de", ["Luftfeuchtigkeit Bad"], "sensor.bathroom_humidity"),
    _case("natural", "de", ["Licht im Flur"], Where("light", area="hallway")),
    _case("natural", "de", ["Steckdose Küche"], Where("switch", "outlet", "kitchen")),
    _case("natural", "de", ["Saugroboter"], "vacuum.roborock_s8"),
    _case(
        "natural",
        "de",
        ["Rollladen Schlafzimmer"],
        Where("cover", area="master_bedroom"),
    ),
    _case("natural", "de", ["Heizung Gästezimmer"], "climate.guest_room_radiator"),
    _case(
        "natural",
        "de",
        ["Stromverbrauch"],
        ("sensor.p1_meter_power", "sensor.p1_meter_energy_import"),
    ),
    _case(
        "natural",
        "de",
        ["Fenster Kinderzimmer"],
        "binary_sensor.heizung_kinderzimmer_window",
    ),
    _case("natural", "de", ["Rasenmäher Akku"], "sensor.gazonmaaier_battery"),
    _case("natural", "de", ["gemütliche Lampe"], Where(domain="light")),
    _case("natural", "de", ["Waschmaschine fertig"], "switch.washing_machine"),
    _case(
        "natural", "de", ["Wassermelder Waschküche"], "binary_sensor.lekmelder_washok"
    ),
    _case("natural", "de", ["Bewegung Bad"], "binary_sensor.bathroom_motion"),
    _case("natural", "de", ["Tür offen"], Where(device_class="door")),
    # What is not in this home, or not to be found.
    _case("negative", "en", ["swimming pool"]),
    _case("negative", "nl", ["zwembad"]),
    _case("negative", "de", ["Sauna"]),
    _case("negative", "en", ["helicopter"]),
    _case("negative", "de", ["Weinkeller"]),
    _case("negative", "nl", ["fietsenstalling"]),
    _case("negative", "en", ["xyz"]),
    _case("negative", "en", ["temperature"], kind="area"),
    _case("negative", "en", ["light"], domain="lock"),
    # Disabled, so not found. With a word left over, other plugs and
    # lights are, behind it.
    _case("negative", "nl", ["oude stekker"], not_first="switch.oude_stekker"),
    _case("negative", "en", ["old hallway bulb"], not_first="light.old_hallway_bulb"),
    # A word left over is no licence to list the whole home: not when all
    # that matched is a word as broad as sensor, and not when most of the
    # words matched nothing.
    _case("negative", "en", ["xyzzy sensor"]),
    _case("negative", "en", ["xyzzy quux sensor"]),
    _case("negative", "de", ["Weinkeller Sensor"]),
    _case("negative", "nl", ["fietsenstalling melder"]),
    _case("negative", "en", ["swimming pool temperature"]),
    _case("negative", "en", ["led"]),
    _case("negative", "en", ["gas"], "sensor.p1_meter_gas", not_first="area:Garage"),
    _case(
        "negative",
        "en",
        ["kitchen light"],
        KITCHEN_LIGHTS,
        not_first="sensor.kitchen_light_level",
    ),
    _case(
        "negative",
        "en",
        ["kitchen lights"],
        KITCHEN_LIGHTS,
        not_first="automation.kitchen_lights_on_motion",
    ),
    _case("negative", "en", ["garden"], "area:Garden", not_first="area:Garage"),
    _case(
        "negative",
        "nl",
        ["verwarming"],
        Where(domain="climate"),
        not_first="automation.verwarming_uit_bij_open_raam",
    ),
]


# At least this many questions, of which Spook gets at least this share
# right, and this much more than core does.
_QUESTIONS = 150
_HIT_RATE = 0.9
_AHEAD_OF_CORE = 0.3

# The large home, and what it may take, generous for a slow runner: reading
# it on the event loop, getting the index ready off it, and a search.
_LARGE_HOME = 3000
_SNAPSHOT_SECONDS = 1
_INDEX_SECONDS = 5
_SEARCH_SECONDS = 0.5


def _key(thing: Thing) -> str:
    """Return how a case names a thing: its entity ID, or kind and name."""
    if thing.domain is not None:
        return thing.id
    return f"{thing.kind}:{thing.name}"


def _expected(home: Home, expected: tuple[str, ...] | Where) -> set[str]:
    """Return every answer that is right, Where worked out on the home."""
    if not isinstance(expected, Where):
        return set(expected)

    floors = {area["id"]: area["floor"] for area in home["areas"]}
    devices = {device["id"]: device for device in home["devices"]}
    found = set()
    for entity in home["entities"]:
        if entity.get("disabled"):
            continue

        area = entity.get("area")
        if area is None and (device := devices.get(entity.get("device", ""))):
            area = device["area"]
        fits = (
            expected.domain in (None, entity["entity_id"].partition(".")[0]),
            expected.device_class in (None, entity.get("device_class")),
            expected.area in (None, area),
            expected.floor in (None, floors.get(area)),
        )
        if all(fits):
            found.add(entity["entity_id"])

    assert found, f"{expected} finds nothing in the home"
    return found


def _passed(found: list[str], case: Case, right: set[str]) -> bool:
    """Return whether what a search found answers the case."""
    if case.not_first is not None and found[:1] == [case.not_first]:
        return False
    if not right:
        return case.not_first is not None or not found
    return bool(right & set(found[: case.within]))


def _core_rank(
    query: str, names: Iterable[str], aliases: Iterable[str], other: Iterable[str]
) -> int | None:
    """Return the rank core's search gives a thing, or None for no match.

    The rule of `_rank` in `homeassistant/components/search/llm.py` of Home
    Assistant 2026.11, as it is: the query, case-folded, as a substring.
    Rank 0 is an exact name, 1 an exact alias, 2 a part of a name, 3 a part
    of an alias or of another field.
    """
    rank = None
    for name in names:
        folded = name.casefold()
        if folded == query:
            return 0
        if query in folded:
            rank = 2
    for alias in aliases:
        folded = alias.casefold()
        if folded == query:
            return 1
        if rank is None and query in folded:
            rank = 3
    if rank is None and any(query in value.casefold() for value in other):
        rank = 3
    return rank


type _CoreItem = tuple[str, str, str, list[str], list[str], list[str]]


def _core_items(home: Home) -> list[_CoreItem]:
    """Return what core's search looks at: kind, key, name, names, aliases, other.

    Its own items: entities by their state, so not the disabled ones, which
    have none. Devices that are not disabled, by their name, and their
    model and maker. Areas and floors by name and aliases, labels by name.
    """
    items: list[_CoreItem] = [
        (
            _core_kind(entity["entity_id"]),
            entity["entity_id"],
            entity["name"],
            [entity["name"]],
            entity.get("aliases", []),
            [entity["entity_id"]],
        )
        for entity in home["entities"]
        if not entity.get("disabled")
    ]
    items.extend(
        (
            "device",
            f"device:{device['name']}",
            device["name"],
            [device["name"]],
            [],
            [device["model"], device["manufacturer"]],
        )
        for device in home["devices"]
        if not device.get("disabled")
    )
    items.extend(
        (
            kind,
            f"{kind}:{place['name']}",
            place["name"],
            [place["name"]],
            place["aliases"],
            [],
        )
        for kind in ("area", "floor")
        for place in home[f"{kind}s"]
    )
    items.extend(
        ("label", f"label:{label['name']}", label["name"], [label["name"]], [], [])
        for label in home["labels"]
    )
    return items


def _core_kind(entity_id: str) -> str:
    """Return the type core's search lists an entity under."""
    domain = entity_id.partition(".")[0]
    return domain if domain in ("automation", "script", "scene") else "entity"


# The order core lists its types in. Floors came in 2026.12, after areas.
_CORE_TYPES = (
    "entity",
    "device",
    "area",
    "floor",
    "label",
    "automation",
    "script",
    "scene",
)


def _core_search(items: list[Any], case: Case) -> list[str]:
    """Return what core's search finds for a case, best first.

    Core takes one query. It is handed each phrasing, and a thing counts at
    the best rank any of them gives it, which is kinder than a model calling
    it once. Its type filter is the kind filter. It has no other filter.
    """
    best: dict[str, tuple[int, int, str]] = {}
    for query in case.queries:
        folded = query.casefold()
        for kind, key, name, names, aliases, other in items:
            if case.filters.get("kind") not in (None, kind):
                continue
            if (rank := _core_rank(folded, names, aliases, other)) is None:
                continue
            if key not in best or rank < best[key][0]:
                best[key] = (rank, _CORE_TYPES.index(kind), name.casefold())
    return sorted(best, key=lambda key: (best[key], key))


async def _resolve(hass: HomeAssistant, filters: dict[str, Any]) -> dict[str, Any]:
    """Return the filters of a case, with areas and floors by their ID."""
    resolved = dict(filters)
    if (area := resolved.pop("area", None)) is not None:
        entry = ar.async_get(hass).async_get_area_by_name(area)
        assert entry is not None
        resolved["area_id"] = entry.id
    if (floor := resolved.pop("floor", None)) is not None:
        entry = fr.async_get(hass).async_get_floor_by_name(floor)
        assert entry is not None
        resolved["floor_id"] = entry.floor_id
    return resolved


def _rate(
    results: Iterable[tuple[Case, bool]], by: Callable[[Case], str]
) -> dict[str, tuple[int, int]]:
    """Return how many cases passed of how many, by a property of the case."""
    rates: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for case, passed in results:
        rates[by(case)][0] += passed
        rates[by(case)][1] += 1
    return {name: (passed, total) for name, (passed, total) in rates.items()}


def _report(spook: list[tuple[Case, bool]], core: list[tuple[Case, bool]]) -> str:
    """Return both hit rates, overall, by language and by capability."""
    lines = []
    for title, by in (
        ("overall", lambda _: "all"),
        ("language", lambda case: case.language),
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


async def test_benchmark(hass: HomeAssistant) -> None:
    """Test Spook finds what each question means, clearly more often than core."""
    home = medium_home()
    await async_load_home(hass, home)
    index = HomeIndex(async_snapshot(hass))
    core_items = _core_items(home)

    spook: list[tuple[Case, bool]] = []
    core: list[tuple[Case, bool]] = []
    misses = []
    for case in CASES:
        right = _expected(home, case.expected)
        found = [
            _key(hit.thing)
            for hit in index.search(
                case.queries, **await _resolve(hass, case.filters)
            ).hits
        ]
        passed = _passed(found, case, right)
        spook.append((case, passed))
        if not passed:
            misses.append(
                f"{case.capability} {list(case.queries)} {case.filters}: {found[:5]}"
            )

        # Within the same top five as Spook gets at most.
        core_found = _core_search(core_items, case)
        core.append((case, _passed(core_found, case, right)))

    report = _report(spook, core)
    rate = sum(passed for _, passed in spook) / len(CASES)
    core_rate = sum(passed for _, passed in core) / len(CASES)
    print(report, *misses, sep="\n")  # noqa: T201
    assert len(CASES) >= _QUESTIONS
    assert rate >= _HIT_RATE, f"{report}\nMisses:\n" + "\n".join(misses)
    assert rate >= core_rate + _AHEAD_OF_CORE, report


def _time(function: Callable[[], Any], rounds: int) -> float:
    """Return the best time a function took of a few rounds, in seconds."""
    best = float("inf")
    for _ in range(rounds):
        started = time.perf_counter()
        function()
        best = min(best, time.perf_counter() - started)
    return best


async def test_large_home_timing(hass: HomeAssistant) -> None:
    """Test a home of 3,000 entities indexes and searches in good time."""
    home = large_home()
    await async_load_home(hass, home)

    things = async_snapshot(hass)
    assert len([thing for thing in things if thing.domain]) >= _LARGE_HOME

    snapshot = _time(lambda: async_snapshot(hass), 3)
    build = _time(lambda: HomeIndex(things), 3)

    # The first search looks closer at things for the first time, after
    # that they are ready.
    index = HomeIndex(things)
    first = _time(lambda: index.search(["kitchen light"]), 1)
    searches = {
        query: _time(lambda query=query: index.search([query]), 5)
        for query in (
            "kitchen light",
            "second floor temperature",
            "sockets",
            "bedrom lamp",
            "the lights in the third floor office",
            "cozy kitchen lamp",
        )
    }
    several = _time(
        lambda: index.search(["kitchen light", "keuken lamp", "Küchenlicht"]), 5
    )

    timings = (
        f"snapshot {snapshot * 1000:.0f} ms, index {build * 1000:.0f} ms, "
        f"first search {first * 1000:.0f} ms, "
        + ", ".join(
            f"{query!r} {seconds * 1000:.0f} ms" for query, seconds in searches.items()
        )
        + f", three phrasings {several * 1000:.0f} ms"
    )
    print(timings)  # noqa: T201
    assert snapshot < _SNAPSHOT_SECONDS, timings
    assert build < _INDEX_SECONDS, timings
    assert max(first, *searches.values(), several) < _SEARCH_SECONDS, timings

    # Big, and still right.
    found = index.search(["third floor kitchen light"]).hits
    assert found
    assert found[0].thing.domain == "light"
    assert found[0].thing.area == "Third Floor Kitchen"
