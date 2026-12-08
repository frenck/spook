"""Spook - Your homie. Ideas for a home, found by the words people use.

Over a thousand ideas were seen in the Home Assistant community: in blog
posts, forum topics and the configurations people share. They are in
`ideas/catalogue/`, built by `script/build_ideas.py` from the research
behind them: a folder per kind of thing to make, like `automations/` and
`dashboards/`, and in it a file per category. They are inspiration, not
drafts: each says what it does, why, what it needs, which building blocks
of Home Assistant and Spook it uses, and where it was seen. Each also says
how to build it today, and a dashboard which cards it uses and what of them
comes from HACS. An AI agent writes the automation itself, better than a
template filled in would.

They are searched with the engine of Spook's other searches, `word_search`,
with words of its own for what people ask about their homes, and the other
words people use for each idea. Nothing is kept on disk for it: the ideas
are read once, and looked through in memory on every search. What a house
has decides how well an idea fits: everything it needs, some of it, or none.
An idea that needs nothing in particular fits any house.

Home Assistant knows what an entity is by its domain and device class, and
for most needs that is enough. Not for all: a sensor of a glucose monitor is
a sensor like any other. Such a need is unverified: the house may have one,
but only the person can tell. An idea that leans on one never fits in full,
it is one to check with the person. Unless the entity's name says it, in
the words the idea lists: a power plug called washing machine is one.

Read once, off the event loop, the first time an assistant asks.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final, Literal

import probatio

from homeassistant.const import EntityCategory
from homeassistant.helpers import entity_registry as er
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import load_yaml_dict

from ..const import SPOOK_ROOT
from ..house.matching import Wanted, area_id_of, wanted_states
from ..search.catalog_search_words import CATALOG_FILLER
from ..search.word_matching import words
from ..search.word_search import (
    DETAILS,
    NAMED,
    NEAR,
    Entry,
    Place,
    Vocabulary,
    WordIndex,
)
from .device_kinds import is_not_of_the_building
from .naming import named_as, named_as_not

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping, Sequence
    from pathlib import Path

    from homeassistant.core import HomeAssistant, State

CATALOGUE_PATH: Final = SPOOK_ROOT / "ideas" / "catalogue"

# The file that says where the ID of an idea that is no more went: the
# idea it is part of now. Every other file is a category of a kind.
MOVED_FILE: Final = "moved.yaml"

CATEGORIES: Final = (
    "lighting",
    "presence",
    "security",
    "climate",
    "energy",
    "appliances",
    "water",
    "notifications",
    "media",
    "health",
    "maintenance",
    "kids_pets",
    "garden",
    "vehicles",
    "voice",
    "routines",
    "other",
)

# What an idea makes. The catalogue has a folder for each, by its plural:
# `automations/`, `dashboards/`.
KINDS: Final = ("automation", "dashboard", "script", "helper")
KIND_FOLDERS: Final = {f"{kind}s": kind for kind in KINDS}

# The rooms an idea can be about. A tag of the research, not an area of the
# house: areas are named by the person, these are the same in every home.
ROOMS: Final = (
    "kitchen",
    "dining_room",
    "living_room",
    "bedroom",
    "nursery",
    "bathroom",
    "office",
    "hallway",
    "laundry",
    "utility",
    "basement",
    "attic",
    "garage",
    "driveway",
    "garden",
    "shed",
    "pool",
    "whole_house",
)

type Fit = Literal["full", "check", "partial", "nothing_needed", "none"]

# How well each fit ranks, the best first. `check` has something for every
# need, but for some of them only the person can tell if it is the right one.
FITS: Final[tuple[Fit, ...]] = ("full", "check", "partial", "nothing_needed", "none")

CREDIT: Final = (
    "Ideas brought up by Spook: from its idea catalogue, gathered from the "
    "Home Assistant community."
)

_DATA_CATALOGUE: HassKey[Catalogue] = HassKey("spook_idea_catalogue")

# Integrations an idea can need that make no entities of their own: one of
# these is there when it is set up.
SET_UP_ONLY: Final = frozenset(
    {
        "keyboard_remote",
        "matter",
        "mqtt",
        "proximity",
        "rest_command",
        "shell_command",
        "telegram_bot",
    }
)

# What belongs to the house, not to a room: a person, the weather, a
# calendar. Looking in one area, these count wherever they are.
HOUSE_WIDE: Final = SET_UP_ONLY | {
    "ai_task",
    "calendar",
    "device_tracker",
    "person",
    "tts",
    "update",
    "weather",
}

# How well a word matched, by where: the title, the other words people
# call it, the words people search an idea by, what it does and why, its
# category, kind and rooms, what it needs, and the building blocks and
# cards it is made of.
_TITLE: Final = 1.0
_ALIAS: Final = 0.95
_KEYWORD: Final = 0.9
_WHAT: Final = 0.6
_WHY: Final = 0.5
_CATEGORY: Final = 0.5
_NEED: Final = 0.4
_BLOCK: Final = 0.3

# How much more an idea matches for each other phrasing of the question
# that finds it too.
_AGREEING: Final = 0.1

# Words that mean the very same in a question about a home, in English,
# Dutch and German. A wish is said in many ways: the laundry is the washing
# machine, power is electricity.
IDEA_EQUIVALENTS: Final[tuple[tuple[str, ...], ...]] = (
    (
        "electricity",
        "power",
        "energy",
        "stroom",
        "elektriciteit",
        "energie",
        "strom",
    ),
    ("cheap", "cheapest", "goedkoop", "goedkoopste", "günstig", "billig"),
    ("money", "cost", "costs", "bill", "geld", "kosten", "rekening"),
    ("save", "saving", "besparen", "sparen"),
    (
        "laundry",
        "washing machine",
        "washer",
        "wasmachine",
        "was",
        "waschmaschine",
        "wäsche",
        "clothes",
        "kleren",
        "kleding",
    ),
    ("dryer", "droger", "trockner"),
    ("dishwasher", "vaatwasser", "spülmaschine", "geschirrspüler"),
    ("kids", "kid", "children", "child", "kinderen", "kind", "kinder"),
    ("dog", "hond", "hund"),
    ("cat", "kat", "katze"),
    ("pet", "pets", "huisdier", "huisdieren", "haustier", "haustiere"),
    ("garden", "tuin", "garten", "yard", "backyard", "lawn"),
    (
        "watering",
        "irrigation",
        "sprinkler",
        "sprinklers",
        "besproeien",
        "besproeiing",
        "bewässerung",
        "gießen",
    ),
    ("bedtime", "bedtijd", "slaaptijd", "schlafenszeit"),
    ("sleep", "slapen", "schlafen"),
    (
        "forgot",
        "forget",
        "forgotten",
        "forgets",
        "missed",
        "miss",
        "vergeten",
        "vergessen",
    ),
    ("done", "finished", "klaar", "fertig"),
    ("leak", "lek", "lekkage", "leck", "wasserschaden"),
    ("vacuum", "robot vacuum", "stofzuiger", "staubsauger", "saugroboter"),
    ("heating", "heat", "verwarming", "heizung"),
    ("light", "lights", "lamp", "lampen", "licht", "verlichting", "beleuchtung"),
    ("door", "deur", "tür"),
    (
        "doorbell",
        "at the door",
        "rings the bell",
        "deurbel",
        "aan de deur",
        "türklingel",
        "an der tür",
    ),
    ("window", "raam", "fenster"),
    (
        "notification",
        "notify",
        "alert",
        "melding",
        "waarschuwing",
        "benachrichtigung",
        "warnung",
    ),
    ("reminder", "remind", "herinnering", "erinnerung"),
    ("baby", "nursery"),
    (
        "plant",
        "plants",
        "houseplant",
        "houseplants",
        "planten",
        "kamerplanten",
        "pflanzen",
        "zimmerpflanzen",
    ),
    ("frost", "freeze", "freezes", "freezing", "vorst", "vriest", "friert"),
    ("car", "auto", "vehicle", "ev", "electric car", "elektrische auto"),
    ("full", "charged", "fully charged", "vol", "voll"),
    ("solar", "pv", "zonnepanelen", "photovoltaik"),
    ("humidity", "humid", "vochtig", "feuchtigkeit", "luftfeuchtigkeit"),
    ("mail", "post", "mailbox", "letterbox", "brievenbus", "briefkasten"),
    (
        "trash",
        "bin",
        "bins",
        "garbage",
        "garbage truck",
        "bin day",
        "afval",
        "kliko",
        "vuilniswagen",
        "müll",
        "müllabfuhr",
    ),
    (
        "package",
        "packages",
        "parcel",
        "parcels",
        "delivery",
        "courier",
        "pakket",
        "pakketje",
        "bezorger",
        "paket",
        "paketbote",
    ),
    ("fire", "smoke", "brand", "rook", "feuer", "rauch"),
    (
        "medication",
        "medicine",
        "pills",
        "pill",
        "medicijnen",
        "pillen",
        "medikamente",
        "tabletten",
    ),
    ("internet", "wifi", "wi-fi", "wlan"),
    (
        "down",
        "offline",
        "dead",
        "died",
        "stopped working",
        "not working",
        "werkt niet",
        "ausgefallen",
    ),
    ("low", "empty", "ran out", "running out", "flat", "leeg", "leer"),
    ("outdoor", "outside", "outdoors", "buiten", "draußen"),
    (
        "coming home",
        "come home",
        "get home",
        "arrive",
        "arrival",
        "arriving",
        "thuiskomen",
        "heimkommen",
    ),
    (
        "leave",
        "leaves",
        "leaving",
        "go out",
        "going out",
        "weggaan",
        "verlassen",
    ),
    ("arm", "arming", "set the alarm", "inschakelen", "scharf"),
    ("morning", "ochtend", "morgen"),
    ("evening", "avond", "abend"),
    ("away", "weg", "afwezig", "abwesend"),
    ("holiday", "vacation", "vakantie", "urlaub"),
    ("battery", "batteries", "batterij", "batterijen", "batterie"),
    ("cold", "koud", "kalt"),
    ("warm", "hot", "heet", "heiß"),
    ("safe", "safety", "veilig", "veiligheid", "sicher", "sicherheit"),
    ("open", "opened", "left open", "openstaan", "offen"),
    ("close", "closed", "dicht", "zu"),
    ("music", "muziek", "musik"),
    ("tv", "television", "televisie", "fernseher"),
    ("alarm", "burglar", "inbraak", "einbruch", "intruder"),
    (
        "blinds",
        "shutters",
        "covers",
        "rolluik",
        "rolluiken",
        "zonwering",
        "rollladen",
        "rolläden",
        "jalousie",
    ),
    ("sun", "sunny", "sunshine", "zon", "sonne"),
    (
        "dashboard",
        "dashboards",
        "view",
        "views",
        "lovelace",
        "tablet",
        "wall tablet",
        "wall panel",
        "kiosk",
    ),
    ("card", "cards", "kaart", "kaarten", "karte", "karten"),
)

# Words that say little in a question about ideas for a home, on top of
# those of the catalog search.
IDEA_FILLER: Final = CATALOG_FILLER | {
    "automate",
    "automatic",
    "automatically",
    "automation",
    "automations",
    "automatisch",
    "automatiseren",
    "help",
    "how",
    "idea",
    "ideas",
    "idee",
    "ideeen",
    "ideeën",
    "again",
    "always",
    "am",
    "because",
    "do",
    "does",
    "its",
    "keep",
    "keeps",
    "know",
    "let",
    "make",
    "never",
    "nobody",
    "our",
    "really",
    "should",
    "smart",
    "somebody",
    "someone",
    "still",
    "there",
    "use",
    "want",
    "weten",
    "whole",
    "wissen",
    "yet",
    "you",
    "your",
}

_VOCABULARY: Final = Vocabulary.from_tables(
    synonyms={},
    generic=(),
    equivalents=IDEA_EQUIVALENTS,
    filler=IDEA_FILLER,
)

_KIND: Final = {
    probatio.Required("domain"): str,
    probatio.Optional("device_class", default=[]): [str],
    probatio.Optional("unverified", default=False): bool,
}

# A need is one kind of entity, or any of a few: a garage door is a cover,
# or a door sensor on it.
# What a need can say about which entities of a house count for it, on top
# of their domain and device class: see CatalogueNeed.
_COUNTING: Final = {
    probatio.Optional("optional", default=False): bool,
    probatio.Optional("named", default=[]): [str],
    probatio.Optional("not_named", default=[]): [str],
    probatio.Optional("of_the_building", default=False): bool,
    probatio.Optional("diagnostic", default=False): bool,
}

_NEED_SCHEMA: Final = probatio.Any(
    probatio.Schema({probatio.Required("what"): str, **_KIND, **_COUNTING}),
    probatio.Schema(
        {
            probatio.Required("what"): str,
            probatio.Required("any_of"): probatio.All(
                [probatio.Schema(_KIND)], probatio.Length(min=2)
            ),
            **_COUNTING,
        }
    ),
)

_SOURCE_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("url"): probatio.All(str, probatio.Match(r"^https?://")),
        probatio.Required("kind"): probatio.In(
            ("blog", "blueprint", "docs", "forum", "github", "video")
        ),
    }
)

IDEA_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("title"): probatio.All(str, probatio.Length(min=1)),
        probatio.Required("what"): probatio.All(str, probatio.Length(min=1)),
        probatio.Required("why"): probatio.All(str, probatio.Length(min=1)),
        probatio.Optional("caution"): str,
        probatio.Required("needs"): [_NEED_SCHEMA],
        probatio.Required("building_blocks"): [str],
        probatio.Required("spook"): [str],
        probatio.Optional("why_spook"): probatio.All(str, probatio.Length(min=1)),
        probatio.Optional("covered_when_watching", default=[]): [str],
        probatio.Optional("aliases", default=[]): [str],
        probatio.Required("keywords"): [str],
        probatio.Required("sources"): probatio.All(
            [_SOURCE_SCHEMA], probatio.Length(min=1)
        ),
        # How it ranks among all ideas, by how often and how strongly it was
        # seen: 50 is one in the middle. To one decimal.
        probatio.Required("popularity"): probatio.All(
            probatio.Coerce(float), probatio.Range(min=0, max=100)
        ),
        probatio.Optional("rooms", default=[]): [probatio.In(ROOMS)],
        probatio.Required("how_to_build"): probatio.All(str, probatio.Length(min=1)),
        probatio.Optional("cards", default=[]): [str],
        # Repositories on HACS, like piitaya/lovelace-mushroom. Empty says
        # it works with Home Assistant alone; left out, nobody said.
        probatio.Optional("custom"): [
            probatio.All(str, probatio.Match(r"^[\w.-]+/[\w.-]+$"))
        ],
    }
)

MOVED_SCHEMA: Final = probatio.Schema({str: str})


class CatalogueFileError(Exception):
    """A file of the catalogue Spook cannot use."""


@dataclass(frozen=True, slots=True)
class Kind:
    """One kind of entity that serves a need."""

    wanted: Wanted
    #: Whether the domain and device class can say it is the right thing.
    #: A sensor of a glucose monitor is a sensor like any other.
    unverified: bool = False


@dataclass(frozen=True, slots=True)
# All a need says about which entities count, in one place.
# pylint: disable-next=too-many-instance-attributes
class CatalogueNeed:
    """One thing an idea of the catalogue needs the house to have."""

    what: str
    #: What serves the need: any one of these does.
    kinds: tuple[Kind, ...]
    optional: bool
    #: Whole words an entity's name, device, ID, icon or name on the energy
    #: dashboard shows it is the one by. One named so counts as found, also
    #: for an unverified kind, and comes first.
    named: tuple[str, ...] = ()
    #: Whole words in its name, device, ID, area or floor that say it is no
    #: such thing, like a moisture sensor in the garden: that one tells rain.
    not_named: tuple[str, ...] = ()
    #: Whether one on an appliance or a car does not count: the door of a
    #: dishwasher is no door of the house.
    of_the_building: bool = False
    #: Whether a diagnostic entity counts, like a battery level. Any other
    #: entity about the device itself never does.
    diagnostic: bool = False


@dataclass(frozen=True, slots=True)
class Source:
    """Where an idea was seen."""

    url: str
    kind: str


@dataclass(frozen=True, slots=True)
# All the catalogue says about an idea, in one place.
# pylint: disable-next=too-many-instance-attributes
class CatalogueIdea:
    """One idea of the catalogue."""

    id: str
    title: str
    category: str
    what: str
    why: str
    caution: str | None
    needs: tuple[CatalogueNeed, ...]
    building_blocks: tuple[str, ...]
    spook: tuple[str, ...]
    keywords: tuple[str, ...]
    sources: tuple[Source, ...]
    #: How it ranks among all ideas, from 0 to 100, to one decimal.
    popularity: float
    #: How to build it today, in a few sentences.
    how_to_build: str
    kind: str = "automation"
    rooms: tuple[str, ...] = ()
    #: The cards a dashboard idea is built with.
    cards: tuple[str, ...] = ()
    #: What it needs from HACS, by repository. None when nobody said.
    custom: tuple[str, ...] | None = None
    #: Why the names of Spook it uses make it better than Home Assistant's own.
    why_spook: str | None = None
    #: Other words people use for it.
    aliases: tuple[str, ...] = ()
    #: Whole words in what another automation triggers on that say it does
    #: this already, by another way: the operation state of a washing machine.
    covered_when_watching: tuple[str, ...] = ()


def _read_kind(kind: dict[str, Any]) -> Kind:
    """Return a kind of entity as the catalogue file says it."""
    return Kind(
        Wanted(kind["domain"], frozenset(kind["device_class"])), kind["unverified"]
    )


def _read_need(need: dict[str, Any]) -> CatalogueNeed:
    """Return a need as the catalogue file says it."""
    kinds = need.get("any_of", [need])
    return CatalogueNeed(
        what=need["what"],
        kinds=tuple(map(_read_kind, kinds)),
        optional=need["optional"],
        named=tuple(word.casefold() for word in need["named"]),
        not_named=tuple(word.casefold() for word in need["not_named"]),
        of_the_building=need["of_the_building"],
        diagnostic=need["diagnostic"],
    )


def _sources(sources: Iterable[dict[str, str]]) -> tuple[Source, ...]:
    """Return where an idea was seen."""
    return tuple(Source(source["url"], source["kind"]) for source in sources)


def read_category(path: Path, kind: str = "automation") -> list[CatalogueIdea]:
    """Return the ideas of one category file, or raise why it cannot be used."""
    category = path.stem
    if category not in CATEGORIES:
        message = f"{path.name}: {category} is no category"
        raise CatalogueFileError(message)

    ideas = []
    for idea_id, entry in (load_yaml_dict(path) or {}).items():
        try:
            config = IDEA_SCHEMA(entry)
        except probatio.Invalid as err:
            message = f"{path.name}: {idea_id}: {err}"
            raise CatalogueFileError(message) from err

        ideas.append(
            CatalogueIdea(
                id=str(idea_id),
                title=config["title"],
                category=category,
                what=config["what"],
                why=config["why"],
                caution=config.get("caution"),
                needs=tuple(map(_read_need, config["needs"])),
                building_blocks=tuple(config["building_blocks"]),
                spook=tuple(config["spook"]),
                keywords=tuple(config["keywords"]),
                sources=_sources(config["sources"]),
                popularity=config["popularity"],
                kind=kind,
                rooms=tuple(config["rooms"]),
                how_to_build=config["how_to_build"],
                cards=tuple(config["cards"]),
                custom=None
                if config.get("custom") is None
                else tuple(config["custom"]),
                why_spook=config.get("why_spook"),
                aliases=tuple(config["aliases"]),
                covered_when_watching=tuple(
                    word.casefold() for word in config["covered_when_watching"]
                ),
            )
        )
    return ideas


def read_moved(path: Path) -> dict[str, str]:
    """Return where each ID of an idea that is no more went."""
    try:
        return MOVED_SCHEMA(load_yaml_dict(path) or {})
    except (probatio.Invalid, ValueError) as err:
        message = f"{path.name}: {err}"
        raise CatalogueFileError(message) from err


def _entry(idea: CatalogueIdea) -> Entry[CatalogueIdea]:
    """Return an idea, ready for the places the search looks in."""
    places = [
        Place(_TITLE, [idea.title], "title", NAMED),
        *(
            Place(_ALIAS, [alias], f"also called '{alias}'", NAMED)
            for alias in idea.aliases
        ),
        *(
            Place(_KEYWORD, [keyword], f"keyword '{keyword}'", NAMED)
            for keyword in idea.keywords
        ),
        Place(_WHAT, [idea.what], "what it does", NEAR),
        Place(_WHY, [idea.why], "why", NEAR),
        Place(_CATEGORY, [idea.category.replace("_", " ")], "category", NEAR),
        Place(_CATEGORY, [idea.kind], "kind", NEAR),
    ]
    if idea.rooms:
        places.append(
            Place(
                _CATEGORY,
                [room.replace("_", " ") for room in idea.rooms],
                "room",
                NEAR,
            )
        )
    if idea.needs:
        places.append(
            Place(_NEED, [need.what for need in idea.needs], "what it needs", DETAILS)
        )
    if blocks := [*idea.building_blocks, *idea.spook, *idea.cards]:
        places.append(Place(_BLOCK, blocks, "building blocks", DETAILS))
    return Entry(
        idea, places, {}, exact=(idea.title, idea.id), exact_aliases=idea.aliases
    )


@dataclass(frozen=True, slots=True)
class Narrow:
    """Which ideas to look at: of one category, kind or room, or all."""

    category: str | None = None
    kind: str | None = None
    room: str | None = None

    def takes(self, idea: CatalogueIdea) -> bool:
        """Return whether an idea is one to look at."""
        return (
            (self.category is None or idea.category == self.category)
            and (self.kind is None or idea.kind == self.kind)
            and (self.room is None or self.room in idea.rooms)
        )


class Catalogue:
    """Every idea there is, ready to be searched.

    The words of every idea are split up once, in memory. A search looks
    through all of them every time: a thousand ideas take no index.
    """

    def __init__(
        self, ideas: Iterable[CatalogueIdea], moved: Mapping[str, str] | None = None
    ) -> None:
        """Get the ideas ready. Done once, off the event loop."""
        self.ideas = {idea.id: idea for idea in ideas}
        self.moved = dict(moved or {})
        self._index = WordIndex(map(_entry, self.ideas.values()), _VOCABULARY)

    def find(self, idea_id: str) -> CatalogueIdea | None:
        """Return an idea by its ID, or by an ID it had before it was merged."""
        idea_id = idea_id.strip().lower()
        # A merged idea can be merged again: follow it, but never in circles.
        for _ in range(len(self.moved) + 1):
            if (idea := self.ideas.get(idea_id)) is not None:
                return idea
            if (idea_id := self.moved.get(idea_id)) is None:
                return None
        return None

    def current_id(self, idea_id: str) -> str | None:
        """Return the ID an idea has now, or None when there is no such idea."""
        idea = self.find(idea_id)
        return idea.id if idea else None

    def search(
        self, queries: Sequence[str], narrow: Narrow | None = None
    ) -> list[tuple[CatalogueIdea, float]]:
        """Return the ideas any of the phrasings fits, with how well.

        Plain work over plain data, for the executor.
        """
        narrow = narrow or Narrow()
        entries = [entry for entry in self._index.entries if narrow.takes(entry.thing)]
        hits, _partly = self._index.query(_with_meaningful(queries)).hits(entries)
        if len(queries) < 2:  # noqa: PLR2004
            return [(hit.thing, hit.score) for hit in hits]

        # Every phrasing says the same wish: an idea more of them find is
        # more likely the one meant, over one a single phrasing names well.
        agreeing: Counter[str] = Counter()
        for query in queries:
            found, partly = self._index.query(_with_meaningful([query])).hits(entries)
            if not partly:
                agreeing.update(hit.thing.id for hit in found)
        return [
            (
                hit.thing,
                hit.score * (1 + _AGREEING * max(agreeing[hit.thing.id] - 1, 0)),
            )
            for hit in hits
        ]


def _with_meaningful(queries: Sequence[str]) -> list[str]:
    """Return the phrasings, and each again with only the words that say something.

    People ask whole sentences: "what should the house do when there is a
    fire". The words that say little still count a little where an idea
    happens to use them too, and over a long sentence that adds up to more
    than the one word that matters. Asked again without them, the best of
    the two counts. The sentence itself stays, for the words that only mean
    something together, like "at the door".
    """
    phrasings = list(queries)
    for query in queries:
        meaningful = " ".join(word for word in words(query) if word not in IDEA_FILLER)
        if meaningful and meaningful not in phrasings:
            phrasings.append(meaningful)
    return phrasings


def load_catalogue(path: Path = CATALOGUE_PATH) -> Catalogue:
    """Return the catalogue. Reads files, so not on the event loop."""
    moved: dict[str, str] = {}
    if (file := path / MOVED_FILE).is_file():
        moved = read_moved(file)

    ideas: list[CatalogueIdea] = []
    for folder in sorted(path.iterdir()):
        if not folder.is_dir():
            continue
        if (kind := KIND_FOLDERS.get(folder.name)) is None:
            message = f"{folder.name}: no kind of idea goes in a folder of that name"
            raise CatalogueFileError(message)
        for file in sorted(folder.glob("*.yaml")):
            ideas.extend(read_category(file, kind))

    if twice := sorted(
        idea_id
        for idea_id, count in Counter(idea.id for idea in ideas).items()
        if count > 1
    ):
        message = f"In the catalogue twice: {', '.join(twice)}"
        raise CatalogueFileError(message)

    return Catalogue(ideas, moved)


async def async_catalogue(hass: HomeAssistant) -> Catalogue:
    """Return the catalogue, read once."""
    if (catalogue := hass.data.get(_DATA_CATALOGUE)) is None:
        catalogue = await hass.async_add_executor_job(load_catalogue)
        hass.data[_DATA_CATALOGUE] = catalogue
    return catalogue


@dataclass(slots=True)
class CatalogueMatch:
    """What this house has of an idea of the catalogue, and what it lacks.

    Each need is in one place: found, set up, to check with the person, or
    missing.
    """

    idea: CatalogueIdea
    fit: Fit
    #: The entities that are what a need asks for.
    found: dict[str, list[State]]
    #: The integrations a need asks for that are set up; they have no
    #: entities to show.
    set_up: list[str]
    #: Entities of the right domain, but only the person can tell if one of
    #: them is the right thing.
    check: dict[str, list[State]]
    missing: list[str]
    #: The entities whose name says they are what a need asks for, by need.
    named: dict[str, list[str]] = field(default_factory=dict)

    @property
    def needed(self) -> int:
        """Return how many needs the idea has that are not optional."""
        return sum(not need.optional for need in self.idea.needs)

    @property
    def entities(self) -> set[str]:
        """Return every entity of this house that plays a part in the idea."""
        return {
            state.entity_id
            for states in (*self.found.values(), *self.check.values())
            for state in states
        }


def fits_an_area(idea: CatalogueIdea) -> bool:
    """Return whether an idea can be about one area.

    Only when something it needs lives in a room: an idea about the people
    and the weather is about the whole house, whatever area is asked for.
    """
    return any(
        kind.wanted.domain not in HOUSE_WIDE
        for need in idea.needs
        for kind in need.kinds
    )


class HouseLook:
    """What a house has, looked up once per answer.

    Hundreds of ideas ask for the same few kinds of entities: a light, a
    motion sensor. Each kind is looked up once.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        area_id: str | None = None,
        also_called: Mapping[str, list[str]] | None = None,
    ) -> None:
        """Get ready to look, in the whole house or in one area.

        `also_called` holds other names of entities, from the energy
        dashboard: a plug called anything can be "Washing machine" there.
        """
        self._hass = hass
        self._area_id = area_id
        self._also_called = also_called or {}
        self._registry = er.async_get(hass)
        self._found: dict[tuple[Wanted, bool], list[State]] = {}

    def states(self, wanted: Wanted, *, diagnostic: bool = False) -> list[State]:
        """Return the entities that are what is wanted, by entity ID.

        Not the ones about the device itself, like its signal strength, nor
        a setting of it: an idea is about what a device does. Unless a
        diagnostic one is asked for, like a battery level. Looking in an
        area, only those in it, unless they belong to the whole house.
        """
        if (found := self._found.get((wanted, diagnostic))) is None:
            found = self._found[(wanted, diagnostic)] = sorted(
                (
                    state
                    for state in wanted_states(self._hass, wanted)
                    if self._about_what_it_does(state.entity_id, diagnostic=diagnostic)
                    and (
                        self._area_id is None
                        or wanted.domain in HOUSE_WIDE
                        or area_id_of(self._hass, state.entity_id) == self._area_id
                    )
                ),
                key=lambda state: state.entity_id,
            )
        return found

    def _about_what_it_does(self, entity_id: str, *, diagnostic: bool) -> bool:
        """Return whether an entity is about what its device does, not the device."""
        entry = self._registry.async_get(entity_id)
        if entry is None or entry.entity_category is None:
            return True
        return diagnostic and entry.entity_category == EntityCategory.DIAGNOSTIC

    def _counts(self, need: CatalogueNeed, state: State) -> bool:
        """Return whether an entity of the right kind counts for a need.

        Not one its name or place says is no such thing, nor one on an
        appliance or a car when the need is about the building.
        """
        if need.not_named and named_as_not(self._hass, state, need.not_named):
            return False
        return not (
            need.of_the_building and is_not_of_the_building(self._hass, state.entity_id)
        )

    def is_named(self, need: CatalogueNeed, state: State) -> bool:
        """Return whether what the person calls an entity says it is what a need is."""
        return bool(need.named) and named_as(
            self._hass, state, need.named, self._also_called
        )

    def _set_up(self, need: CatalogueNeed) -> bool:
        """Return whether an integration the need asks for is set up."""
        return any(
            kind.wanted.domain in SET_UP_ONLY
            and kind.wanted.domain in self._hass.config.components
            for kind in need.kinds
        )

    def _states(self, need: CatalogueNeed, *, unverified: bool) -> list[State]:
        """Return the entities of the kinds of a need, verified or not, once each."""
        found: dict[str, State] = {}
        for kind in need.kinds:
            if kind.unverified == unverified:
                found |= {
                    state.entity_id: state
                    for state in self.states(kind.wanted, diagnostic=need.diagnostic)
                    if self._counts(need, state)
                }
        return list(found.values())

    def _place(self, match: CatalogueMatch, need: CatalogueNeed) -> None:
        """Put a need of an idea where it belongs: found, set up, check or missing."""
        verified = self._states(need, unverified=False)
        unverified = self._states(need, unverified=True)
        named = [
            state for state in (*verified, *unverified) if self.is_named(need, state)
        ]
        if named:
            match.named[need.what] = [state.entity_id for state in named]

        if verified or named:
            match.found[need.what] = list(
                {state.entity_id: state for state in (*named, *verified)}.values()
            )
        elif self._set_up(need):
            match.set_up.append(need.what)
        elif unverified:
            match.check[need.what] = unverified
        elif not need.optional:
            match.missing.append(need.what)

    def match(self, idea: CatalogueIdea) -> CatalogueMatch:
        """Return how well an idea of the catalogue fits this house.

        An entity named as what an unverified need is counts as found: the
        person said so, by its name. Those named come first.
        """
        match = CatalogueMatch(idea, "none", {}, [], {}, [])
        for need in idea.needs:
            self._place(match, need)

        needed = [need for need in idea.needs if not need.optional]
        if not needed:
            match.fit = "nothing_needed"
        elif len(match.missing) == len(needed):
            match.fit = "none"
        elif match.missing:
            match.fit = "partial"
        elif any(need.what in match.check for need in needed):
            match.fit = "check"
        else:
            match.fit = "full"
        return match


