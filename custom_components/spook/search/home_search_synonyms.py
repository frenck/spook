"""Spook - Your homie. The words people use for the kinds of things in a home.

A person asks for a socket, a model passes that on, and Home Assistant calls
it a switch. This is the short list that bridges the two: each word, in
English, Dutch or German, with the domains and device classes it stands for.

Kept short on purpose. A word goes in when people really use it for that
kind of thing, not when it is only related. It is not a thesaurus: a word
that means something else just as often stays out, as it would put the
wrong things first.

What a domain or device class is called itself, like `light`, `cover` or
`temperature`, needs no entry: the search knows those already. Only where
people mean more by it: a binary sensor is a sensor too. Plurals in
English need none either. Dutch and German plurals do, where they are more
than an `n` or `en` on the word. Accents are taken off before a word is
looked up, so `Tür` is `tur` too.
"""

from __future__ import annotations

# The kinds that are not an entity's domain or device class: what the search
# finds besides entities.
AREA = "area"
DEVICE = "device"
ENTITY = "entity"
FLOOR = "floor"
LABEL = "label"

_SENSOR = ("sensor", "binary_sensor")
_LIGHT = ("light",)
_PLUG = ("switch", "outlet")
_CLIMATE = ("climate",)
_COVER = ("cover",)
# A cover with the device class the word names comes first: a curtain is a
# cover, but not every cover is a curtain, an awning is not.
_BLIND = (*_COVER, "blind")
_CURTAIN = (*_COVER, "curtain")
_SHADE = (*_COVER, "shade")
_SHUTTER = (*_COVER, "shutter")
_AWNING = (*_COVER, "awning")
_TEMPERATURE = ("temperature",)
_HUMIDITY = ("humidity",)
_MOTION = ("motion", "occupancy")
_PRESENCE = ("presence", "occupancy")
# A binary sensor calls a garage door garage_door, a cover calls it garage.
_DOOR = ("door", "garage_door", "garage")
_WINDOW = ("window",)
_MEDIA = ("media_player",)
_LOCK = ("lock",)
_FAN = ("fan",)
_VACUUM = ("vacuum",)
_MOWER = ("lawn_mower",)
_ROBOT = ("vacuum", "lawn_mower")
_BATTERY = ("battery",)
_POWER = ("power",)
_ENERGY = ("energy",)
_USE = ("energy", "power")
_CAMERA = ("camera",)
_ALARM = ("alarm_control_panel",)
_SMOKE = ("smoke",)
_LEAK = ("moisture",)
_ILLUMINANCE = ("illuminance",)
_WEATHER = ("weather",)
_PERSON = ("person",)
_AUTOMATION = ("automation",)
_SCRIPT = ("script",)
_SCENE = ("scene",)

