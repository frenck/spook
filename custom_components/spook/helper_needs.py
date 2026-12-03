"""Spook - Your homie. The helpers there are, and the needs each one answers.

A person says what they need: "a sensor that reads two degrees too high",
"how long has the door been open", "turn the switch into a light". A model
has to land on the helper that does that. Not by guessing: this is the list,
kept by hand, of every helper Home Assistant and Spook have, each with the
needs it answers in plain words and the words people use for it.

Only helpers that can be made from the UI: those that keep their helpers in
a collection of their own (the helper dialog) and those with a config flow.
Home Assistant's are the integrations its manifests call a `helper`.

Plain data, so the searches can read it off the event loop.
"""

from __future__ import annotations

from dataclasses import dataclass

HOME_ASSISTANT = "Home Assistant"
SPOOK = "Spook"

# How a helper is made. A UI helper lives in a collection of its own, made
# in the helper dialog, or with Spook's `<domain>.create` action. One with a
# config flow is a config entry, made by stepping through that flow.
UI_HELPER = "ui"
CONFIG_FLOW = "config_flow"


@dataclass(frozen=True, slots=True, kw_only=True)
# All the list knows of a helper, in one place.
# pylint: disable-next=too-many-instance-attributes
class Helper:
    """A helper, who makes it, and the needs it answers."""

    #: The integration that makes it, like `min_max` or `spook_calibration`.
    domain: str
    name: str
    made_by: str
    setup: str
    #: The kinds of entity it makes.
    makes: tuple[str, ...]
    #: What people need it for, in their words. The first says it best.
    needs: tuple[str, ...]
    #: Other words people use for it, in English, Dutch and German.
    words: tuple[str, ...] = ()
    #: Why this one, in one line.
    why: str


