"""Tests for Spook's own icons: how they are made, and how repairs judge them.

The `spook:` icons are generated from the drawing of the ghost, into a list
of names the integration reads and the paths the dashboard bundle draws.
Both are committed, so the bundle builds without Python. They are only
worth something while they match what the script makes.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
from typing import TYPE_CHECKING

from custom_components.spook import icon_checking
from custom_components.spook.repairs import CouldNotLook
import pytest
from tests.icon_helpers import install_frontend

if TYPE_CHECKING:
    from types import ModuleType

    from homeassistant.core import HomeAssistant

ROOT = Path(__file__).parents[1]

# The box Home Assistant draws an icon in.
BOX = 24


def _generator() -> ModuleType:
    """Load the generator, which lives next to the drawing, not in a package."""
    path = ROOT / "design" / "spook" / "icons.py"
    spec = importlib.util.spec_from_file_location("spook_icons", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up there.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_icons_are_up_to_date() -> None:
    """Generating again changes nothing, so nobody forgot to run the script."""
    generator = _generator()
    outputs = generator.outputs()

    stale = [
        str(path.relative_to(ROOT))
        for path, content in outputs.items()
        if not path.is_file() or path.read_text(encoding="utf-8") != content
    ]
    # A picture of an icon that is no longer made, left behind.
    stale += [
        str(path.relative_to(ROOT))
        for path in generator.PICTURES.iterdir()
        if path not in outputs
    ]
    assert not stale, (
        f"out of date, run `python3 design/spook/icons.py`: {', '.join(stale)}"
    )


def test_every_icon_is_one_path_in_the_box() -> None:
    """Every path starts somewhere, closes, and goes nowhere outside the box."""
    generator = _generator()
    for icon in generator.ICONS:
        path = icon.path()
        assert path.startswith("M")
        assert path.endswith("Z")

        # Every point a step ends at. Arcs carry their radii first, so only
        # the last two numbers of each step are a point.
        for step in path.replace("Z", "").split("M")[1:]:
            for part in step.replace("A", "L").split("L"):
                x, y = (float(value) for value in part.split()[-2:])
                assert 0 <= x <= BOX, (icon.name, part)
                assert 0 <= y <= BOX, (icon.name, part)


def test_names_are_the_moods_of_the_sensor() -> None:
    """Each mood the sensor can be in has an icon, by the same name."""
    names = {
        icon["name"]
        for icon in json.loads(
            (
                ROOT / "custom_components" / "spook" / "icon_sets" / "spook.json"
            ).read_text(encoding="utf-8")
        )["icons"]
    }
    moods = json.loads(
        (ROOT / "custom_components" / "spook" / "translations" / "en.json").read_text(
            encoding="utf-8"
        )
    )["entity"]["sensor"]["happiness_mood"]["state"]

    assert {mood.replace("_", "-") for mood in moods} <= names


@pytest.fixture(name="mdi_icons")
async def fixture_mdi_icons(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Install a frontend with a few icons."""
    del hass
    install_frontend(monkeypatch, tmp_path)


def _bundle(monkeypatch: pytest.MonkeyPatch, *, enabled: bool) -> None:
    """Have the dashboard bundle switched on or off in Labs."""
    monkeypatch.setattr(
        icon_checking,
        "async_is_preview_feature_enabled",
        lambda _hass, _domain, _feature: enabled,
    )


@pytest.mark.usefixtures("mdi_icons")
async def test_spook_icons_are_judged_while_the_bundle_is_on(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A name Spook does not have is unknown; one it has is not."""
    _bundle(monkeypatch, enabled=True)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("spook:ghost") is None
    assert icons.unknown_name("spook:over-the-moon") is None
    assert icons.unknown_name("spook:gohst") == "gohst"
    # Read like the frontend reads it: anything after a second colon is not
    # part of the name.
    assert icons.unknown_name("spook:ghost:old") is None
    assert icons.unknown_name("spook:") is None
    # Material Design Icons are judged as always.
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


@pytest.mark.usefixtures("mdi_icons")
async def test_spook_icons_are_left_alone_while_the_bundle_is_off(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Without the bundle the prefix is like any set somebody added."""
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)

    assert icons.unknown_name("spook:gohst") is None
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"


@pytest.mark.usefixtures("mdi_icons")
async def test_switching_the_bundle_counts_from_the_next_round(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The icons are read once, the switch is asked every round."""
    _bundle(monkeypatch, enabled=False)
    off = await icon_checking.async_require_mdi_icons(hass)
    _bundle(monkeypatch, enabled=True)
    on = await icon_checking.async_require_mdi_icons(hass)

    assert off.unknown_name("spook:gohst") is None
    assert on.unknown_name("spook:gohst") == "gohst"
    # One cache of suggestions for both: a round does not start over.
    assert on.suggestions is off.suggestions


@pytest.mark.usefixtures("mdi_icons")
async def test_an_unknown_spook_icon_says_whose_it_is(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The issue speaks of Material Design Icons, so a Spook one says so."""
    _bundle(monkeypatch, enabled=True)
    icons = await icon_checking.async_require_mdi_icons(hass)
    await icon_checking.async_suggest(
        hass, icons, ["spook:waveing", "spook:gohst", "spook:pumpkin"]
    )

    assert icons.describe("spook:waveing") == (
        "`spook:waveing` (not one of Spook's icons, did you mean `spook:waving`?)"
    )
    assert icons.describe("spook:gohst") == (
        "`spook:gohst` (not one of Spook's icons, did you mean `spook:ghost`?)"
    )
    assert icons.describe("spook:pumpkin") == (
        "`spook:pumpkin` (not one of Spook's icons)"
    )
    # Never measured against the Material Design Icons.
    assert "waveing" not in icons.suggestions


async def test_unreadable_spook_icons_mean_the_round_could_not_look(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Without the list nothing tells a name, so nothing is cleaned up either."""
    install_frontend(monkeypatch, tmp_path)
    monkeypatch.setattr(icon_checking, "_SPOOK_ICONS", tmp_path / "missing.json")

    _bundle(monkeypatch, enabled=True)
    with pytest.raises(CouldNotLook):
        await icon_checking.async_require_mdi_icons(hass)

    # Switched off, the prefix is left alone, so the list is not needed.
    _bundle(monkeypatch, enabled=False)
    icons = await icon_checking.async_require_mdi_icons(hass)
    assert icons.unknown_name("spook:gohst") is None
    assert icons.unknown_name("mdi:ghost-bulb") == "ghost-bulb"