# Custom cards without -card in their name. Home Assistant's own card types
# never end in -card, so that suffix tells the rest apart.
_HACS_CARDS_UNSUFFIXED: Final = frozenset({"auto-entities", "card-mod", "state-switch"})


def hacs_cards(cards: Iterable[str]) -> list[str]:
    """Return the cards of a list that come from HACS, by their type name."""
    return [
        card
        for card in cards
        if card.endswith("-card") or card in _HACS_CARDS_UNSUFFIXED
    ]


def how_to_build(idea: CatalogueIdea) -> dict[str, Any]:
    """Return how to build an idea today, for an answer.

    Honest about HACS: what needs a custom card says so, and that nobody
    showed it with Home Assistant's own. `stock` is only there when the
    research said either way. A way with Home Assistant's own cards can
    still name a custom card as the other way: those are said too, or an
    agent takes stock for every card listed.
    """
    built: dict[str, Any] = {"how_to_build": idea.how_to_build}
    if idea.cards:
        built["cards"] = list(idea.cards)

    if idea.custom:
        built["stock"] = False
        built["from_hacs"] = list(idea.custom)
        built["hacs_note"] = (
            f"Built with {', '.join(idea.custom)} from HACS. Nobody in the "
            "research showed it with Home Assistant alone: say so, and ask the "
            "person before installing anything."
        )
        return built

    if idea.custom is not None:
        built["stock"] = True
    if custom_cards := hacs_cards(idea.cards):
        built["hacs_cards"] = custom_cards
        built["hacs_note"] = (
            f"{', '.join(custom_cards)} {'is' if len(custom_cards) == 1 else 'are'} "
            "from HACS, not Home Assistant's own. Build it with Home "
            "Assistant's own cards where how_to_build gives that way; if the "
            "person wants the HACS card, say so, and ask before installing "
            "anything."
        )
    return built
