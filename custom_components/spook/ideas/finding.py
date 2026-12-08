"""Spook - Your homie. Ideas for a home, found by the words people use.

The drafted ideas in `ideas/` are a handful Spook turns into a draft for
this house. Hundreds more were seen in the Home Assistant community: in
blog posts, forum topics and the configurations people share. Those are in
`ideas/catalogue/`, one file per category, built by `script/build_ideas.py`
from the research behind them. They are inspiration, not drafts: each says
what it does, why, what it needs, which building blocks of Home Assistant
and Spook it uses, and where it was seen.

Both are searched with the engine of Spook's other searches, `word_search`,
with words of its own for what people ask about their homes. What a house
has decides how well an idea fits: everything it needs, some of it, or none.
An idea that needs nothing in particular fits any house.

Home Assistant knows what an entity is by its domain and device class, and
for most needs that is enough. Not for all: a sensor of a glucose monitor is
a sensor like any other. Such a need is unverified: the house may have one,
but only the person can tell. An idea that leans on one never fits in full,
it is one to check with the person.

Read once, off the event loop, the first time an assistant asks.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, Literal

import probatio

from homeassistant.helpers import entity_registry as er
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.yaml import load_yaml_dict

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
from .house_ideas import IDEAS_PATH, async_ideas

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence
    from pathlib import Path

    from homeassistant.core import HomeAssistant, State

    from .house_ideas import Idea

CATALOGUE_PATH: Final = IDEAS_PATH / "catalogue"

# The file with where the drafted ideas were seen; every other file is a
# category of its own.
DRAFTED_FILE: Final = "drafted.yaml"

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

type Fit = Literal["full", "check", "partial", "nothing_needed", "none"]

# How well each fit ranks, the best first. `check` has something for every
# need, but for some of them only the person can tell if it is the right one.
FITS: Final[tuple[Fit, ...]] = ("full", "check", "partial", "nothing_needed", "none")

# What a search hit counts for, by how well the idea fits this house. A
# tilt, not a filter: what was asked for comes first, and among what
# matches it about as well, what this house can do comes first.
_FIT_WEIGHT: Final[dict[Fit, float]] = {
    "full": 1.0,
    "check": 0.9,
    "partial": 0.85,
    "nothing_needed": 0.8,
    "none": 0.7,
}

# And popularity, a smaller tilt still: up to this much more, for the most
# popular ideas.
_POPULARITY_WEIGHT: Final = 0.2

# Popularity, in words, from the score the build gives: how many places an
# idea was seen in, and how popular it was there.
_HIGH: Final = 20
_MEDIUM: Final = 8
_MOST_POPULAR: Final = 40

CREDIT: Final = (
    "Ideas brought up by Spook: from its idea catalogue, gathered from the "
    "Home Assistant community, or drafted by Spook itself."
)

_DATA_CATALOGUE: HassKey[Catalogue] = HassKey("spook_idea_catalogue")

# Integrations an idea can need that make no entities of their own: one of
# these is there when it is set up.
SET_UP_ONLY: Final = frozenset(
    {"mqtt", "proximity", "rest_command", "shell_command", "telegram_bot"}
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

# How well a word matched, by where: the title, the words people search an
# idea by, what it does and why, its category, what it needs, and the
# building blocks it is made of.
_TITLE: Final = 1.0
_KEYWORD: Final = 0.9
_WHAT: Final = 0.6
_WHY: Final = 0.5
_CATEGORY: Final = 0.5
_NEED: Final = 0.4
_BLOCK: Final = 0.3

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
)

# Words that say little in a question about ideas for a home, on top of
# those of the catalog search.
_FILLER: Final = CATALOG_FILLER | {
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
    filler=_FILLER,
)

_KIND: Final = {
    probatio.Required("domain"): str,
    probatio.Optional("device_class", default=[]): [str],
    probatio.Optional("unverified", default=False): bool,
}

# A need is one kind of entity, or any of a few: a garage door is a cover,
# or a door sensor on it.
_NEED_SCHEMA: Final = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("what"): str,
            **_KIND,
            probatio.Optional("optional", default=False): bool,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("what"): str,
            probatio.Required("any_of"): probatio.All(
                [probatio.Schema(_KIND)], probatio.Length(min=2)
            ),
            probatio.Optional("optional", default=False): bool,
        }
    ),
)

_SOURCE_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("url"): probatio.All(str, probatio.Match(r"^https?://")),
        probatio.Required("kind"): probatio.In(
            ("blog", "docs", "forum", "github", "video")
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
        probatio.Required("keywords"): [str],
        probatio.Required("sources"): probatio.All(
            [_SOURCE_SCHEMA], probatio.Length(min=1)
        ),
        probatio.Required("popularity"): probatio.All(int, probatio.Range(min=1)),
    }
)

DRAFTED_SCHEMA: Final = probatio.Schema(
    {
        probatio.Required("category"): probatio.In(CATEGORIES),
        probatio.Required("keywords"): [str],
        probatio.Required("sources"): [_SOURCE_SCHEMA],
        probatio.Required("popularity"): probatio.All(int, probatio.Range(min=1)),
    }
)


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
class CatalogueNeed:
    """One thing an idea of the catalogue needs the house to have."""

    what: str
    #: What serves the need: any one of these does.
    kinds: tuple[Kind, ...]
    optional: bool


@dataclass(frozen=True, slots=True)
class Source:
    """Where an idea was seen."""

    url: str
    kind: str


@dataclass(frozen=True, slots=True)
# All the catalogue says about an idea, in one place.
# pylint: disable-next=too-many-instance-attributes
class CatalogueIdea:
    """One idea: from the catalogue, or one Spook drafts itself."""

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
    popularity: int
    #: Whether spook__start_idea turns it into a draft for this house.
    drafted: bool = False

    @property
    def popularity_level(self) -> str:
        """Return how popular the idea is, in a word."""
        if self.popularity >= _HIGH:
            return "high"
        if self.popularity >= _MEDIUM:
            return "medium"
        return "low"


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
    )


def _sources(sources: Iterable[dict[str, str]]) -> tuple[Source, ...]:
    """Return where an idea was seen."""
    return tuple(Source(source["url"], source["kind"]) for source in sources)


def read_category(path: Path) -> list[CatalogueIdea]:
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
            )
        )
    return ideas


def read_drafted(path: Path) -> dict[str, dict[str, Any]]:
    """Return where each drafted idea was seen, and what it is searched by."""
    found = {}
    for idea_id, entry in (load_yaml_dict(path) or {}).items():
        try:
            found[str(idea_id)] = DRAFTED_SCHEMA(entry)
        except probatio.Invalid as err:
            message = f"{path.name}: {idea_id}: {err}"
            raise CatalogueFileError(message) from err
    return found


def _drafted_idea(idea: Idea, seen: dict[str, Any] | None) -> CatalogueIdea:
    """Return a drafted idea the way the catalogue holds one.

    Its needs are its roles: what fits goes by the drafted idea's own
    matching, this only says what it is about. One the research never saw
    is in no category, and searched by its own words only.
    """
    seen = seen or {
        "category": "other",
        "keywords": [],
        "sources": [],
        "popularity": 1,
    }
    return CatalogueIdea(
        id=idea.id,
        title=idea.title,
        category=seen["category"],
        what=idea.summary,
        why=idea.why_spook,
        caution=None,
        needs=tuple(
            CatalogueNeed(need.what, (Kind(need.wanted),), optional=False)
            for need in idea.needs
        ),
        building_blocks=(),
        spook=idea.spook,
        keywords=tuple(seen["keywords"]),
        sources=_sources(seen["sources"]),
        popularity=seen["popularity"],
        drafted=True,
    )


def _entry(idea: CatalogueIdea) -> Entry[CatalogueIdea]:
    """Return an idea, ready for the places the search looks in."""
    places = [
        Place(_TITLE, [idea.title], "title", NAMED),
        *(
            Place(_KEYWORD, [keyword], f"keyword '{keyword}'", NAMED)
            for keyword in idea.keywords
        ),
        Place(_WHAT, [idea.what], "what it does", NEAR),
        Place(_WHY, [idea.why], "why", NEAR),
        Place(_CATEGORY, [idea.category.replace("_", " ")], "category", NEAR),
    ]
    if idea.needs:
        places.append(
            Place(_NEED, [need.what for need in idea.needs], "what it needs", DETAILS)
        )
    if blocks := [*idea.building_blocks, *idea.spook]:
        places.append(Place(_BLOCK, blocks, "building blocks", DETAILS))
    return Entry(idea, places, {}, exact=(idea.title, idea.id))


# The ideas, and one way to ask for them.
# pylint: disable-next=too-few-public-methods
class Catalogue:
    """Every idea there is, ready to be searched."""

    def __init__(self, ideas: Iterable[CatalogueIdea]) -> None:
        """Index the ideas. Done once, off the event loop."""
        self.ideas = {idea.id: idea for idea in ideas}
        self._index = WordIndex(map(_entry, self.ideas.values()), _VOCABULARY)

    def search(
        self, queries: Sequence[str], category: str | None = None
    ) -> list[tuple[CatalogueIdea, float]]:
        """Return the ideas any of the phrasings fits, with how well.

        Plain work over plain data, for the executor.
        """
        entries = [
            entry
            for entry in self._index.entries
            if category is None or entry.thing.category == category
        ]
        hits, _partly = self._index.query(_with_meaningful(queries)).hits(entries)
        return [(hit.thing, hit.score) for hit in hits]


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
        meaningful = " ".join(word for word in words(query) if word not in _FILLER)
        if meaningful and meaningful not in phrasings:
            phrasings.append(meaningful)
    return phrasings


def load_catalogue(drafted: Iterable[Idea], path: Path = CATALOGUE_PATH) -> Catalogue:
    """Return the catalogue with the drafted ideas. Reads files, so not on the loop."""
    ideas: list[CatalogueIdea] = []
    seen: dict[str, dict[str, Any]] = {}
    for file in sorted(path.glob("*.yaml")):
        if file.name == DRAFTED_FILE:
            seen = read_drafted(file)
            continue
        ideas.extend(read_category(file))

    drafted_ideas = [_drafted_idea(idea, seen.get(idea.id)) for idea in drafted]
    if twice := {idea.id for idea in drafted_ideas} & {idea.id for idea in ideas}:
        message = f"Drafted and in the catalogue: {', '.join(sorted(twice))}"
        raise CatalogueFileError(message)

    return Catalogue([*drafted_ideas, *ideas])


async def async_catalogue(hass: HomeAssistant) -> Catalogue:
    """Return the catalogue, read and indexed once."""
    if (catalogue := hass.data.get(_DATA_CATALOGUE)) is None:
        drafted = await async_ideas(hass)
        catalogue = await hass.async_add_executor_job(load_catalogue, drafted)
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

    def __init__(self, hass: HomeAssistant, area_id: str | None = None) -> None:
        """Get ready to look, in the whole house or in one area."""
        self._hass = hass
        self._area_id = area_id
        self._registry = er.async_get(hass)
        self._found: dict[Wanted, list[State]] = {}

    def states(self, wanted: Wanted) -> list[State]:
        """Return the entities that are what is wanted, by entity ID.

        Not the ones about the device itself, like its signal strength, nor
        a setting of it: an idea is about what a device does. Looking in an
        area, only those in it, unless they belong to the whole house.
        """
        if (found := self._found.get(wanted)) is None:
            found = self._found[wanted] = sorted(
                (
                    state
                    for state in wanted_states(self._hass, wanted)
                    if (
                        (entry := self._registry.async_get(state.entity_id)) is None
                        or entry.entity_category is None
                    )
                    and (
                        self._area_id is None
                        or wanted.domain in HOUSE_WIDE
                        or area_id_of(self._hass, state.entity_id) == self._area_id
                    )
                ),
                key=lambda state: state.entity_id,
            )
        return found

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
                found |= {state.entity_id: state for state in self.states(kind.wanted)}
        return list(found.values())

    def match(self, idea: CatalogueIdea) -> CatalogueMatch:
        """Return how well an idea of the catalogue fits this house."""
        match = CatalogueMatch(idea, "none", {}, [], {}, [])
        for need in idea.needs:
            if states := self._states(need, unverified=False):
                match.found[need.what] = states
            elif self._set_up(need):
                match.set_up.append(need.what)
            elif states := self._states(need, unverified=True):
                match.check[need.what] = states
            elif not need.optional:
                match.missing.append(need.what)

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


def ranked(score: float, fit: Fit, idea: CatalogueIdea) -> float:
    """Return what a search hit counts for, with its fit and popularity."""
    popular = min(idea.popularity, _MOST_POPULAR) / _MOST_POPULAR
    return score * _FIT_WEIGHT[fit] * (1 + _POPULARITY_WEIGHT * popular)
