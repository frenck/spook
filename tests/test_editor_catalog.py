"""Keep the editor's offline YAML catalogs current and mutually exclusive."""

from __future__ import annotations

from datetime import date
import json
import re

import pytest

from homeassistant.const import __version__

from script import editor_catalog


# The catalogs are made from the Home Assistant in `uv.lock`. The daily run on
# the development branch has another one, with new integrations every day.
locked_only = pytest.mark.skipif(
    __version__.endswith(".dev0"), reason="made from the locked Home Assistant"
)


@locked_only
def test_generated_catalog() -> None:
    """The shipped vocabulary must match the locked Home Assistant source."""
    assert (
        editor_catalog.OUTPUT.read_text(encoding="utf-8") == editor_catalog.render()
    ), "Run uv run python script/editor_catalog.py"


@locked_only
def test_generated_units() -> None:
    """Update unit suggestions when the locked Core changes."""
    assert (
        editor_catalog.OUTPUT.with_name("units.json").read_text(encoding="utf-8")
        == editor_catalog.render_units()
    ), "Run uv run python script/editor_catalog.py"


@locked_only
def test_generated_entity_filters() -> None:
    """Domains and device classes follow the locked Core as well."""
    assert (
        editor_catalog.OUTPUT.with_name("entity-filters.json").read_text(
            encoding="utf-8"
        )
        == editor_catalog.render_entity_filters()
    ), "Run uv run python script/editor_catalog.py"


def _version(value: str) -> tuple[int, int]:
    """Accept the old 0.x releases and the calendar versions that followed."""
    assert re.fullmatch(r"0\.[1-9][0-9]{0,2}|20[0-9]{2}\.(?:[1-9]|1[0-2])", value)
    major, minor = value.split(".")
    return int(major), int(minor)


def _release_date(version: tuple[int, int], source: str) -> date | None:
    """Require the canonical release URL including its version-specific slug."""
    year, minor = version
    if (
        year
        and source == f"https://www.home-assistant.io/changelogs/core-{year}.{minor}"
    ):
        return None
    slug = f"{year}{minor}" if year else str(minor)
    match = re.fullmatch(
        r"https://www\.home-assistant\.io/blog/([0-9]{4}/[0-9]{2}/[0-9]{2})/"
        rf"release-{slug}/",
        source,
    )
    assert match, source
    published = date.fromisoformat(match[1].replace("/", "-"))
    if year:
        assert (published.year, published.month) == version
    return published


def test_migration_catalog() -> None:
    """A UI migration may predate removal, with both dates in one release post."""
    path = editor_catalog.OUTPUT.with_name("migrations.json")
    migrations = json.loads(path.read_text(encoding="utf-8"))
    active = json.loads(editor_catalog.OUTPUT.read_text(encoding="utf-8"))["domains"]
    platforms = json.loads(
        path.with_name("platform-migrations.json").read_text(encoding="utf-8")
    )
    assert migrations
    assert platforms
    for key in platforms:
        section, integration = key.split(".")
        assert editor_catalog.KEY.fullmatch(section)
        assert editor_catalog.KEY.fullmatch(integration)
        assert integration not in active.get(section, {}).get("platforms", {})
    assert isinstance(migrations, dict)
    assert not migrations.keys() & active.keys()
    releases = {}
    assert all(editor_catalog.KEY.fullmatch(domain) for domain in migrations)
    for domain, entry in (migrations | platforms).items():
        assert isinstance(entry, dict)
        assert (
            {"version", "source"}
            <= entry.keys()
            <= {
                "version",
                "source",
                "moved",
                "movedSource",
                "deprecated",
                "deprecatedSource",
            }
        )
        version = _version(entry["version"])
        published = _release_date(version, entry["source"])
        if published:
            assert releases.setdefault(version, published) == published
        assert ("deprecated" in entry) == ("deprecatedSource" in entry)
        if "deprecated" in entry:
            deprecated = _version(entry["deprecated"])
            assert deprecated < version, domain
            _release_date(deprecated, entry["deprecatedSource"])
        if "moved" not in entry:
            assert "movedSource" not in entry
            continue
        moved = _version(entry["moved"])
        assert moved < version, domain
        if "movedSource" in entry:
            published = _release_date(moved, entry["movedSource"])
            if published:
                assert releases.setdefault(moved, published) == published
    dates = [releases[version] for version in sorted(releases)]
    assert dates == sorted(set(dates))
