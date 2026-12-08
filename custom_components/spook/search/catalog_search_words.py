"""Spook - Your homie. The words people use for what Home Assistant can do.

A person asks to dim the lights, a model passes that on, and Home Assistant
calls it `light.turn_on` with a brightness. The names and descriptions of
actions, triggers and conditions come from Home Assistant, in the house's
language and in English. This is the short list on top: words that mean
the same as the words in those names, in English, Dutch and German, and the
triggers, conditions and building blocks Home Assistant has no description
of to read.

Kept short on purpose, like the words of the home search. A word goes in
when people really use it for that, not when it is only related.
"""

from __future__ import annotations

from dataclasses import dataclass

from .home_search_synonyms import AREA, DEVICE, ENTITY, FLOOR, LABEL, SYNONYMS

ACTION = "action"
TRIGGER = "trigger"
CONDITION = "condition"
HELPER = "helper"

# The kinds of the home search that are not a domain or a device class. An
# action is never one of those, so their synonyms stay out.
_NOT_A_DOMAIN = frozenset({AREA, DEVICE, ENTITY, FLOOR, LABEL})

_NOTIFY = ("notify",)
_SELECT = ("select", "input_select")

# What comes back on its own, like every hour: a kind of trigger.
RECURRING = "recurring"

# What a word stands for: the kind of thing an action, a trigger or a
# condition is about, or the kind it is itself. The words people use for a
# light or a thermostat come from the home search.
CATALOG_SYNONYMS: dict[str, tuple[str, ...]] = {
    **{
        word: targets
        for word, targets in SYNONYMS.items()
        if not _NOT_A_DOMAIN.intersection(targets)
    },
    # Messages go to a phone through notify.
    "phone": _NOTIFY,
    "mobile": _NOTIFY,
    "telefoon": _NOTIFY,
    "gsm": _NOTIFY,
    "handy": _NOTIFY,
    "smartphone": _NOTIFY,
    "zon": ("sun",),
    "sonne": ("sun",),
    # The kinds themselves, as people say them.
    "service": (ACTION,),
    "actie": (ACTION,),
    "aktion": (ACTION,),
    "auslöser": (TRIGGER,),
    "voorwaarde": (CONDITION,),
    "bedingung": (CONDITION,),
    # Words that start a trigger or a condition. "When" is the moment
    # something happens, "if" whether something is so. Dutch and German
    # say both with the same word.
    "when": (TRIGGER,),
    "whenever": (TRIGGER,),
    "once": (TRIGGER,),
    "wanneer": (TRIGGER,),
    "zodra": (TRIGGER,),
    "sobald": (TRIGGER,),
    "if": (CONDITION,),
    "falls": (CONDITION,),
    "only": (CONDITION,),
    "alleen": (CONDITION,),
    "nur": (CONDITION,),
    # Time that comes back.
    **dict.fromkeys(
        (
            "every",
            "each",
            "hourly",
            "daily",
            "periodically",
            "elke",
            "elk",
            "iedere",
            "ieder",
            "uurlijks",
            "dagelijks",
            "alle",
            "jede",
            "jeden",
            "jedes",
            "stündlich",
            "täglich",
        ),
        (RECURRING,),
    ),
    # A list to pick one from.
    "dropdown": _SELECT,
    "keuzelijst": _SELECT,
    "keuzemenu": _SELECT,
    "auswahlliste": _SELECT,
    "auswahlmenü": _SELECT,
    "als": (TRIGGER, CONDITION),
    "wenn": (TRIGGER, CONDITION),
}

# Numbers written as words, which say how much, not what to do: "every five
# minutes" is a time pattern. Up to twenty, in English, Dutch and German.
# Not `half`: that is a position, and `een` and `ein` are little words
# already.
NUMBER_WORDS = frozenset(
    {
        # English.
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
        "twenty",
        # Dutch.
        "twee",
        "drie",
        "vier",
        "vijf",
        "zes",
        "zeven",
        "acht",
        "negen",
        "tien",
        "elf",
        "twaalf",
        "dertien",
        "veertien",
        "vijftien",
        "zestien",
        "zeventien",
        "achttien",
        "negentien",
        "twintig",
        # German.
        "eins",
        "zwei",
        "drei",
        "fünf",
        "sechs",
        "sieben",
        "neun",
        "zehn",
        "zwölf",
        "dreizehn",
        "vierzehn",
        "fünfzehn",
        "sechzehn",
        "siebzehn",
        "achtzehn",
        "neunzehn",
        "zwanzig",
    }
)

