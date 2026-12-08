"""Tests for how Spook ranks a search of the Marketplace's catalog."""

from __future__ import annotations

import pytest

from custom_components.spook.search.marketplace_search import (
    DESCRIPTION_LIMIT,
    Candidate,
    search,
    short_description,
)
from custom_components.spook.search.word_matching import has_words, words


# pylint: disable-next=too-many-arguments
def _repository(  # noqa: PLR0913
    full_name: str,
    name: str,
    category: str = "integration",
    *,
    description: str = "",
    topics: tuple[str, ...] = (),
    authors: tuple[str, ...] = (),
    domain: str | None = None,
    installed: bool = False,
    hidden: bool = False,
    stars: int = 0,
    downloads: int = 0,
) -> Candidate:
    """Return a made-up repository of the catalog."""
    return Candidate(
        key=full_name,
        full_name=full_name,
        name=name,
        category=category,
        description=description,
        topics=topics,
        authors=authors,
        domain=domain,
        installed=installed,
        hidden=hidden,
        stars=stars,
        downloads=downloads,
    )


# A few dozen repositories, shaped like the ones in the real catalog: some
# close to each other on purpose, to see which one comes first.
CATALOG = (
    _repository(
        "frenck/spook",
        "Spook 👻 Your homie",
        description="Spook: Not your homie. A toolbox for Home Assistant.",
        topics=("home-assistant", "toolbox", "repairs"),
        authors=("@frenck",),
        domain="spook",
        installed=True,
        stars=900,
    ),
    _repository(
        "zigbee2mqtt/hassio-zigbee2mqtt",
        "Zigbee2MQTT",
        description="Zigbee devices without a vendor bridge, over MQTT.",
        topics=("zigbee", "mqtt"),
        domain="zigbee2mqtt",
        stars=3000,
    ),
    _repository(
        "someone/zigbee-map-card",
        "Zigbee Map Card",
        "plugin",
        description="Draws your Zigbee network on a dashboard.",
        topics=("zigbee", "lovelace"),
        stars=150,
    ),
    _repository(
        "dummylabs/thewatchman",
        "Watchman",
        description="Keeps track of missing entities and actions.",
        topics=("home-assistant", "monitoring"),
        domain="watchman",
        stars=800,
    ),
    _repository(
        "custom-cards/button-card",
        "button-card",
        "plugin",
        description="Lovelace button-card for Home Assistant. Very configurable.",
        topics=("lovelace", "button"),
        stars=1900,
        downloads=50_000,
    ),
    _repository(
        "piitaya/lovelace-mushroom",
        "Mushroom",
        "plugin",
        description="Mushroom cards to build a beautiful dashboard easily.",
        topics=("lovelace", "cards", "dashboard"),
        stars=4000,
        downloads=90_000,
    ),
    _repository(
        "kalkih/mini-graph-card",
        "mini-graph-card",
        "plugin",
        description="Minimalistic graph card for Home Assistant Lovelace UI.",
        topics=("lovelace", "graph"),
        stars=3000,
    ),
    _repository(
        "nielsfaber/scheduler-card",
        "Scheduler Card",
        "plugin",
        description="Schedule your devices from a dashboard card.",
        topics=("scheduler", "lovelace"),
        stars=1000,
    ),
    _repository(
        "nielsfaber/scheduler-component",
        "Scheduler",
        description="Custom component for the scheduler card.",
        topics=("scheduler",),
        domain="scheduler",
        stars=900,
    ),
    _repository(
        "basnijholt/adaptive-lighting",
        "Adaptive Lighting",
        description="Adapts the color temperature and brightness of your lights.",
        topics=("lighting", "circadian"),
        domain="adaptive_lighting",
        stars=2000,
    ),
    _repository(
        "someone/light-switch-card",
        "Light Switch Card",
        "plugin",
        description="A big switch for a light.",
        topics=("light",),
        stars=10,
    ),
    _repository(
        "someone/lightning-detector",
        "Lightning Detector",
        description="Tells you when lightning strikes nearby.",
        topics=("weather",),
        domain="lightning_detector",
        stars=500,
    ),
    _repository(
        "bramkragten/weather-card",
        "Weather Card",
        "plugin",
        description="Animated weather card for the dashboard.",
        topics=("weather", "lovelace"),
        stars=1100,
    ),
    _repository(
        "someone/forecast-solar-extra",
        "Forecast Extra",
        description="Solar forecast, the weather for your panels.",
        topics=("solar", "forecast"),
        domain="forecast_extra",
        stars=40,
    ),
    _repository(
        "alarmo/alarmo",
        "Alarmo",
        description="Easy to use alarm system integration for Home Assistant.",
        topics=("alarm", "security"),
        domain="alarmo",
        stars=1500,
    ),
    _repository(
        "someone/alarm-clock",
        "Alarm Clock",
        description="Wake up to your lights. Not a security system.",
        topics=("alarm", "wake-up"),
        domain="alarm_clock",
        stars=30,
    ),
    _repository(
        "home-assistant-themes/nord",
        "Nord Theme",
        "theme",
        description="An arctic, north-bluish theme.",
        topics=("theme", "dark"),
        stars=200,
    ),
    _repository(
        "someone/dark-theme",
        "Dark Theme",
        "theme",
        description="Simply dark.",
        topics=("theme", "dark"),
        stars=200,
        downloads=100,
    ),
    _repository(
        "someone/darker-theme",
        "Darker Theme",
        "theme",
        description="Simply dark.",
        topics=("theme", "dark"),
        stars=200,
        downloads=500,
    ),
    _repository(
        "someone/clock-beta",
        "Clock Beta",
        "plugin",
        description="Shows the time.",
        stars=5,
    ),
    _repository(
        "someone/clock-alpha",
        "Clock Alpha",
        "plugin",
        description="Shows the time.",
        stars=5,
    ),
    _repository(
        "someone/energy-templates",
        "Energy Templates",
        "template",
        description="Jinja macros for energy prices.",
        topics=("jinja", "energy"),
        stars=60,
    ),
    _repository(
        "someone/easy_time_jinja",
        "Easy Time",
        "template",
        description="Macros to work with time in templates.",
        topics=("jinja", "time"),
        authors=("@timekeeper",),
        stars=300,
    ),
    _repository(
        "home-assistant-node-red/node-red-companion",
        "Node-RED Companion",
        description="Companion for Node-RED.",
        topics=("node-red",),
        domain="nodered",
        stars=700,
    ),
    _repository(
        "someone/ha-hidden-thing",
        "Hidden Thing",
        description="Hidden in the catalog, still installed here.",
        topics=("secret",),
        domain="hidden_thing",
        hidden=True,
        installed=True,
    ),
    _repository(
        "someone/ha-hidden-other",
        "Hidden Other",
        description="Hidden in the catalog, and not installed.",
        topics=("secret",),
        domain="hidden_other",
        hidden=True,
    ),
    _repository(
        "someone/homeassistant-tools",
        "Home Assistant Tools",
        description="Tools.",
        topics=("tools",),
        domain="ha_tools",
        stars=5,
    ),
    _repository(
        "someone/gridwatch",
        "GridWatch Tools",
        description="Helpers for your meters.",
        topics=("energy",),
        domain="gridwatch",
        stars=3,
    ),
    _repository(
        "someone/power-flow-card-plus",
        "Power Flow Card Plus",
        "plugin",
        description="A card that shows where the power goes.",
        stars=2,
    ),
    _repository(
        "someone/vacuum-card",
        "Vacuum Card",
        "plugin",
        description="A card for your robot vacuum.",
        topics=("vacuum", "robot"),
        stars=900,
    ),
    _repository(
        "someone/xiaomi-vacuum-map",
        "Xiaomi Vacuum Map Card",
        "plugin",
        description="Interactive map of your vacuum.",
        topics=("vacuum", "xiaomi", "map"),
        stars=1500,
    ),
    _repository(
        "someone/ble-monitor",
        "Passive BLE monitor",
        description="Bluetooth sensors, read passively.",
        topics=("bluetooth", "ble"),
        domain="ble_monitor",
        stars=1900,
    ),
)