HELPERS: tuple[Helper, ...] = (
    # Spook's own.
    Helper(
        domain="spook_calibration",
        name="Calibration",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "a sensor that reads too high or too low",
            "correct a sensor that reads off",
            "add an offset to a sensor",
            "multiply a sensor by a factor",
            "temperature reads a few degrees off",
            "humidity reads a few percent off",
            "a plug or meter that measures too much or too little power",
            "shows a few degrees or percent too high",
        ),
        words=("calibrate", "calibration", "offset", "kalibratie", "kalibrieren"),
        why=(
            "A copy of one sensor, times a factor plus an offset, for a sensor "
            "that reads off by a fixed amount."
        ),
    ),
    Helper(
        domain="spook_inverse",
        name="Inverse",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("binary_sensor", "switch", "cover", "valve"),
        needs=(
            "invert a binary sensor",
            "reverse on and off of a switch",
            "a cover that opens when told to close",
            "a valve wired the wrong way round",
            "a sensor that says open when it is closed",
        ),
        words=("inverse", "invert", "reverse", "opposite", "omkeren", "umkehren"),
        why=(
            "The opposite of a binary sensor, switch, cover or valve, for "
            "something wired or reported the wrong way round."
        ),
    ),
    Helper(
        domain="spook_time_in_state",
        name="Time in state",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "since when has an entity been in its state",
            "how long has the door been open",
            "when did it last turn on",
            "time since last change that survives a restart",
        ),
        words=("last changed", "since", "duration", "time in state"),
        why=(
            "Since when an entity has been in its state, or last became one, "
            "kept across restarts, unlike last_changed, which every restart "
            "resets."
        ),
    ),
    Helper(
        domain="spook_attribute_as_sensor",
        name="Attribute as sensor",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "turn an attribute into a sensor",
            "graph an attribute",
            "keep statistics of an attribute",
            "the temperature a thermostat is set to as a sensor",
        ),
        words=("attribute", "attribuut"),
        why=(
            "One attribute of an entity as a sensor of its own, with a unit "
            "and long-term statistics if wanted."
        ),
    ),
    Helper(
        domain="spook_read_only",
        name="Read-only copy",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("binary_sensor",),
        needs=(
            "show a lock without being able to unlock it",
            "a garage door on a dashboard that cannot be opened",
            "expose a lock to a voice assistant without control",
            "a read-only copy of a switch",
        ),
        words=("read only", "readonly", "copy", "view only"),
        why=(
            "The state of a lock, cover, valve or switch, without the power to "
            "change it, for a dashboard or a voice assistant."
        ),
    ),
    Helper(
        domain="spook_recurring_task",
        name="Recurring task",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("binary_sensor", "sensor", "button"),
        needs=(
            "remind me of a chore that comes back",
            "change the air filter every 90 days",
            "descale the coffee machine every month",
            "service the heat pump every 2000 hours it ran",
            "when is a task due next",
            "a button to mark a task done",
        ),
        words=(
            "recurring",
            "chore",
            "maintenance",
            "reminder",
            "onderhoud",
            "Wartung",
        ),
        why=(
            "One task that comes back, every so many days or every so much a "
            "sensor counted, with a due sensor and a done button. Counting "
            "days, it says when it is due next; counting a sensor, how much "
            "is left."
        ),
    ),
    Helper(
        domain="spook_count",
        name="Count",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("sensor", "binary_sensor"),
        needs=(
            "how many lights are on right now",
            "how many windows or doors are open",
            "how many devices are unavailable",
            "how many batteries are below 20 percent",
            "count the lights that are on in an area, on a floor or with a label",
            "is any window open",
        ),
        words=(
            "how many",
            "number of",
            "unavailable",
            "aantal",
            "Anzahl",
        ),
        why=(
            "One number for how many entities in a selection match a rule, "
            "picked like an action's target or by domain, with a binary sensor "
            "that is on when any of them does."
        ),
    ),
    Helper(
        domain="spook_device_note",
        name="Device note",
        made_by=SPOOK,
        setup=CONFIG_FLOW,
        makes=("text",),
        needs=(
            "write a note on a device",
            "remember which battery a device takes",
            "where a device is, or when it was bought",
            "a note on the device page",
        ),
        words=("note", "notes", "notitie", "Notiz", "comment", "memo"),
        why=(
            "A free text note on a device, shown and edited on the device "
            "page: the battery it takes, where it hangs, when it was bought."
        ),
    ),
    # Home Assistant's, made in the helper dialog.
    Helper(
        domain="input_boolean",
        name="Toggle",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_boolean",),
        needs=(
            "remember whether something is on or off",
            "a switch for guest mode or vacation mode",
            "a flag an automation can check",
        ),
        words=("toggle", "boolean", "flag", "mode"),
        why="An on and off switch of its own, to remember a choice or a mode.",
    ),
    Helper(
        domain="input_button",
        name="Button",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_button",),
        needs=(
            "a button to press on a dashboard that starts an automation",
            "press a button to run something",
        ),
        words=("button", "knop", "taste"),
        why="A button to press, that automations can trigger on.",
    ),
    Helper(
        domain="input_datetime",
        name="Date and/or time",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_datetime",),
        needs=(
            "store a time to wake up",
            "an alarm time set from a dashboard",
            "remember a date",
        ),
        words=("date", "time", "datetime", "alarm time"),
        why="A date, a time, or both, to set by hand and use in automations.",
    ),
    Helper(
        domain="input_number",
        name="Number",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_number",),
        needs=(
            "a slider to set a number",
            "a setting an automation reads, like a target temperature",
            "store a number",
        ),
        words=("number", "slider", "value"),
        why="A number to set with a slider or a box, for automations to read.",
    ),
    Helper(
        domain="input_select",
        name="Dropdown",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_select",),
        needs=(
            "pick one of a few options",
            "a house mode like home, away or night",
            "a list of choices",
        ),
        words=("dropdown", "select", "options", "choice"),
        why="One choice out of a list of options, like the mode of the house.",
    ),
    Helper(
        domain="input_text",
        name="Text",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("input_text",),
        needs=("store a piece of text", "a message to set from a dashboard"),
        words=("text", "string"),
        why="A piece of text to set by hand and use in automations.",
    ),
    Helper(
        domain="counter",
        name="Counter",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("counter",),
        needs=(
            "count how many times something happened",
            "how often something happens",
            "how many times a door opened or a button was pressed",
            "count up and down",
            "keep a tally",
        ),
        words=("counter", "count", "tally", "teller", "zahler"),
        why="A number that goes up and down by a step, to count things.",
    ),
    Helper(
        domain="timer",
        name="Timer",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("timer",),
        needs=(
            "a countdown that survives a restart",
            "count down and do something when it runs out",
            "a kitchen timer",
        ),
        words=("timer", "countdown", "kookwekker"),
        why="A countdown to start, pause and cancel, that says when it finished.",
    ),
    Helper(
        domain="schedule",
        name="Schedule",
        made_by=HOME_ASSISTANT,
        setup=UI_HELPER,
        makes=("schedule",),
        needs=(
            "on during set hours of the week",
            "a weekly schedule",
            "heating times per day of the week",
        ),
        words=("schedule", "week", "weekly", "rooster", "zeitplan"),
        why="On during the blocks of time set for each day of the week.",
    ),
    # Home Assistant's, made with a config flow.
    Helper(
        domain="template",
        name="Template",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor", "binary_sensor", "switch", "button", "select", "image"),
        needs=(
            "calculate a value from other entities",
            "a sensor made with a template",
            "a binary sensor from a condition",
        ),
        words=("template", "calculate", "formula", "jinja"),
        why=(
            "Any value worked out with a template, when no helper made for "
            "the job fits."
        ),
    ),
    Helper(
        domain="group",
        name="Group",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("light", "switch", "cover", "fan", "binary_sensor", "sensor"),
        needs=(
            "control several lights as one",
            "on when any door is open",
            "combine entities into one",
        ),
        words=("group", "groep", "gruppe", "all", "any"),
        why="Several entities of one kind as one, to control or watch together.",
    ),
    Helper(
        domain="min_max",
        name="Min/Max",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "the average of several sensors",
            "the highest or lowest of several sensors",
            "the sum of several sensors",
            "the median of several sensors",
        ),
        words=(
            "average",
            "mean",
            "sum",
            "total",
            "minimum",
            "maximum",
            "median",
            "gemiddelde",
            "durchschnitt",
        ),
        why=(
            "The minimum, maximum, mean, median, sum or range of several "
            "sensors. All but the sum skip the ones that are unavailable. A "
            "sum is unknown while any of them is."
        ),
    ),
    Helper(
        domain="derivative",
        name="Derivative",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "how fast a sensor changes",
            "the rate of change of a sensor",
            "how fast the temperature rises",
        ),
        words=("derivative", "rate", "speed of change"),
        why="How fast a sensor changes, per second, minute or hour.",
    ),
    Helper(
        domain="integration",
        name="Integral",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "energy from power",
            "kWh from watts",
            "add up a rate over time",
        ),
        words=("integral", "integration", "riemann", "energy", "kwh"),
        why="A rate added up over time, like the energy used from a power sensor.",
    ),
    Helper(
        domain="utility_meter",
        name="Utility Meter",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor", "select"),
        needs=(
            "energy used per day",
            "consumption per month",
            "peak and off-peak tariffs",
            "reset a meter every week",
        ),
        words=("utility meter", "consumption", "tariff", "daily", "monthly"),
        why="What a meter used per hour, day, week, month or year, by tariff.",
    ),
    Helper(
        domain="statistics",
        name="Statistics",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "the average of a sensor over the last hour",
            "the highest value of the last day",
            "a moving average",
        ),
        words=("statistics", "statistic", "moving average", "over time"),
        why="A statistic of one sensor over a window of time or samples.",
    ),
    Helper(
        domain="threshold",
        name="Threshold",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("binary_sensor",),
        needs=(
            "on when a sensor is above a value",
            "on when a sensor is below a value",
            "a limit with hysteresis",
        ),
        words=("threshold", "above", "below", "limit", "drempel", "schwelle"),
        why="On when a sensor is above or below a value, or between two.",
    ),
    Helper(
        domain="trend",
        name="Trend",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("binary_sensor",),
        needs=(
            "whether a sensor is rising or falling",
            "the humidity goes up fast, like a shower",
        ),
        words=("trend", "rising", "falling", "increasing", "decreasing"),
        why="On while a sensor is rising, or falling, faster than a rate.",
    ),
    Helper(
        domain="history_stats",
        name="History stats",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "how long was it on today",
            "how many times was it on this week",
            "count how often something happened today",
            "how many times did a machine run or a door open",
            "hours a heater ran today",
        ),
        words=("history", "how long", "runtime"),
        why="How long, or how often, an entity was in a state in a period.",
    ),
    Helper(
        domain="tod",
        name="Times of the Day",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("binary_sensor",),
        needs=(
            "on between two times of the day",
            "on between sunset and sunrise",
            "night time as a sensor",
        ),
        words=("time of day", "between times", "night", "daytime"),
        why="On between two times of the day, sunrise and sunset included.",
    ),
    Helper(
        domain="switch_as_x",
        name="Change device type of a switch",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("light", "fan", "cover", "lock", "siren", "valve"),
        needs=(
            "a switch that is really a light",
            "show a smart plug as a fan",
            "change the type of a switch",
        ),
        words=("switch as", "device type", "plug", "stekker"),
        why=(
            "A switch shown as the light, fan, lock, cover, siren or valve it "
            "really powers."
        ),
    ),
    Helper(
        domain="filter",
        name="Filter",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "smooth a noisy sensor",
            "leave out spikes and outliers",
            "update a sensor less often",
        ),
        words=("filter", "smooth", "noise", "outlier", "low pass", "throttle"),
        why="A sensor with its noise, spikes or updates filtered out.",
    ),
    Helper(
        domain="compensation",
        name="Compensation",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "correct a sensor along a curve",
            "map measured values to real values",
        ),
        words=("compensation", "data points", "polynomial", "curve"),
        why=(
            "A sensor corrected along a curve fitted through pairs of measured "
            "and real values, for errors that are not a fixed offset."
        ),
    ),
    Helper(
        domain="mold_indicator",
        name="Mold Indicator",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=(
            "risk of mold in a room",
            "humidity at the coldest spot of a wall",
        ),
        words=("mold", "mould", "schimmel", "condensation"),
        why=(
            "The humidity at the coldest spot of a room, from the indoor and "
            "outdoor temperature and the indoor humidity."
        ),
    ),
    Helper(
        domain="generic_thermostat",
        name="Generic Thermostat",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("climate",),
        needs=(
            "a thermostat from a heater switch and a temperature sensor",
            "control a heater by temperature",
        ),
        words=("thermostat", "heater", "heating", "cooler"),
        why="A thermostat made of a switch and a temperature sensor.",
    ),
    Helper(
        domain="generic_hygrostat",
        name="Generic hygrostat",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("humidifier",),
        needs=(
            "a humidifier from a switch and a humidity sensor",
            "control a dehumidifier by humidity",
        ),
        words=("hygrostat", "humidifier", "dehumidifier"),
        why="A humidifier or dehumidifier made of a switch and a humidity sensor.",
    ),
    Helper(
        domain="random",
        name="Random",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor", "binary_sensor"),
        needs=("a random number", "randomly on or off"),
        words=("random", "willekeurig", "zufall"),
        why="A random number, or a random on and off.",
    ),
    Helper(
        domain="otp",
        name="One-Time Password (OTP)",
        made_by=HOME_ASSISTANT,
        setup=CONFIG_FLOW,
        makes=("sensor",),
        needs=("a one-time password", "a two-factor code"),
        words=("otp", "totp", "password", "code"),
        why="The current code of a time-based one-time password.",
    ),
)

HELPERS_BY_DOMAIN: dict[str, Helper] = {helper.domain: helper for helper in HELPERS}

# Words that mean the very same when asking about helpers. People name the
# device where a helper names what it measures: a thermometer is a
# temperature sensor. And a count has more ways to be asked for than to be
# written down.
HELPER_EQUIVALENTS: tuple[tuple[str, ...], ...] = (
    ("thermometer", "temperature"),
    ("hygrometer", "humidity"),
    ("power meter", "energy meter", "wattmeter", "power"),
    (
        "how often",
        "how many times",
        "number of times",
        "hoe vaak",
        "hoeveel keer",
        "wie oft",
    ),
)