# Kinds of an item beyond its own, its domain and what it acts on.
ITEM_KINDS: dict[tuple[str, str], tuple[str, ...]] = {
    (TRIGGER, "time_pattern"): (RECURRING,),
    (TRIGGER, "spook.cron"): (RECURRING,),
}

# Kinds so broad that naming one says next to nothing.
CATALOG_GENERIC = frozenset({ACTION, TRIGGER, CONDITION, HELPER})

# What each domain acts on, beyond its own name: an action on a cover opens
# a garage door as much as a blind. The device classes, as people say them.
DOMAIN_KINDS: dict[str, tuple[str, ...]] = {
    "cover": (
        "awning",
        "blind",
        "curtain",
        "damper",
        "door",
        "garage",
        "gate",
        "shade",
        "shutter",
        "window",
    ),
    "switch": ("outlet",),
    "lock": ("door",),
    "media_player": ("tv", "speaker", "receiver"),
    "climate": ("thermostat",),
}

# Words that mean the very same, in whatever language. Written the way they
# are typed: a phrase is matched with its words run together, so `turn on`
# is found in a name that says "Turn on".
CATALOG_EQUIVALENTS: tuple[tuple[str, ...], ...] = (
    (
        "turn on",
        "switch on",
        "power on",
        "aan",
        "aanzetten",
        "aandoen",
        "inschakelen",
        "einschalten",
        "anschalten",
        "anmachen",
    ),
    (
        "turn off",
        "switch off",
        "power off",
        "uit",
        "uitzetten",
        "uitdoen",
        "uitschakelen",
        "aus",
        "ausschalten",
        "abschalten",
        "ausmachen",
    ),
    # A state, as much as what to do: "is the light on", "licht aan". In
    # Dutch and German the same word says what to do, so it is in both.
    ("on", "aan"),
    ("off", "uit", "aus"),
    ("open", "openen", "opendoen", "öffnen", "aufmachen"),
    ("close", "shut", "dicht", "sluiten", "dichtdoen", "schließen", "zumachen"),
    ("turn up", "increase", "raise", "louder", "verhogen", "harder", "lauter"),
    ("turn down", "decrease", "lower", "softer", "verlagen", "zachter", "leiser"),
    ("set", "zet", "zetten", "instellen", "stel", "einstellen", "stellen"),
    ("send", "stuur", "sturen", "versturen", "senden", "schicken", "verschicken"),
    (
        "notification",
        "notify",
        "melding",
        "notificatie",
        "benachrichtigung",
        "mitteilung",
    ),
    ("message", "bericht", "berichtje", "nachricht"),
    ("brightness", "helderheid", "helligkeit"),
    # Dimming is turning the brightness down, not any change of it.
    (
        "dim",
        "dimmen",
        "decrease brightness",
        "helderheid verlagen",
        "helligkeit verringern",
    ),
    ("temperature", "temperatuur", "temperatur", "degrees", "graden", "grad"),
    ("volume", "lautstärke", "geluid"),
    ("play", "afspelen", "spelen", "abspielen", "spielen"),
    ("music", "muziek", "musik", "media"),
    ("run", "execute", "uitvoeren", "ausführen"),
    ("restart", "reboot", "herstarten", "herstart", "neustarten", "neustart"),
    ("wait", "wachten", "wacht", "warten"),
    ("activate", "activeren", "aktivieren"),
    ("create", "aanmaken", "maken", "anlegen", "erstellen", "erzeugen"),
    ("add", "toevoegen", "hinzufügen"),
    (
        "select",
        "pick",
        "choose",
        "kies",
        "kiezen",
        "selecteren",
        "wählen",
        "auswählen",
    ),
    ("option", "optie", "keuze", "auswahl"),
    # Where a cover stands, or how far a fan runs: a position, a percentage.
    (
        "position",
        "percentage",
        "percent",
        "halfway",
        "half",
        "positie",
        "stand",
        "procent",
        "halverwege",
        "halfopen",
        "prozent",
        "halb",
        "halbe",
        "stellung",
    ),
    ("area", "room", "kamer", "ruimte", "raum", "zimmer", "bereich"),
    (
        "person",
        "persons",
        "people",
        "someone",
        "somebody",
        "anyone",
        "anybody",
        "iemand",
        "persoon",
        "personen",
        "mensen",
        "jemand",
        "leute",
    ),
    # Being home, in an automation, is being in the home zone.
    ("zone", "home", "thuis", "zuhause", "hause"),
    (
        "enter",
        "entered",
        "arrive",
        "arrives",
        "come home",
        "comes home",
        "get home",
        "gets home",
        "got home",
        "betreden",
        "aankomen",
        "aankomt",
        "thuiskomen",
        "thuiskomt",
        "thuiskom",
        "betreten",
        "ankommen",
        "heimkommen",
        "heimkommt",
        "nach hause kommen",
        "nach hause kommt",
        "nach hause komme",
        "nach hause",
    ),
    ("leave", "left", "leaves", "verlaten", "vertrekken", "weggaan", "verlassen"),
    (
        "sunset",
        "sundown",
        "zonsondergang",
        "ondergaat",
        "ondergang",
        "sonnenuntergang",
        "untergeht",
        "untergang",
    ),
    (
        "sunrise",
        "sunup",
        "zonsopkomst",
        "zonsopgang",
        "opkomt",
        "opgaat",
        "sonnenaufgang",
        "aufgeht",
        "aufgang",
    ),
    (
        "todo",
        "to do",
        "shopping list",
        "boodschappenlijst",
        "boodschappenlijstje",
        "takenlijst",
        "einkaufsliste",
        "aufgabenliste",
    ),
    # How long, as the field of an action calls it, and as people say it.
    (
        "duration",
        "duur",
        "dauer",
        "seconds",
        "minutes",
        "hours",
        "seconden",
        "seconde",
        "minuten",
        "minuut",
        "uren",
        "uur",
        "sekunden",
        "sekunde",
        "minute",
        "stunden",
        "stunde",
    ),
)