def _first(*queries: str, **filters: object) -> str | None:
    """Return the repository a search finds first."""
    found = search(CATALOG, queries, **filters)  # type: ignore[arg-type]
    return found[0].full_name if found else None


@pytest.mark.parametrize(
    ("queries", "filters", "expected"),
    [
        # An exact name beats a much more popular repository that mentions it.
        (("spook",), {}, "frenck/spook"),
        # So does an exact owner/name, in any case.
        (("Frenck/Spook",), {}, "frenck/spook"),
        # An exact domain.
        (("adaptive_lighting",), {}, "basnijholt/adaptive-lighting"),
        # A word matches the start of a longer one.
        (("zigb",), {}, "zigbee2mqtt/hassio-zigbee2mqtt"),
        (("mush",), {}, "piitaya/lovelace-mushroom"),
        # Separators are no difference: a dash, an underscore, a space.
        (("mini graph card",), {}, "kalkih/mini-graph-card"),
        (("mini_graph_card",), {}, "kalkih/mini-graph-card"),
        (("adaptive lighting",), {}, "basnijholt/adaptive-lighting"),
        # Written as one word, it finds what is written as two.
        (("nodered",), {}, "home-assistant-node-red/node-red-companion"),
        (("buttoncard",), {}, "custom-cards/button-card"),
        # And written as two, what is written as one.
        (("home assistant tools",), {}, "someone/homeassistant-tools"),
        # Words run together match a name written as one word, while the
        # other words match elsewhere: here a topic.
        (("grid watch energy",), {}, "someone/gridwatch"),
        # A name of four words, typed without its separators, is that name.
        (("powerflowcardplus",), {}, "someone/power-flow-card-plus"),
        (("power-flow-card-plus",), {}, "someone/power-flow-card-plus"),
        # Every word has to match: `scheduler card` is the card, not the
        # component, though both are schedulers.
        (("scheduler card",), {}, "nielsfaber/scheduler-card"),
        # A name beats a topic, a topic beats a description.
        (("weather",), {}, "bramkragten/weather-card"),
        (("circadian",), {}, "basnijholt/adaptive-lighting"),
        (("brightness",), {}, "basnijholt/adaptive-lighting"),
        # The one people use beats a small one with the word in its name:
        # 2,000 stars and lights in its description, against 10 stars.
        (("light",), {}, "basnijholt/adaptive-lighting"),
        # Several phrasings: the best of them counts.
        (("burglar", "alarm system"), {}, "alarmo/alarmo"),
        (("robot hoover", "vacuum map"), {}, "someone/xiaomi-vacuum-map"),
        # Filters.
        (("zigbee",), {"category": "plugin"}, "someone/zigbee-map-card"),
        (("lovelace",), {"installed": True}, None),
        (("home assistant",), {"installed": True}, "frenck/spook"),
        (("alarm",), {"installed": False}, "alarmo/alarmo"),
        # Authors are searched too.
        (("timekeeper",), {}, "someone/easy_time_jinja"),
        # Ties go to more stars, then more downloads, then the name.
        (("vacuum",), {}, "someone/xiaomi-vacuum-map"),
        # Matching as well, a whole word in the name beats a longer one.
        (("simply dark",), {}, "someone/dark-theme"),
        (("shows the time",), {}, "someone/clock-alpha"),
        # Hidden is left out, unless it is installed.
        (("hidden",), {}, "someone/ha-hidden-thing"),
        # Nothing at all.
        (("flux capacitor",), {}, None),
    ],
)
def test_ranking(
    queries: tuple[str, ...], filters: dict[str, object], expected: str | None
) -> None:
    """Test the repository that has to come first does."""
    assert _first(*queries, **filters) == expected


