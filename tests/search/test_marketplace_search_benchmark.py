"""A benchmark of how Spook ranks a search of the Marketplace's real catalog.

The catalog is the one the Marketplace of Home Assistant 2026.11.3 fetched
on 2026-11-30: 7,641 repositories. The fixture holds the 600 most starred,
and every other repository a question below needs, as its answer or as a
tempting wrong one. Only the fields the search reads.

Each question is one a person asks, with the repository they mean. Where
there is one obvious answer it has to come first, else in the top three.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from custom_components.spook.search.marketplace_search import Candidate, search

CATALOG = Path(__file__).parents[1] / "fixtures" / "marketplace_catalog.json"

# Marked installed, for the questions that filter on it.
INSTALLED = {"piitaya/lovelace-mushroom", "frenck/spook"}

# The phrasings, the filters, the repository meant, and how high it has to
# come.
CASES: list[tuple[list[str], dict[str, Any], str, int]] = [
    # One word.
    (["mushroom"], {}, "piitaya/lovelace-mushroom", 1),
    (["alarmo"], {}, "nielsfaber/alarmo", 1),
    (["frigate"], {}, "blakeblackshear/frigate-hass-integration", 1),
    (["sonoff"], {}, "AlexxIT/SonoffLAN", 1),
    (["powercalc"], {}, "bramstroker/homeassistant-powercalc", 1),
    (["watchman"], {}, "dummylabs/thewatchman", 1),
    (["catppuccin"], {}, "catppuccin/home-assistant", 1),
    (["apexcharts"], {}, "RomRider/apexcharts-card", 1),
    (["nordpool"], {}, "custom-components/nordpool", 1),
    (["irrigation"], {}, "altmenorg/HAsmartirrigation", 3),
    (["zigbee"], {}, "mdeweerd/zha-toolkit", 3),
    (["xiaomi"], {}, "XiaoMi/ha_xiaomi_home", 3),
    (["mcp"], {}, "homeassistant-ai/ha-mcp", 1),
    (["spook"], {}, "frenck/spook", 1),
    # A name and the kind of thing it is.
    (["mushroom card"], {}, "piitaya/lovelace-mushroom", 1),
    (["mini graph card"], {}, "kalkih/mini-graph-card", 1),
    (["button card"], {}, "custom-cards/button-card", 1),
    (["bubble card"], {}, "Clooos/Bubble-Card", 1),
    (["layout card"], {}, "thomasloven/lovelace-layout-card", 1),
    (["scheduler card"], {}, "nielsfaber/scheduler-card", 1),
    (["frigate card"], {}, "dermotduffy/advanced-camera-card", 3),
    (["alarmo card"], {}, "nielsfaber/alarmo-card", 1),
    (["catppuccin theme"], {}, "catppuccin/home-assistant", 1),
    (["ios theme"], {}, "basnijholt/lovelace-ios-themes", 3),
    (["frigate integration"], {}, "blakeblackshear/frigate-hass-integration", 1),
    (["easy time macro"], {}, "Petro31/easy-time-jinja", 1),
    (["relative time template"], {}, "TheFes/relative-time-plus", 3),
    # Plurals.
    (["mushroom cards"], {}, "piitaya/lovelace-mushroom", 1),
    (["ios themes"], {}, "basnijholt/lovelace-ios-themes", 3),
    (["energy prices"], {}, "custom-components/nordpool", 3),
    (["weather cards"], {}, "bramkragten/weather-card", 3),
    (["batteries"], {}, "andrew-codechimp/HA-Battery-Notes", 3),
    # Words that say nothing.
    (["alarm system for home assistant"], {}, "nielsfaber/alarmo", 1),
    (["mcp for home assistant"], {}, "homeassistant-ai/ha-mcp", 1),
    (["spook for hass"], {}, "frenck/spook", 1),
    (
        ["the waste collection schedule"],
        {},
        "mampfes/hacs_waste_collection_schedule",
        1,
    ),
    # Separators and names typed together.
    (["mini-graph-card"], {}, "kalkih/mini-graph-card", 1),
    (["browsermod"], {}, "thomasloven/hass-browser_mod", 1),
    (["browser mod"], {}, "thomasloven/hass-browser_mod", 1),
    (["card mod"], {}, "thomasloven/lovelace-card-mod", 1),
    (["cardmod"], {}, "thomasloven/lovelace-card-mod", 1),
    (["auto entities"], {}, "thomasloven/lovelace-auto-entities", 1),
    (["local tuya"], {}, "rospogrigio/localtuya", 1),
    (["power flow card"], {}, "flixlix/power-flow-card-plus", 1),
    (["adaptive lighting"], {}, "basnijholt/adaptive-lighting", 1),
    (["webrtc camera"], {}, "AlexxIT/WebRTC", 1),
    # Domains.
    (["adaptive_lighting"], {}, "basnijholt/adaptive-lighting", 1),
    (["xiaomi_home"], {}, "XiaoMi/ha_xiaomi_home", 1),
    (["waste_collection_schedule"], {}, "mampfes/hacs_waste_collection_schedule", 1),
    (["better_thermostat"], {}, "KartoffelToby/better_thermostat", 1),
    # Dutch and German.
    (["afval"], {}, "pippyn/Home-Assistant-Sensor-Afvalbeheer", 3),
    (["afvalwijzer"], {}, "xirixiz/homeassistant-afvalwijzer", 1),
    (["abfall"], {}, "mampfes/hacs_waste_collection_schedule", 1),
    (["muell"], {}, "mampfes/hacs_waste_collection_schedule", 1),
    (["wetterdienst"], {}, "FL550/dwd_weather", 1),
    # Several phrasings, best one counts.
    (["burglar alarm", "alarm system"], {}, "nielsfaber/alarmo", 3),
    (
        ["garbage pickup", "waste collection"],
        {},
        "mampfes/hacs_waste_collection_schedule",
        1,
    ),
    (
        ["electricity prices", "energy prices", "nordpool"],
        {},
        "custom-components/nordpool",
        1,
    ),
    (["day ahead prices", "electricity prices"], {}, "JaccoR/hass-entso-e", 3),
    # Filters.
    (["mushroom"], {"category": "theme"}, "piitaya/lovelace-mushroom-themes", 1),
    (["frigate"], {"category": "plugin"}, "dermotduffy/advanced-camera-card", 3),
    (["scheduler"], {"category": "integration"}, "nielsfaber/scheduler-component", 1),
    (["mushroom"], {"installed": False}, "DigiLive/mushroom-strategy", 1),
    (["card"], {"installed": True}, "piitaya/lovelace-mushroom", 1),
]


def _catalog() -> list[Candidate]:
    """Return the real catalog, as the search tool hands it over."""
    rows = json.loads(CATALOG.read_text(encoding="utf-8"))
    return [
        Candidate(
            key=row["full_name"],
            full_name=row["full_name"],
            name=row["name"],
            category=row["category"],
            description=row["description"] or "",
            topics=tuple(row["topics"] or ()),
            authors=tuple(row["authors"] or ()),
            domain=row["domain"] if row["category"] == "integration" else None,
            installed=row["full_name"] in INSTALLED,
            hidden=row["hide"],
            stars=row["stars"] or 0,
            downloads=row["downloads"] or 0,
        )
        for row in rows
    ]


def test_benchmark() -> None:
    """Test every question finds the repository meant, where it has to be."""
    catalog = _catalog()
    misses = []
    for queries, filters, expected, within in CASES:
        found = [
            candidate.full_name for candidate in search(catalog, queries, **filters)
        ]
        if expected not in found[:within]:
            misses.append(f"{queries} {filters}: {expected} not in {found[:within]}")

    passed = len(CASES) - len(misses)
    assert not misses, f"{passed} of {len(CASES)} pass:\n" + "\n".join(misses)