# Words that say little in a question about what to do, in English, Dutch
# and German. They count when they match, they never leave a thing out. The
# little words of the home search, and the words that start a trigger or a
# condition, which say what kind it is, not which one. In English, `on` and
# `off` say little on their own: `turn on` is matched with its words run
# together, and "play it on the speaker" is not about turning anything on.
# The Dutch and German `aan`, `uit` and `aus` say what to do.
CATALOG_FILLER = frozenset(
    {
        # English.
        "a",
        "all",
        "an",
        "and",
        "any",
        "anything",
        "are",
        "at",
        "can",
        "during",
        "every",
        "find",
        "for",
        "from",
        "goes",
        # Everything here is Home Assistant's: named along with other words,
        # it says nothing. On its own, it still finds Home Assistant's own.
        # Written as two words, the search leaves the pair out itself: a
        # `home` on its own is where people are.
        "ha",
        "hass",
        "homeassistant",
        "house",
        "i",
        "if",
        "we",
        "in",
        "into",
        "is",
        "it",
        "me",
        "my",
        "of",
        "off",
        "on",
        "once",
        "only",
        "please",
        "show",
        "something",
        "the",
        "then",
        "to",
        "until",
        "what",
        "when",
        "whenever",
        "where",
        "which",
        "with",
        # Dutch.
        "al",
        "alle",
        "alleen",
        "als",
        "de",
        "een",
        "en",
        "gaat",
        "het",
        "huis",
        "iets",
        "ik",
        "met",
        "mijn",
        "naar",
        "op",
        "staat",
        "te",
        "tijdens",
        "tot",
        "van",
        "waar",
        "wanneer",
        "welke",
        "wij",
        "zijn",
        "zodra",
        # German.
        "auf",
        "aufs",
        "bis",
        "das",
        "dem",
        "den",
        "der",
        "die",
        "ein",
        "eine",
        "etwas",
        "falls",
        "geht",
        "haus",
        "ich",
        "im",
        "ist",
        "mein",
        "meine",
        "mit",
        "nach",
        "nur",
        "sind",
        "sobald",
        "und",
        "von",
        "während",
        "welche",
        "wenn",
        "wir",
        "wo",
        "zu",
        "zum",
        "zur",
    }
)