def test_a_whole_word_beats_the_start_of_a_longer_one() -> None:
    """Test `light` ranks a `light` above a `lightning`, the rest equal."""
    catalog = [
        _repository("someone/lightning-bar", "Lightning Bar", stars=100),
        _repository("someone/light-bar", "Light Bar", stars=100),
    ]

    assert [candidate.full_name for candidate in search(catalog, ["light"])] == [
        "someone/light-bar",
        "someone/lightning-bar",
    ]


def test_a_short_word_matches_whole_words_only() -> None:
    """Test a word of three letters is not the start of a longer one.

    The catalog holds a thousand cards and a handful of things for a car.
    Someone asking for `car` or `ai` is not after cards and air purifiers.
    """
    catalog = [
        _repository("someone/button-card", "Button Card", stars=5000),
        _repository("someone/air-purifier", "Air Purifier", stars=5000),
        _repository("someone/car-charger", "Car Charger", stars=3),
        _repository("someone/ai-helper", "AI Helper", stars=3),
    ]

    assert [candidate.full_name for candidate in search(catalog, ["car"])] == [
        "someone/car-charger"
    ]
    assert [candidate.full_name for candidate in search(catalog, ["ai"])] == [
        "someone/ai-helper"
    ]
    # Its plural is still the word.
    assert [candidate.full_name for candidate in search(catalog, ["cars"])] == [
        "someone/car-charger"
    ]