SYNONYMS: dict[str, tuple[str, ...]] = {
    # Lights.
    "lamp": _LIGHT,
    "bulb": _LIGHT,
    "lighting": _LIGHT,
    "licht": _LIGHT,
    "lampe": _LIGHT,
    "leuchte": _LIGHT,
    "verlichting": _LIGHT,
    "beleuchtung": _LIGHT,
    # Plugs and switches.
    "socket": _PLUG,
    "plug": _PLUG,
    "outlet": _PLUG,
    "stopcontact": _PLUG,
    "contactdoos": _PLUG,
    "stekker": _PLUG,
    "schakelaar": _PLUG,
    "steckdose": _PLUG,
    "zwischenstecker": _PLUG,
    "schalter": _PLUG,
    # Heating and cooling.
    "thermostat": _CLIMATE,
    "thermostaat": _CLIMATE,
    "heating": _CLIMATE,
    "verwarming": _CLIMATE,
    "heizung": _CLIMATE,
    "ac": _CLIMATE,
    "airco": _CLIMATE,
    "aircon": _CLIMATE,
    "klimaanlage": _CLIMATE,
    "hvac": _CLIMATE,
    # What covers a window or a door.
    "blind": _BLIND,
    "shade": _SHADE,
    "shutter": _SHUTTER,
    "curtain": _CURTAIN,
    "rolluik": _SHUTTER,
    "zonwering": _COVER,
    "gordijn": _CURTAIN,
    "rollladen": _SHUTTER,
    "rolladen": _SHUTTER,
    "jalousie": _BLIND,
    "markise": _AWNING,
    "rollo": _SHADE,
    "vorhang": _CURTAIN,
    # Sensors. To people a binary sensor is a sensor too.
    "sensor": _SENSOR,
    "detector": _SENSOR,
    "melder": _SENSOR,
    "fühler": _SENSOR,
    # Measurements.
    "temp": _TEMPERATURE,
    "temperatuur": _TEMPERATURE,
    "temperatur": _TEMPERATURE,
    "vochtigheid": _HUMIDITY,
    "luchtvochtigheid": _HUMIDITY,
    "feuchtigkeit": _HUMIDITY,
    "luftfeuchtigkeit": _HUMIDITY,
    "luftfeuchte": _HUMIDITY,
    "movement": _MOTION,
    "beweging": _MOTION,
    "bewegung": _MOTION,
    "pir": _MOTION,
    "aanwezigheid": _PRESENCE,
    "anwesenheit": _PRESENCE,
    "batterij": _BATTERY,
    "accu": _BATTERY,
    "batterie": _BATTERY,
    "akku": _BATTERY,
    "usage": _USE,
    "consumption": _USE,
    "vermogen": _POWER,
    "leistung": _POWER,
    "energie": _ENERGY,
    "verbruik": _USE,
    "verbrauch": _USE,
    "electricity": _USE,
    "stroom": _USE,
    "strom": _USE,
    "lux": _ILLUMINANCE,
    "lichtsterkte": _ILLUMINANCE,
    "helligkeit": _ILLUMINANCE,
    "rook": _SMOKE,
    "rookmelder": _SMOKE,
    "rauch": _SMOKE,
    "rauchmelder": _SMOKE,
    "leak": _LEAK,
    "lek": _LEAK,
    "lekkage": _LEAK,
    "lekmelder": _LEAK,
    "watermelder": _LEAK,
    "wasserleck": _LEAK,
    "wassermelder": _LEAK,
    # Doors and windows, as a sensor reports them open.
    "deur": _DOOR,
    "tür": _DOOR,
    "tuer": _DOOR,
    "raam": _WINDOW,
    "ramen": _WINDOW,
    "fenster": _WINDOW,
    # Things in the house.
    "tv": _MEDIA,
    "television": _MEDIA,
    "televisie": _MEDIA,
    "fernseher": _MEDIA,
    "speaker": _MEDIA,
    "luidspreker": _MEDIA,
    "lautsprecher": _MEDIA,
    "slot": _LOCK,
    "schloss": _LOCK,
    "ventilator": _FAN,
    "lüfter": _FAN,
    "stofzuiger": _VACUUM,
    "robotstofzuiger": _VACUUM,
    "staubsauger": _VACUUM,
    "saugroboter": _VACUUM,
    "robot": _ROBOT,
    "mower": _MOWER,
    "grasmaaier": _MOWER,
    "maaier": _MOWER,
    "rasenmaher": _MOWER,
    "mahroboter": _MOWER,
    "kamera": _CAMERA,
    "alarm": _ALARM,
    "alarmanlage": _ALARM,
    "weer": _WEATHER,
    "wetter": _WEATHER,
    "persoon": _PERSON,
    # What the search finds besides entities.
    "room": (AREA,),
    "kamer": (AREA,),
    "ruimte": (AREA,),
    "raum": (AREA,),
    "zimmer": (AREA,),
    "verdieping": (FLOOR,),
    "etage": (FLOOR,),
    "stockwerk": (FLOOR,),
    "geschoss": (FLOOR,),
    "apparaat": (DEVICE,),
    "gerät": (DEVICE,),
    "entiteit": (ENTITY,),
    "entität": (ENTITY,),
    "automatisering": _AUTOMATION,
    "automatisierung": _AUTOMATION,
    "skript": _SCRIPT,
    "scène": _SCENE,
    "szene": _SCENE,
}

# Kinds so broad that naming one says next to nothing: most of a home is a
# sensor of some sort. A question that only gets this far is no match.
GENERIC = frozenset({"sensor", "binary_sensor", ENTITY, DEVICE})

# Words that mean the very same thing, the short form next to the long one,
# in whatever language. A device called the one is found by the other, in
# its name and aliases too: `tv` finds the one with the alias Television.
EQUIVALENTS: tuple[tuple[str, ...], ...] = (
    ("tv", "television", "televisie", "fernseher"),
    ("ac", "airco", "aircon", "airconditioning", "klimaanlage"),
    ("vacuum", "stofzuiger", "robotstofzuiger", "staubsauger", "saugroboter"),
    ("mower", "lawnmower", "grasmaaier", "gazonmaaier", "rasenmaher"),
    ("fridge", "refrigerator", "koelkast", "kuhlschrank"),
    ("washer", "washingmachine", "wasmachine", "waschmaschine"),
    ("dryer", "droger", "trockner"),
)