@dataclass(frozen=True, slots=True)
# All there is to know of one, in one place.
# pylint: disable-next=too-many-instance-attributes
class Classic:
    """A trigger, condition or building block Home Assistant does not describe.

    Home Assistant describes its newer triggers and conditions, and every
    action, in files Spook reads. The classic ones, like `state` or `time`,
    and the building blocks of a script, like `delay`, the automation
    editor describes itself, in the frontend. So these are kept by hand,
    with the words people use for them in Dutch and German.
    """

    kind: str
    id: str
    name: str
    description: str
    #: Other words for it, in English, Dutch and German.
    words: tuple[str, ...]
    #: What has to be loaded for it to be there: an integration, or what
    #: Home Assistant lists it under. None for what is always there.
    needs: str | None = None
    required: tuple[str, ...] = ()
    optional: tuple[str, ...] = ()


CLASSICS: tuple[Classic, ...] = (
    # Triggers.
    Classic(
        TRIGGER,
        "state",
        "State",
        "When an entity changes state, or an attribute of it changes, "
        "optionally from or to a state and for a while.",
        ("state change", "changes", "toestand", "verandert", "zustand", "ändert"),
        needs="homeassistant",
        required=("entity_id",),
        optional=("from", "to", "not_from", "not_to", "attribute", "for"),
    ),
    Classic(
        TRIGGER,
        "numeric_state",
        "Numeric state",
        "When a number, like a temperature or a battery level, goes above "
        "or below a value.",
        (
            "above",
            "below",
            "threshold",
            "boven",
            "onder",
            "drempel",
            "numerieke toestand",
            "über",
            "unter",
            "schwellenwert",
            "numerischer zustand",
        ),
        needs="homeassistant",
        required=("entity_id",),
        optional=("above", "below", "attribute", "value_template", "for"),
    ),
    Classic(
        TRIGGER,
        "time",
        "Time",
        "At a time of day, or at the time an input datetime or a timestamp "
        "sensor holds.",
        (
            "at",
            "clock",
            "morning",
            "evening",
            "night",
            "tijd",
            "tijdstip",
            "ochtend",
            "avond",
            "zeit",
            "uhrzeit",
            "morgens",
            "abends",
        ),
        needs="homeassistant",
        required=("at",),
        optional=("weekday",),
    ),
    Classic(
        TRIGGER,
        "time_pattern",
        "Time pattern",
        "Every so many hours, minutes or seconds.",
        (
            "every",
            "interval",
            "periodically",
            "tijdpatroon",
            "elke",
            "iedere",
            "zeitmuster",
            "alle",
            "jede",
        ),
        needs="homeassistant",
        optional=("hours", "minutes", "seconds"),
    ),
    Classic(
        TRIGGER,
        "event",
        "Event",
        "When an event of a type is fired, optionally with some event data.",
        ("gebeurtenis", "ereignis"),
        needs="homeassistant",
        required=("event_type",),
        optional=("event_data", "context"),
    ),
    Classic(
        TRIGGER,
        "homeassistant",
        "Home Assistant start or shutdown",
        "When Home Assistant starts, or shuts down.",
        ("start", "starts", "startup", "shutdown", "opstarten", "afsluiten"),
        needs="homeassistant",
        required=("event",),
    ),
    Classic(
        TRIGGER,
        "sun",
        "Sun",
        "At sunrise or sunset, with an offset if you like.",
        ("zon", "sonne"),
        needs="sun",
        required=("event",),
        optional=("offset",),
    ),
    Classic(
        TRIGGER,
        "zone",
        "Zone",
        "When a person or a device tracker enters or leaves a zone.",
        ("zone",),
        needs="zone",
        required=("entity_id", "zone", "event"),
    ),
    Classic(
        TRIGGER,
        "template",
        "Template",
        "When a template turns true.",
        ("sjabloon", "vorlage"),
        needs="template",
        required=("value_template",),
        optional=("for",),
    ),
    Classic(
        TRIGGER,
        "device",
        "Device",
        "What a device offers to trigger on, like a button on a remote.",
        ("apparaat", "gerät", "button press", "knop", "taste"),
        needs="device_automation",
        required=("device_id", "domain", "type"),
    ),
    Classic(
        TRIGGER,
        "persistent_notification",
        "Persistent notification",
        "When a persistent notification is added, updated or removed.",
        ("melding", "benachrichtigung"),
        needs="persistent_notification",
        optional=("notification_id", "update_type"),
    ),
    Classic(
        TRIGGER,
        "calendar",
        "Calendar event",
        "When a calendar event starts or ends, with an offset if you like.",
        ("agenda", "kalender", "afspraak", "termin"),
        needs="calendar",
        required=("entity_id", "event"),
        optional=("offset",),
    ),
    Classic(
        TRIGGER,
        "mqtt",
        "MQTT",
        "When a message is published on an MQTT topic.",
        ("topic", "bericht", "nachricht"),
        needs="mqtt",
        required=("topic",),
        optional=("payload", "value_template", "encoding", "qos"),
    ),
    Classic(
        TRIGGER,
        "webhook",
        "Webhook",
        "When a webhook is called.",
        ("url", "http"),
        needs="webhook",
        required=("webhook_id",),
        optional=("allowed_methods", "local_only"),
    ),
    Classic(
        TRIGGER,
        "tag",
        "Tag",
        "When a tag, like an NFC tag, is scanned.",
        ("nfc", "scanned", "gescand", "gescannt"),
        needs="tag",
        required=("tag_id",),
        optional=("device_id",),
    ),
    Classic(
        TRIGGER,
        "geo_location",
        "Geolocation",
        "When a geolocation event, like an earthquake, enters or leaves a zone.",
        ("geolocatie", "geolokalisierung"),
        needs="geo_location",
        required=("source", "zone", "event"),
    ),
    Classic(
        TRIGGER,
        "conversation",
        "Sentence",
        "When someone says a sentence to Assist.",
        ("assist", "voice", "say", "says", "zin", "zegt", "satz", "sagt"),
        needs="conversation",
        required=("command",),
    ),
    # Conditions.
    Classic(
        CONDITION,
        "state",
        "State",
        "Whether an entity is in a state, or has been for a while.",
        ("toestand", "zustand"),
        required=("entity_id", "state"),
        optional=("attribute", "for", "match"),
    ),
    Classic(
        CONDITION,
        "numeric_state",
        "Numeric state",
        "Whether a number, like a temperature or a battery level, is above "
        "or below a value.",
        (
            "above",
            "below",
            "boven",
            "onder",
            "numerieke toestand",
            "über",
            "unter",
            "numerischer zustand",
        ),
        required=("entity_id",),
        optional=("above", "below", "attribute", "value_template"),
    ),
    Classic(
        CONDITION,
        "template",
        "Template",
        "Whether a template renders true.",
        ("sjabloon", "vorlage"),
        required=("value_template",),
    ),
    Classic(
        CONDITION,
        "time",
        "Time",
        "Whether it is after or before a time of day, or on a weekday.",
        (
            "weekday",
            "weekend",
            "between",
            "tijd",
            "weekdag",
            "tussen",
            "zeit",
            "wochentag",
            "zwischen",
        ),
        optional=("after", "before", "weekday"),
    ),
    Classic(
        CONDITION,
        "trigger",
        "Triggered by",
        "Whether the automation was started by the trigger with this ID.",
        ("trigger id", "triggered", "getriggerd", "ausgelöst"),
        required=("id",),
    ),
    Classic(
        CONDITION,
        "and",
        "And",
        "Whether all of its conditions pass.",
        ("all", "en", "und", "alle"),
        required=("conditions",),
    ),
    Classic(
        CONDITION,
        "or",
        "Or",
        "Whether any of its conditions passes.",
        ("any", "either", "of", "oder"),
        required=("conditions",),
    ),
    Classic(
        CONDITION,
        "not",
        "Not",
        "Whether none of its conditions pass.",
        ("none", "niet", "nicht", "geen", "kein"),
        required=("conditions",),
    ),
    Classic(
        CONDITION,
        "sun",
        "Sun",
        "Whether it is after or before sunrise or sunset: day or night.",
        (
            "day",
            "daytime",
            "night",
            "dark",
            "zon",
            "dag",
            "overdag",
            "nacht",
            "donker",
            "sonne",
            "tag",
            "tagsüber",
            "dunkel",
        ),
        needs="sun",
        optional=("after", "before", "after_offset", "before_offset"),
    ),
    Classic(
        CONDITION,
        "zone",
        "Zone",
        "Whether a person or a device tracker is in a zone.",
        ("zone",),
        needs="zone",
        required=("entity_id", "zone"),
    ),
    Classic(
        CONDITION,
        "device",
        "Device",
        "What a device offers to test, like whether it is on.",
        ("apparaat", "gerät"),
        needs="device_automation",
        required=("device_id", "domain", "type"),
    ),
    # The building blocks of a script or an automation's actions.
    Classic(
        ACTION,
        "delay",
        "Wait for time to pass (delay)",
        "Pauses for a while: hours, minutes, seconds.",
        (
            "pause",
            "sleep",
            "wait",
            "vertraging",
            "pauze",
            "wachten",
            "verzögerung",
            "warten",
        ),
        required=("delay",),
    ),
    Classic(
        ACTION,
        "wait_template",
        "Wait for a template",
        "Waits until a template is true, optionally no longer than a timeout.",
        ("wait until", "wachten tot", "warten bis"),
        required=("wait_template",),
        optional=("timeout", "continue_on_timeout"),
    ),
    Classic(
        ACTION,
        "wait_for_trigger",
        "Wait for a trigger",
        "Waits until a trigger fires, optionally no longer than a timeout.",
        ("wait until", "wachten tot", "warten bis"),
        required=("wait_for_trigger",),
        optional=("timeout", "continue_on_timeout"),
    ),
    Classic(
        ACTION,
        "choose",
        "Choose",
        "Runs the actions of the first option whose conditions pass, or a default.",
        ("options", "switch case", "kiezen", "keuze", "auswählen", "auswahl"),
        required=("choose",),
        optional=("default",),
    ),
    Classic(
        ACTION,
        "if",
        "If then else",
        "Runs some actions if conditions pass, and others if they do not.",
        ("else", "otherwise", "anders", "sonst", "dann"),
        required=("if", "then"),
        optional=("else",),
    ),
    Classic(
        ACTION,
        "repeat",
        "Repeat",
        "Runs actions a number of times, for each item, while or until a "
        "condition passes.",
        ("loop", "herhalen", "lus", "wiederholen", "schleife"),
        required=("repeat",),
    ),
    Classic(
        ACTION,
        "parallel",
        "Run in parallel",
        "Runs actions at the same time.",
        ("simultaneously", "tegelijk", "gleichzeitig"),
        required=("parallel",),
    ),
    Classic(
        ACTION,
        "sequence",
        "Run in sequence",
        "Runs actions one after the other, as a group.",
        ("group", "reeks", "volgorde", "reihenfolge", "abfolge"),
        required=("sequence",),
    ),
    Classic(
        ACTION,
        "stop",
        "Stop",
        "Stops running the rest of the actions, optionally as an error or "
        "with a response.",
        ("abort", "end", "stoppen", "afbreken", "abbrechen", "beenden"),
        required=("stop",),
        optional=("error", "response_variable"),
    ),
    Classic(
        ACTION,
        "variables",
        "Define variables",
        "Sets variables for the actions after it.",
        ("variable", "variabelen", "variablen"),
        required=("variables",),
    ),
    Classic(
        ACTION,
        "event",
        "Fire an event",
        "Fires an event of a type, optionally with some event data.",
        ("gebeurtenis", "ereignis", "auslösen"),
        required=("event",),
        optional=("event_data",),
    ),
)