@pytest.mark.parametrize(
    ("query", "found"),
    [
        # A plural is its word, either way around.
        ("cards", True),
        ("switches", True),
        ("houses", True),
        ("buses", True),
        ("glasses", True),
        ("switch", True),
        # A plural on `ies` is a word on `y`, or one on `ie`.
        ("batteries", True),
        ("entities", True),
        ("movies", True),
        ("entity", True),
        # Taking `es` off any word makes another word of it.
        ("notes", False),
        ("modes", False),
        ("themes", False),
    ],
)
def test_a_plural_is_its_word_and_no_other(query: str, *, found: bool) -> None:
    """Test a plural finds its own word, and not what is left without `es`."""
    catalog = [
        _repository(
            "someone/thing",
            "Thing",
            description=(
                "A card, a switch, a house, a bus and a glass. Not for them, "
                "and a mod it is not. A battery and a movie."
            ),
        ),
        _repository("someone/switches", "Switches"),
        _repository("someone/entities", "Entities"),
    ]

    assert bool(search(catalog, [query])) is found


@pytest.mark.parametrize("query", ["battery", "batteries"])
def test_a_plural_on_ies_ranks_as_its_word(query: str) -> None:
    """Test a battery and batteries find the same, in the same order.

    One says it in its name as the word, one as the plural, and one only
    mentions the plural in its description.
    """
    catalog = [
        _repository(
            "someone/areas",
            "Areas",
            description="Batteries included.",
            stars=2000,
        ),
        _repository("someone/battery-notes", "Battery Notes", stars=1000),
        _repository("someone/low-batteries", "Low Batteries", stars=100),
    ]

    assert [candidate.full_name for candidate in search(catalog, [query])] == [
        "someone/battery-notes",
        "someone/low-batteries",
        "someone/areas",
    ]


@pytest.mark.parametrize("query", ["battery", "batteries"])
def test_a_name_that_is_a_plural_is_named_by_its_word(query: str) -> None:
    """Test a repository called by a plural is named exactly either way."""
    catalog = [
        _repository("someone/battery-monitor", "Battery Monitor", stars=300),
        _repository("someone/batteries", "Batteries", stars=100),
    ]

    assert [candidate.full_name for candidate in search(catalog, [query])] == [
        "someone/batteries",
        "someone/battery-monitor",
    ]


def test_a_plural_that_starts_a_longer_word_is_still_its_word() -> None:
    """Test `lights` is a whole `light` before it is the start of something.

    Both have a lightstrip in their name, one has a light too. Asked for
    lights, that one is the better match, as it is when asked for a light.
    """
    catalog = [
        _repository("someone/lightstrip", "Lightstrip", stars=100),
        _repository("someone/lightstrip-light", "Lightstrip Light", stars=100),
    ]

    for query in ("light", "lights"):
        assert [candidate.full_name for candidate in search(catalog, [query])] == [
            "someone/lightstrip-light",
            "someone/lightstrip",
        ]


def test_the_owner_is_not_the_name() -> None:
    """Test a word in the owner counts as who it is by, not what it is."""
    catalog = [
        _repository("backupfan/energy-prices", "Energy Prices", stars=500),
        _repository("someone/auto-backup", "Auto Backup", stars=50),
    ]

    assert [candidate.full_name for candidate in search(catalog, ["backup"])] == [
        "someone/auto-backup",
        "backupfan/energy-prices",
    ]


def test_much_used_does_not_beat_well_matched() -> None:
    """Test a name still wins from a mention in something far more used."""
    catalog = [
        _repository(
            "someone/lighting",
            "Lighting",
            description="Follows the sun.",
            topics=("zigbee",),
            stars=3600,
        ),
        _repository("someone/zigbee-toolkit", "Zigbee Toolkit", stars=300),
    ]

    assert [candidate.full_name for candidate in search(catalog, ["zigbee"])] == [
        "someone/zigbee-toolkit",
        "someone/lighting",
    ]


def test_an_exact_name_nobody_uses_is_not_first() -> None:
    """Test being called exactly what was asked is not enough on its own.

    Both have every word in their name. One is named exactly that and has no
    stars, the other is what people use.
    """
    catalog = [
        _repository("someone/solar-forecast", "Solar Forecast", stars=0),
        _repository("someone/meteo-solar-forecast", "Meteo Solar Forecast", stars=400),
    ]

    found = search(catalog, ["solar forecast"])

    assert [candidate.full_name for candidate in found] == [
        "someone/meteo-solar-forecast",
        "someone/solar-forecast",
    ]


def test_a_long_phrasing_is_not_a_better_one() -> None:
    """Test the best of several phrasings is the best match, not the longest.

    The short phrasing names the first exactly as well as the long one names
    the second, so the stars decide.
    """
    catalog = [
        _repository("someone/alarmo", "Alarmo", stars=2000),
        _repository("someone/home-alarm-panel", "Home Alarm Panel", stars=20),
    ]

    found = search(catalog, ["alarmo", "home alarm panel"])

    assert [candidate.full_name for candidate in found] == [
        "someone/alarmo",
        "someone/home-alarm-panel",
    ]


def test_hidden_and_not_installed_is_never_found() -> None:
    """Test a repository the catalog hides is only found when installed."""
    found = {candidate.full_name for candidate in search(CATALOG, ["hidden"])}

    assert found == {"someone/ha-hidden-thing"}


def test_every_word_of_a_phrasing_has_to_match() -> None:
    """Test one word that matches nothing leaves the repository out."""
    assert not search(CATALOG, ["mushroom flux"])
    assert _first("mushroom flux", "mushroom") == "piitaya/lovelace-mushroom"


def test_the_order_is_always_the_same() -> None:
    """Test the same search gives the same order, whatever order came in."""
    forwards = [candidate.full_name for candidate in search(CATALOG, ["theme"])]
    backwards = [candidate.full_name for candidate in search(CATALOG[::-1], ["theme"])]

    assert forwards == backwards
    # Nord says theme in its description too. The two dark ones tie on that
    # and on stars, so their downloads decide.
    assert forwards == [
        "home-assistant-themes/nord",
        "someone/darker-theme",
        "someone/dark-theme",
    ]


def test_more_matched_fields_rank_higher() -> None:
    """Test a match in the name and topics beats one in the name alone."""
    found = [candidate.full_name for candidate in search(CATALOG, ["zigbee"])]

    # Both have zigbee in their name and topics, the bridge has more stars.
    assert found[:2] == [
        "zigbee2mqtt/hassio-zigbee2mqtt",
        "someone/zigbee-map-card",
    ]


def test_words() -> None:
    """Test words are lower case, and separators are not part of them."""
    assert words("Zigbee2MQTT-card_v2.0/Extra") == [
        "zigbee2mqtt",
        "card",
        "v2",
        "0",
        "extra",
    ]
    assert words("Spook 👻 Your homie") == ["spook", "your", "homie"]


def test_has_words() -> None:
    """Test a query of only separators has nothing to search for."""
    assert has_words(["", "zigbee"])
    assert not has_words(["", " - / _ "])


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        ("", ""),
        ("One sentence.", "One sentence."),
        ("First sentence. Second sentence.", "First sentence."),
        ("Version 1.2 is out! Read on.", "Version 1.2 is out!"),
        ("Spread over\ntwo lines. And more.", "Spread over two lines."),
    ],
)
def test_short_description(description: str, expected: str) -> None:
    """Test a description is cut to its first sentence."""
    assert short_description(description) == expected


def test_short_description_cuts_between_words() -> None:
    """Test one long sentence is cut at a word, and says so."""
    sentence = " ".join(["word"] * 100)
    short = short_description(sentence)

    assert len(short) <= DESCRIPTION_LIMIT
    assert short.endswith("word…")


def test_short_description_cuts_one_long_word() -> None:
    """Test a description without spaces is cut all the same."""
    short = short_description("x" * 500)

    assert len(short) == DESCRIPTION_LIMIT
    assert short.endswith("…")
