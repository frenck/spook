"""Tests for Spook's own themes, delivered to the frontend without YAML."""

from __future__ import annotations

import itertools
import json
import math
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from homeassistant.components.frontend import (
    DATA_DEFAULT_DARK_THEME,
    DATA_DEFAULT_THEME,
    DATA_THEMES,
    validate_themes,
)
from homeassistant.const import EVENT_THEMES_UPDATED
from homeassistant.core import callback
from homeassistant.setup import async_setup_component

from custom_components.spook import themes as spook_themes
from custom_components.spook.frontend.static_files import (
    THEME_PICTURES_PATH,
    THEME_PICTURES_URL,
)
from custom_components.spook.themes import THEMES_PATH, async_setup_themes, load_themes

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import Event, HomeAssistant

# Every theme Spook ships.
_SPOOK_THEMES = {
    "Ayu 👻",
    "Birthday 👻",
    "Blueprint 👻",
    "Christmas 👻",
    "Spook 👻",
    "Spook High Contrast 👻",
    "Spook Colour Blind Red-Green 👻",
    "Spook Colour Blind Blue-Yellow 👻",
    "Spook Dimmed 👻",
    "Spook Midnight 👻",
    "Home Assistant High Contrast 👻",
    "Home Assistant Colour Blind Red-Green 👻",
    "Home Assistant Colour Blind Blue-Yellow 👻",
    "Home Assistant Dimmed 👻",
    "Home Assistant Midnight 👻",
    "Cyberpunk 👻",
    "Diwali 👻",
    "Dracula 👻",
    "Easter 👻",
    "Everforest 👻",
    "Gruvbox 👻",
    "Halloween 👻",
    "Hanukkah 👻",
    "Kanagawa 👻",
    "King's Day 👻",
    "Lunar New Year 👻",
    "New Year's Eve 👻",
    "Night Owl 👻",
    "Nord 👻",
    "One Dark 👻",
    "Paper 👻",
    "Phosphor 👻",
    "Pride 👻",
    "Ramadan and Eid 👻",
    "Rosé Pine 👻",
    "Shades of Purple 👻",
    "Soft 👻",
    "Solarized 👻",
    "Synthwave 👻",
    "Tokyo Night 👻",
    "Valentine's Day 👻",
    "Wedding 👻",
}

# The themes without a light mode. The frontend shows them dark, always.
_NIGHT_ONLY = {
    "Cyberpunk 👻",
    "Halloween 👻",
    "New Year's Eve 👻",
    "Phosphor 👻",
}

# A theme of somebody's own, in their `configuration.yaml`.
_CONFIGURATION = """\
frontend:
  themes:
    Midnight:
      primary-color: "#000033"
"""


@pytest.fixture(name="configuration_yaml")
def fixture_configuration_yaml(
    hass: HomeAssistant,
) -> Iterator[Callable[[str], None]]:
    """Write the `configuration.yaml` a theme reload reads its themes from."""
    path = Path(hass.config.config_dir) / "configuration.yaml"

    def _write(content: str) -> None:
        path.write_text(content, encoding="utf-8")

    _write(_CONFIGURATION)
    yield _write
    path.unlink(missing_ok=True)


async def _async_setup_frontend(
    hass: HomeAssistant, tmp_path: Path, themes: dict[str, Any] | None = None
) -> None:
    """Set up the frontend, the way Home Assistant does before Spook.

    The frontend's files are not installed for the tests, so it is pointed at
    an empty development checkout instead. Themes do not care either way.
    """
    (tmp_path / "hass_frontend").mkdir(exist_ok=True)
    themes = (
        themes if themes is not None else {"Midnight": {"primary-color": "#000033"}}
    )
    assert await async_setup_component(
        hass,
        "frontend",
        {"frontend": {"development_repo": str(tmp_path), "themes": themes}},
    )


async def _async_set_theme(hass: HomeAssistant, **data: str) -> None:
    """Pick the default theme, the way the profile page and automations do."""
    await hass.services.async_call("frontend", "set_theme", data, blocking=True)


async def _async_reload_themes(hass: HomeAssistant) -> None:
    """Reload the themes from YAML, the way the Marketplace does after an install."""
    await hass.services.async_call("frontend", "reload_themes", blocking=True)
    await hass.async_block_till_done()


def _count_themes_updated(hass: HomeAssistant) -> list[Event]:
    """Return the list every `themes_updated` event lands in."""
    fired: list[Event] = []

    @callback
    def _async_note(event: Event) -> None:
        fired.append(event)

    hass.bus.async_listen(EVENT_THEMES_UPDATED, _async_note)
    return fired


def _defaults(hass: HomeAssistant) -> tuple[str, str | None]:
    """Return the default light and dark theme the frontend holds."""
    return hass.data[DATA_DEFAULT_THEME], hass.data.get(DATA_DEFAULT_DARK_THEME)


def test_theme_files_are_themes() -> None:
    """Every file is a theme core's own schema takes, with both modes.

    Apart from the themes that are night only: those have dark mode alone,
    and the frontend shows them dark, whatever the device prefers.

    Core skips a theme it does not like and only logs it. Spook does not run
    them through the schema, so a broken one would just be missing.
    """
    assert sorted(path.name for path in THEMES_PATH.glob("*.yaml")) == [
        "ayu.yaml",
        "birthday.yaml",
        "blueprint.yaml",
        "christmas.yaml",
        "cyberpunk.yaml",
        "diwali.yaml",
        "dracula.yaml",
        "easter.yaml",
        "everforest.yaml",
        "gruvbox.yaml",
        "halloween.yaml",
        "hanukkah.yaml",
        "home_assistant_colour_blind_blue_yellow.yaml",
        "home_assistant_colour_blind_red_green.yaml",
        "home_assistant_dimmed.yaml",
        "home_assistant_high_contrast.yaml",
        "home_assistant_midnight.yaml",
        "kanagawa.yaml",
        "kings_day.yaml",
        "lunar_new_year.yaml",
        "new_years_eve.yaml",
        "night_owl.yaml",
        "nord.yaml",
        "one_dark.yaml",
        "paper.yaml",
        "phosphor.yaml",
        "pride.yaml",
        "ramadan_and_eid.yaml",
        "rose_pine.yaml",
        "shades_of_purple.yaml",
        "soft.yaml",
        "solarized.yaml",
        "spook.yaml",
        "spook_colour_blind_blue_yellow.yaml",
        "spook_colour_blind_red_green.yaml",
        "spook_dimmed.yaml",
        "spook_high_contrast.yaml",
        "spook_midnight.yaml",
        "synthwave.yaml",
        "tokyo_night.yaml",
        "valentines_day.yaml",
        "wedding.yaml",
    ]

    themes = load_themes()
    assert set(themes) == _SPOOK_THEMES
    # The ghost tells Spook's themes apart in the picker, from somebody's
    # own Nord too.
    assert all(name.endswith(" 👻") for name in themes)
    assert validate_themes(themes) == themes
    for name, theme in themes.items():
        assert set(theme["modes"]) == (
            {"dark"} if name in _NIGHT_ONLY else {"light", "dark"}
        )


# The backgrounds a theme sets, and what it sets on top of them.
_BACKGROUNDS = (
    "primary-background-color",
    "card-background-color",
    "ha-color-surface-default",
    "ha-color-surface-low",
    "ha-color-form-background",
    "ha-color-form-background-hover",
)
_TEXT = (
    "primary-text-color",
    "secondary-text-color",
    "ha-color-text-primary",
    "ha-color-text-secondary",
    "ha-color-text-link",
    "error-color",
    "warning-color",
    "success-color",
    "info-color",
)
_DISABLED_TEXT = ("disabled-text-color", "ha-color-text-disabled")
_FOCUS_AND_ICONS = ("ha-color-focus", "state-icon-color")
_BORDERS_AND_ICONS = (
    *_FOCUS_AND_ICONS,
    "state-inactive-color",
    "sidebar-icon-color",
    "ha-card-border-color",
    *(
        f"ha-color-border-{family}-{level}"
        for family in ("neutral", "primary", "danger", "warning", "success")
        for level in ("quiet", "normal", "loud")
    ),
)
# The colours of states, like an amber lamp that is on.
_STATE_COLOURS = (
    "red-color",
    "pink-color",
    "purple-color",
    "deep-purple-color",
    "indigo-color",
    "blue-color",
    "light-blue-color",
    "cyan-color",
    "teal-color",
    "green-color",
    "light-green-color",
    "lime-color",
    "yellow-color",
    "amber-color",
    "orange-color",
    "deep-orange-color",
    "brown-color",
    "blue-grey-color",
)
# The outlines of buttons, the loud border of each family.
_OUTLINES = tuple(
    f"ha-color-border-{family}-loud"
    for family in ("neutral", "primary", "danger", "warning", "success")
)


# Below this, a channel is linear: the WCAG formula for relative luminance.
_LINEAR_BELOW = 0.04045

# The scales the frontend builds its tints on, as Home Assistant ships them
# (`src/resources/theme/color/core.globals.ts` in the frontend). A theme
# that sets a step overrides it.
_FRONTEND_SCALES = {
    "primary": {
        "05": "#001721",
        "10": "#002e3e",
        "20": "#004156",
        "30": "#006787",
        "40": "#009ac7",
        "50": "#18bcf2",
        "60": "#37c8fd",
        "70": "#7bd4fb",
        "80": "#b9e6fc",
        "90": "#dff3fc",
        "95": "#eff9fe",
    },
    "neutral": {
        "05": "#141414",
        "10": "#202020",
        "20": "#363636",
        "30": "#4a4a4a",
        "40": "#5e5e5e",
        "50": "#7a7a7a",
        "60": "#989898",
        "70": "#b1b1b1",
        "80": "#cccccc",
        "90": "#e6e6e6",
        "95": "#f3f3f3",
    },
    "red": {
        "05": "#2a040b",
        "10": "#3e0913",
        "20": "#631323",
        "30": "#8a132c",
        "40": "#b30532",
        "50": "#dc3146",
        "60": "#f3676c",
        "70": "#fd8f90",
        "80": "#ffb8b6",
        "90": "#ffdedc",
        "95": "#fff0ef",
    },
    "orange": {
        "05": "#280700",
        "10": "#3b0f00",
        "20": "#5e1c00",
        "30": "#7e2900",
        "40": "#9d3800",
        "50": "#c94e00",
        "60": "#f36d00",
        "70": "#ff9342",
        "80": "#ffbb89",
        "90": "#ffe0c8",
        "95": "#fff0e4",
    },
    "green": {
        "05": "#031608",
        "10": "#052310",
        "20": "#0a3a1d",
        "30": "#0a5027",
        "40": "#036730",
        "50": "#00883c",
        "60": "#00ac49",
        "70": "#5dc36f",
        "80": "#93da98",
        "90": "#c2f2c1",
        "95": "#e3f9e3",
    },
}
_FAMILY_SCALE = {
    "primary": "primary",
    "neutral": "neutral",
    "danger": "red",
    "warning": "orange",
    "success": "green",
}
# The step of the scale each button colour uses, per mode, the way the
# frontend maps them (`semantic.globals.ts`): its text for each level, and
# its fill resting, hovered and pressed. Loud text is white.
_BUTTON_STEPS = {
    "light": {
        "on": {"quiet": "50", "normal": "40"},
        "quiet": ("95", "90", "95"),
        "normal": ("90", "80", "90"),
    },
    "dark": {
        "on": {"quiet": "70", "normal": "60"},
        "quiet": ("05", "10", "05"),
        "normal": ("10", "20", "10"),
    },
}
# The steps of the neutral scale the frontend paints a field with, per
# mode, when a theme leaves them alone (`semantic.globals.ts`): the field at
# rest, hovered, and the border of a field or a checkbox.
_FIELD_STEPS = {
    "light": {
        "ha-color-form-background": "95",
        "ha-color-form-background-hover": "90",
        "ha-color-border-neutral-normal": "60",
    },
    "dark": {
        "ha-color-form-background": "20",
        "ha-color-form-background-hover": "30",
        "ha-color-border-neutral-normal": "50",
    },
}
# The step of the red scale the frontend draws the line under a field with
# an error in, per mode.
_INVALID_FIELD_STEP = {"light": "70", "dark": "50"}
# The step of the scale the outline of a button uses, per mode.
_OUTLINE_STEPS = {
    "light": {
        "primary": "40",
        "neutral": "40",
        "danger": "40",
        "warning": "40",
        "success": "40",
    },
    "dark": {
        "primary": "40",
        "neutral": "70",
        "danger": "50",
        "warning": "50",
        "success": "40",
    },
}
_LOUD_STEPS = {
    "light": {
        "primary": ("40", "30", "40"),
        "neutral": ("40", "30", "40"),
        "danger": ("50", "40", "50"),
        "warning": ("70", "50", "70"),
        "success": ("50", "40", "50"),
    },
    "dark": {
        "primary": ("40", "30", "40"),
        "neutral": ("60", "70", "60"),
        "danger": ("40", "30", "40"),
        "warning": ("40", "30", "40"),
        "success": ("40", "30", "40"),
    },
}


def _linear(colour: str) -> tuple[float, float, float]:
    """Return the red, green and blue of a colour, as light, not as stored."""
    channels = [int(colour[index : index + 2], 16) / 255 for index in (1, 3, 5)]
    red, green, blue = (
        channel / 12.92
        if channel <= _LINEAR_BELOW
        else ((channel + 0.055) / 1.055) ** 2.4
        for channel in channels
    )
    return red, green, blue


def _contrast(first: str, second: str) -> float:
    """Return the contrast ratio of two colours, the way WCAG computes it."""

    def luminance(colour: str) -> float:
        red, green, blue = _linear(colour)
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue

    lighter, darker = sorted((luminance(first), luminance(second)), reverse=True)
    return (lighter + 0.05) / (darker + 0.05)


def _shown_mode(theme: str, mode: str) -> str:
    """Return the mode the frontend shows a theme in, when the device asks for one.

    A theme without a light mode is shown dark, in light mode too.
    """
    return "dark" if theme in _NIGHT_ONLY else mode


def _theme_colours(theme: str, mode: str) -> dict[str, str]:
    """Return the colours a theme sets in one mode, by name."""
    config = load_themes()[theme]
    return {
        name: value
        for name, value in {**config, **config["modes"][mode]}.items()
        if isinstance(value, str) and value.startswith("#")
    }


def _scale_step(colours: dict[str, str], scale: str, step: str) -> str:
    """Return a step of a scale: the theme's own, or Home Assistant's."""
    return colours.get(f"ha-color-{scale}-{step}", _FRONTEND_SCALES[scale][step])


def _buttons_too_low(colours: dict[str, str], mode: str, minimum: float) -> list[str]:
    """Return the buttons whose text is below the minimum, in any state.

    Every family and level, resting, hovered and pressed. Text and fill are
    the theme's own where it sets them, or what the frontend derives.
    """
    too_low = []
    for button, scale in _FAMILY_SCALE.items():
        for level in ("quiet", "normal", "loud"):
            foreground = colours.get(f"ha-color-on-{button}-{level}") or (
                "#ffffff"
                if level == "loud"
                else _scale_step(colours, scale, _BUTTON_STEPS[mode]["on"][level])
            )
            steps = (
                _LOUD_STEPS[mode][button]
                if level == "loud"
                else _BUTTON_STEPS[mode][level]
            )
            for state, step in zip(("resting", "hover", "active"), steps, strict=True):
                fill = colours.get(
                    f"ha-color-fill-{button}-{level}-{state}"
                ) or _scale_step(colours, scale, step)
                if (ratio := _contrast(foreground, fill)) < minimum:
                    too_low.append(f"{level} {button} button, {state}: {ratio:.2f}")

    return too_low


@pytest.mark.parametrize(
    ("theme", "text", "non_text", "checked"),
    [
        # Level AA. Disabled text is exempt, and the card border is a hairline
        # for looks: the Themes page promises neither.
        ("Spook 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        (
            "Spook Colour Blind Red-Green 👻",
            4.5,
            3,
            (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES),
        ),
        (
            "Spook Colour Blind Blue-Yellow 👻",
            4.5,
            3,
            (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES),
        ),
        ("Spook Dimmed 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Spook Midnight 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Ayu 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Birthday 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Blueprint 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Christmas 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Cyberpunk 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Diwali 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Dracula 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Easter 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Halloween 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Hanukkah 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Kanagawa 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("King's Day 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Lunar New Year 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Everforest 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Gruvbox 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("New Year's Eve 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Night Owl 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Nord 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("One Dark 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Paper 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Phosphor 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Pride 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Ramadan and Eid 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Rosé Pine 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Shades of Purple 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Soft 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Solarized 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Synthwave 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        ("Tokyo Night 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        (
            "Valentine's Day 👻",
            4.5,
            3,
            (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES),
        ),
        ("Wedding 👻", 4.5, 3, (*_TEXT, *_FOCUS_AND_ICONS, *_OUTLINES)),
        # Level AAA, disabled text included, and more than asked for the rest.
        (
            "Spook High Contrast 👻",
            7,
            4.5,
            (*_TEXT, *_DISABLED_TEXT, *_BORDERS_AND_ICONS, *_STATE_COLOURS),
        ),
        (
            "Home Assistant High Contrast 👻",
            7,
            4.5,
            (*_TEXT, *_DISABLED_TEXT, *_BORDERS_AND_ICONS, *_STATE_COLOURS),
        ),
    ],
)
@pytest.mark.parametrize("mode", ["light", "dark"])
def test_themes_keep_their_contrast(
    theme: str, text: float, non_text: float, checked: tuple[str, ...], mode: str
) -> None:
    """Everything a theme sets reads against every background it sets.

    The Themes page promises a contrast for each theme. This holds the
    colours in the files to it, so a tweak that drops below does not ship.
    The frontend derives more colours than these from the scales; this
    covers what the theme decides itself.
    """
    mode = _shown_mode(theme, mode)
    colours = _theme_colours(theme, mode)

    # A field the theme leaves alone still shows, at rest and hovered, with
    # its border: the frontend paints them from the neutral scale.
    for name, step in _FIELD_STEPS[mode].items():
        colours.setdefault(name, _scale_step(colours, "neutral", step))
    colours.setdefault(
        "ha-color-border-danger-normal",
        _scale_step(colours, "red", _INVALID_FIELD_STEP[mode]),
    )
    backgrounds = [name for name in _BACKGROUNDS if name in colours]

    # An outline the theme leaves alone still shows: the frontend's own.
    for button, scale in _FAMILY_SCALE.items():
        colours.setdefault(
            f"ha-color-border-{button}-loud",
            _scale_step(colours, scale, _OUTLINE_STEPS[mode][button]),
        )
    assert backgrounds

    too_low = []
    # The border of a field and of a checkbox too: the one way to find an
    # empty one. And the line under a field with an error: the one way to
    # see which field it is. A high contrast theme checks them already.
    for name in dict.fromkeys(
        (*checked, "ha-color-border-neutral-normal", "ha-color-border-danger-normal")
    ):
        if name not in colours:
            continue

        minimum = text if name in (*_TEXT, *_DISABLED_TEXT) else non_text
        too_low.extend(
            f"{name} on {background}: {ratio:.2f}"
            for background in backgrounds
            if (ratio := _contrast(colours[name], colours[background])) < minimum
        )

    too_low.extend(_buttons_too_low(colours, mode, text))

    # The line numbers of the code editor: the secondary text, the theme's
    # own or the frontend's, on the gutter in the secondary background.
    if "secondary-background-color" in colours:
        ratio = _contrast(
            _page_text(colours, mode)["secondary-text-color"],
            colours["secondary-background-color"],
        )
        if ratio < text:
            too_low.append(f"line numbers in the code editor: {ratio:.2f}")

    assert not too_low


@pytest.mark.parametrize("theme", sorted(_SPOOK_THEMES))
def test_invalid_field_line_is_the_error_colour(theme: str) -> None:
    """In light mode, the line under a field with an error is the theme's error colour.

    A variant that changes the colour of errors, like vermillion for red-green
    colour blindness, would otherwise keep the red line of the theme it
    builds on.
    """
    if _shown_mode(theme, "light") != "light":
        return

    colours = _theme_colours(theme, "light")
    if "ha-color-border-danger-normal" not in colours:
        return

    assert colours["ha-color-border-danger-normal"] == colours["error-color"]


@pytest.mark.parametrize(
    "theme", ["Spook High Contrast 👻", "Home Assistant High Contrast 👻"]
)
def test_high_contrast_themes_set_every_state_colour(theme: str) -> None:
    """In light mode, a high contrast theme sets every colour of a state.

    Home Assistant's own are too light for white: the contrast test above
    only checks what a theme sets, so a missing one would fall back to its
    faint original without anything failing.
    """
    assert not set(_STATE_COLOURS) - set(_theme_colours(theme, "light"))


def test_variant_builds_on_its_base() -> None:
    """A theme that extends another has all of it, with its own on top.

    Merged mode by mode: the variant's dark colours do not drop the base's
    other dark colours. The `extends` key itself never reaches the frontend.
    """
    themes = load_themes()
    spook = themes["Spook 👻"]
    variant = themes["Spook Colour Blind Red-Green 👻"]

    assert "extends" not in variant
    assert variant["ha-color-primary-40"] == spook["ha-color-primary-40"]
    assert variant["ha-color-red-50"] != spook["ha-color-red-50"]
    for mode in ("light", "dark"):
        assert (
            variant["modes"][mode]["primary-color"]
            == (spook["modes"][mode]["primary-color"])
        )
        assert (
            variant["modes"][mode]["error-color"]
            != (spook["modes"][mode]["error-color"])
        )


# Level AA for text.
_AA_TEXT = 4.5

# Two colours this close in lightness have the same contrast to anything.
_SAME_LIGHTNESS = 1.02


@pytest.mark.parametrize(
    ("theme", "scale"),
    [
        ("Home Assistant Colour Blind Red-Green 👻", "red"),
        ("Home Assistant Colour Blind Red-Green 👻", "green"),
        ("Home Assistant Colour Blind Red-Green 👻", "orange"),
        ("Home Assistant Colour Blind Blue-Yellow 👻", "green"),
        ("Home Assistant Colour Blind Blue-Yellow 👻", "orange"),
    ],
)
def test_colour_blind_keeps_the_lightness(theme: str, scale: str) -> None:
    """A colour blind variant moves the hue of a colour, never its lightness.

    So every contrast is the one of the look it is based on. Checked on the
    scales of Home Assistant's own look: each step has the lightness of the
    step it replaces, the ratio between the two a hair from 1.
    """
    variant = _theme_colours(theme, "light")
    for step, original in _FRONTEND_SCALES[scale].items():
        replaced = variant[f"ha-color-{scale}-{step}"]
        assert replaced != original
        assert _contrast(replaced, original) < _SAME_LIGHTNESS


# The brightest text on the page of a dimmed theme: well below the 15:1 of
# a dark mode at full strength, and still well above the 4.5:1 of AA.
_DIMMED_AT_MOST = 11

# The status colours as Home Assistant ships them, for a theme that leaves
# them alone (`src/resources/theme/color/color.globals.ts` in the frontend).
# The colours of the code editor in Home Assistant's own dark mode
# (`darkColorStyles` in the same file), for a dimmed theme that leaves them
# alone: on lighter grays, they have to stay readable too.
_FRONTEND_DARK_CODE = {
    "codemirror-keyword": "#c792ea",
    "codemirror-operator": "#89ddff",
    "codemirror-variable": "#f07178",
    "codemirror-variable-2": "#eeffff",
    "codemirror-variable-3": "#decb6b",
    "codemirror-builtin": "#ffcb6b",
    "codemirror-atom": "#f78c6c",
    "codemirror-number": "#ff5370",
    "codemirror-def": "#82aaff",
    "codemirror-string": "#c3e88d",
    "codemirror-string-2": "#f07178",
    "codemirror-comment": "#545454",
    "codemirror-tag": "#ff5370",
    "codemirror-meta": "#ffcb6b",
    "codemirror-attribute": "#c792ea",
    "codemirror-property": "#c792ea",
    "codemirror-qualifier": "#decb6b",
    "codemirror-type": "#decb6b",
}
_FRONTEND_STATUS = {
    "error-color": "#db4437",
    "warning-color": "#ffa600",
    "success-color": "#43a047",
    "info-color": "#039be5",
}
_DIMMED_AT_LEAST = 7
# The text of Home Assistant's own dark mode, for a theme that leaves it
# alone.
_FRONTEND_DARK_PRIMARY_TEXT = "#e1e1e1"
# The primary colour of Home Assistant's own look, in both modes.
_FRONTEND_PRIMARY = "#009ac7"
_FRONTEND_DARK_SECONDARY_TEXT = "#9b9b9b"
# The page behind everything in Home Assistant's own look, per mode.
_FRONTEND_PAGE_BACKGROUND = {"light": "#fafafa", "dark": "#111111"}


@pytest.mark.parametrize("theme", ["Spook Dimmed 👻", "Home Assistant Dimmed 👻"])
def test_dimmed_takes_the_glare_off(theme: str) -> None:
    """A dimmed theme softens dark mode, and every text it sets still reads.

    Its main text on its page lands between the two limits above. Every
    text colour, its own or the status and code colours it inherits, reads at level
    AA on every background it sets; the rest of the look, and light mode,
    are the theme it dims.
    """
    colours = _theme_colours(theme, "dark")
    for name, colour in {**_FRONTEND_STATUS, **_FRONTEND_DARK_CODE}.items():
        colours.setdefault(name, colour)

    # Links: step 60 of the primary scale in dark mode, the way the
    # frontend maps them, the theme's own step or Home Assistant's.
    colours.setdefault("ha-color-text-link", _scale_step(colours, "primary", "60"))

    brightest = _contrast(
        colours["primary-text-color"], colours["primary-background-color"]
    )
    assert _DIMMED_AT_LEAST < brightest < _DIMMED_AT_MOST

    backgrounds = [name for name in _BACKGROUNDS if name in colours]
    too_low = [
        f"{name} on {background}: {ratio:.2f}"
        for name in _TEXT
        if name in colours
        for background in backgrounds
        if (ratio := _contrast(colours[name], colours[background])) < _AA_TEXT
    ]

    # Text on a coloured fill, like an error from Assist on the error
    # colour, or the label of a button on the primary colour.
    foreground = colours.get("text-primary-color", "#ffffff")
    too_low.extend(
        f"text-primary-color on {fill}: {ratio:.2f}"
        for fill in (*_FRONTEND_STATUS, "primary-color")
        if (ratio := _contrast(foreground, colours.get(fill, "#009ac7"))) < _AA_TEXT
    )

    # The code editor sits on a card.
    too_low.extend(
        f"{name}: {ratio:.2f}"
        for name in _FRONTEND_DARK_CODE
        if (ratio := _contrast(colours[name], colours["card-background-color"]))
        < _AA_TEXT
    )
    assert not too_low


_BLACK = "#000000"


@pytest.mark.parametrize("theme", ["Spook Midnight 👻", "Home Assistant Midnight 👻"])
def test_midnight_is_black(theme: str) -> None:
    """A midnight theme is black where nothing is, and its text still reads.

    The page, the cards, and with them the sidebar and the top bar, are
    black in dark mode: an OLED screen turns those pixels off. Every text
    colour, its own or the status colours it inherits, reads at level AA on
    that black. Light mode is the theme it darkens.
    """
    colours = _theme_colours(theme, "dark")
    for name, colour in _FRONTEND_STATUS.items():
        colours.setdefault(name, colour)
    # The text a theme leaves alone is Home Assistant's own dark mode: the
    # older variables, and the newer ones on the scales, the way the
    # frontend maps them (`darkSemanticColorStyles`).
    colours.setdefault("primary-text-color", _FRONTEND_DARK_PRIMARY_TEXT)
    colours.setdefault("secondary-text-color", _FRONTEND_DARK_SECONDARY_TEXT)
    colours.setdefault("ha-color-text-primary", "#ffffff")
    colours.setdefault("ha-color-text-secondary", _scale_step(colours, "neutral", "80"))
    colours.setdefault("ha-color-text-link", _scale_step(colours, "primary", "60"))

    assert colours["primary-background-color"] == _BLACK
    assert colours["card-background-color"] == _BLACK
    too_low = [
        f"{name}: {ratio:.2f}"
        for name in _TEXT
        if (ratio := _contrast(colours[name], _BLACK)) < _AA_TEXT
    ]
    assert not too_low


def _blend(colour: str, under: str, alpha: float) -> str:
    """Return a colour laid over another at a given opacity."""
    channels = (
        round(
            int(colour[index : index + 2], 16) * alpha
            + int(under[index : index + 2], 16) * (1 - alpha)
        )
        for index in (1, 3, 5)
    )
    return "#" + "".join(f"{channel:02x}" for channel in channels)


def _stack(under: str, layers: list[tuple[str, float]]) -> str:
    """Return the colour see-through layers make, laid over another, bottom first.

    Rounded once, at the end: the exact blend. Rounding after every layer
    drifts, with four faint white layers enough to let text through that
    misses AA on the spot where they all meet.
    """
    channels = [int(under[index : index + 2], 16) for index in (1, 3, 5)]
    for colour, alpha in layers:
        channels = [
            int(colour[index : index + 2], 16) * alpha + channel * (1 - alpha)
            for index, channel in zip((1, 3, 5), channels, strict=True)
        ]
    return "#" + "".join(f"{round(channel):02x}" for channel in channels)


@pytest.mark.parametrize(
    "theme",
    [
        *sorted(name for name in _SPOOK_THEMES if name.startswith("Spook")),
        "Home Assistant Dimmed 👻",
        "Home Assistant Midnight 👻",
        "Ayu 👻",
        "Birthday 👻",
        "Blueprint 👻",
        "Christmas 👻",
        "Cyberpunk 👻",
        "Diwali 👻",
        "Dracula 👻",
        "Easter 👻",
        "Everforest 👻",
        "Gruvbox 👻",
        "Halloween 👻",
        "Hanukkah 👻",
        "Kanagawa 👻",
        "King's Day 👻",
        "Lunar New Year 👻",
        "New Year's Eve 👻",
        "Night Owl 👻",
        "Nord 👻",
        "One Dark 👻",
        "Paper 👻",
        "Phosphor 👻",
        "Pride 👻",
        "Ramadan and Eid 👻",
        "Rosé Pine 👻",
        "Shades of Purple 👻",
        "Soft 👻",
        "Solarized 👻",
        "Synthwave 👻",
        "Tokyo Night 👻",
        "Valentine's Day 👻",
        "Wedding 👻",
    ],
)
def test_code_reads_on_the_active_line(theme: str) -> None:
    """In dark mode, code reads at level AA on the line the cursor is on.

    The editor marks that line with the secondary text colour at a tenth of
    its strength, over the card: a shade lighter than the card itself, and
    enough to tip a code colour that only just made it on the card. The
    theme's own code colours, or Home Assistant's where it leaves them.
    """
    colours = _theme_colours(theme, "dark")
    active_line = _blend(
        colours.get("secondary-text-color", _FRONTEND_DARK_SECONDARY_TEXT),
        colours["card-background-color"],
        0.1,
    )
    too_low = [
        f"{name}: {ratio:.2f}"
        for name, default in _FRONTEND_DARK_CODE.items()
        if (ratio := _contrast(colours.get(name, default), active_line)) < _AA_TEXT
    ]
    assert not too_low


# Every colour of the code editor. The frontend spells one `string2`, next
# to `string-2`, and reads both.
_CODE_COLOURS = (*_FRONTEND_DARK_CODE, "codemirror-string2")


@pytest.mark.parametrize(
    "theme",
    [
        "Ayu 👻",
        "Birthday 👻",
        "Blueprint 👻",
        "Christmas 👻",
        "Cyberpunk 👻",
        "Diwali 👻",
        "Dracula 👻",
        "Easter 👻",
        "Everforest 👻",
        "Gruvbox 👻",
        "Halloween 👻",
        "Hanukkah 👻",
        "Kanagawa 👻",
        "King's Day 👻",
        "Lunar New Year 👻",
        "New Year's Eve 👻",
        "Night Owl 👻",
        "Nord 👻",
        "One Dark 👻",
        "Paper 👻",
        "Phosphor 👻",
        "Pride 👻",
        "Ramadan and Eid 👻",
        "Rosé Pine 👻",
        "Shades of Purple 👻",
        "Soft 👻",
        "Solarized 👻",
        "Synthwave 👻",
        "Tokyo Night 👻",
        "Valentine's Day 👻",
        "Wedding 👻",
    ],
)
@pytest.mark.parametrize("mode", ["light", "dark"])
def test_classics_set_every_code_colour(theme: str, mode: str) -> None:
    """A classic sets every code colour, in both modes, and each one reads.

    The frontend's own are made for white and for its own dark, not for the
    backgrounds of a classic: one left out falls back to a colour that can
    be too faint. Each reads at level AA on the card, and on the line the
    cursor is on.
    """
    mode = _shown_mode(theme, mode)
    colours = _theme_colours(theme, mode)
    assert not set(_CODE_COLOURS) - set(colours)

    active_line = _blend(
        colours["secondary-text-color"], colours["card-background-color"], 0.1
    )
    too_low = [
        f"{name} on {background}: {ratio:.2f}"
        for name in _CODE_COLOURS
        for background in (colours["card-background-color"], active_line)
        if (ratio := _contrast(colours[name], background)) < _AA_TEXT
    ]
    assert not too_low


# The themes with a primary and an accent colour of their own. The other
# Home Assistant looks keep Home Assistant's own, and promise nothing more.
_OWN_ACCENT = [
    *sorted(name for name in _SPOOK_THEMES if not name.startswith("Home Assistant")),
    "Home Assistant High Contrast 👻",
]


@pytest.mark.parametrize("theme", _OWN_ACCENT)
@pytest.mark.parametrize("mode", ["light", "dark"])
def test_text_reads_on_the_primary_and_accent(theme: str, mode: str) -> None:
    """Text on the primary and accent colour reads at level AA.

    Both carry text, like a button on the primary colour, or the count next
    to Settings in the sidebar on the accent. White, unless the theme picks
    a text colour of its own.
    """
    mode = _shown_mode(theme, mode)
    colours = _theme_colours(theme, mode)
    text = colours.get("text-primary-color", "#ffffff")
    too_low = [
        f"text on {fill}: {ratio:.2f}"
        for fill, foreground in (
            ("primary-color", text),
            ("accent-color", colours.get("text-accent-color", text)),
        )
        if (ratio := _contrast(foreground, colours[fill])) < _AA_TEXT
    ]
    assert not too_low


def _oklab(colour: str) -> tuple[float, float, float]:
    """Return a colour in OKLab, where distance is how different it looks."""
    red, green, blue = _linear(colour)
    long, medium, short = (
        cone ** (1 / 3)
        for cone in (
            0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue,
            0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue,
            0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue,
        )
    )
    return (
        0.2104542553 * long + 0.7936177850 * medium - 0.0040720468 * short,
        1.9779984951 * long - 2.4285922050 * medium + 0.4505937099 * short,
        0.0259040371 * long + 0.7827717662 * medium - 0.8086757660 * short,
    )


# Two colours at least this far apart in OKLab, times 100, are easy to tell
# apart. The Spook theme keeps warning and success over twice as far.
_TELL_APART = 10


@pytest.mark.parametrize(
    "theme",
    [
        "Ayu 👻",
        "Birthday 👻",
        "Blueprint 👻",
        "Christmas 👻",
        "Cyberpunk 👻",
        "Diwali 👻",
        "Dracula 👻",
        "Easter 👻",
        "Everforest 👻",
        "Gruvbox 👻",
        "Halloween 👻",
        "Hanukkah 👻",
        "Kanagawa 👻",
        "King's Day 👻",
        "Lunar New Year 👻",
        "New Year's Eve 👻",
        "Night Owl 👻",
        "Nord 👻",
        "One Dark 👻",
        "Paper 👻",
        "Phosphor 👻",
        "Pride 👻",
        "Ramadan and Eid 👻",
        "Rosé Pine 👻",
        "Shades of Purple 👻",
        "Soft 👻",
        "Solarized 👻",
        "Synthwave 👻",
        "Tokyo Night 👻",
        "Valentine's Day 👻",
        "Wedding 👻",
    ],
)
@pytest.mark.parametrize("mode", ["light", "dark"])
def test_classics_keep_status_colours_apart(theme: str, mode: str) -> None:
    """Danger, warning and success of a classic do not look alike.

    Made readable, the colours of a classic can drift together: lightened
    for dark mode, an orange becomes its red; darkened for light mode, a
    green becomes its yellow. Each pair stays clearly apart.
    """
    mode = _shown_mode(theme, mode)
    colours = _theme_colours(theme, mode)
    status = ("error-color", "warning-color", "success-color")
    too_close = [
        f"{first} and {second}: {distance:.1f}"
        for index, first in enumerate(status)
        for second in status[index + 1 :]
        if (
            distance := 100 * math.dist(_oklab(colours[first]), _oklab(colours[second]))
        )
        < _TELL_APART
    ]
    assert not too_close


_GRADIENT_HEX = re.compile(r"#[0-9a-fA-F]{6}\b")
_GRADIENT_RGBA = re.compile(r"rgba\((\d+), (\d+), (\d+), ([\d.]+)\)")


# Steps along a gradient, and through the strength of a layer, at which to
# look: enough to catch the browser's blend between two stops dipping
# below both, which it can, as it blends the stored values, not the light.
_GRADIENT_STEPS = 20


def _background_images(background: str) -> list[str]:
    """Return the images of a CSS background, first, the one on top, first."""
    images, depth, start = [], 0, 0
    for index, character in enumerate(background):
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
        elif character == "," and depth == 0:
            images.append(background[start:index])
            start = index + 1
    images.append(background[start:])
    return images


def _spots_under_gradient(background: str) -> list[str]:
    """Return the colours a gradient can show under the text on the page.

    The solid stops and the blends between them, every step of the way.
    Each of those bare, where the see-through layers have faded out; under
    each layer on its own, and every blend between two of them, at every
    strength up to its own; and where the images of the background meet,
    one see-through colour of each, at full strength, stacked the way CSS
    paints them. Text that reads on all of these reads on the whole page.
    """
    layers = [
        (f"#{int(red):02x}{int(green):02x}{int(blue):02x}", float(alpha))
        for red, green, blue, alpha in _GRADIENT_RGBA.findall(background)
    ]
    stops = _GRADIENT_HEX.findall(background)
    fractions = [step / _GRADIENT_STEPS for step in range(_GRADIENT_STEPS + 1)]
    # Between two see-through stops, the browser blends them into each
    # other too: a layer of its own at every step of the way.
    own_layers = [*layers]
    layers.extend(
        (
            _blend(second, first, fraction),
            first_alpha + (second_alpha - first_alpha) * fraction,
        )
        for (first, first_alpha), (second, second_alpha) in itertools.pairwise(
            own_layers
        )
        for fraction in fractions[1:-1]
    )
    bases = [*stops]
    for first, second in itertools.pairwise(stops):
        bases.extend(_blend(second, first, fraction) for fraction in fractions)

    # Where the images meet, each shows one of its own see-through colours,
    # or none. Two stops of one gradient never stack on each other.
    per_image = [
        [None, *dict.fromkeys(_GRADIENT_RGBA.findall(image))]
        for image in _background_images(background)
    ]
    crossings = [
        [
            (f"#{int(red):02x}{int(green):02x}{int(blue):02x}", float(alpha))
            for red, green, blue, alpha in filter(None, choice)
        ]
        for choice in itertools.product(*per_image)
    ]

    spots = []
    for base in bases:
        spots.append(base)
        spots.extend(
            _blend(layer, base, alpha * fraction)
            for layer, alpha in layers
            for fraction in fractions
        )
        # CSS paints the first image on top: lay them down from the last.
        spots.extend(_stack(base, crossing[::-1]) for crossing in crossings)
    return spots


def test_gradient_spots_include_the_blends() -> None:
    """The colours between two stops are looked at, not only the stops.

    Halfway from black to white the browser shows a middle gray, and so
    does the list of spots the dashboard test checks text against.
    """
    spots = _spots_under_gradient("linear-gradient(180deg, #000000 0%, #ffffff 100%)")

    assert "#808080" in spots


def test_gradient_spots_stack_the_layers_without_drift() -> None:
    """Where every see-through layer meets, the spot is the exact blend.

    Four faint white lines crossing on blueprint blue make #315783.
    Rounding after every layer gave #305683, a shade darker, and let text
    through that missed AA there.
    """
    spots = _spots_under_gradient(
        "repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.05) 0 1px, transparent 1px 100px), "
        "repeating-linear-gradient(90deg, rgba(255, 255, 255, 0.05) 0 1px, transparent 1px 100px), "
        "repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.025) 0 1px, transparent 1px 20px), "
        "repeating-linear-gradient(90deg, rgba(255, 255, 255, 0.025) 0 1px, transparent 1px 20px), "
        "linear-gradient(180deg, #0f3b6f 0%, #0f3b6f 100%)"
    )

    assert "#315783" in spots
    assert "#305683" not in spots


def test_gradient_spots_stack_the_images_in_paint_order() -> None:
    """The first image of a background is painted on top of the next.

    Half red over half blue, on black, shows a red purple: #800040. The
    other way around, blue on top, it would be #400080.
    """
    spots = _spots_under_gradient(
        "linear-gradient(0deg, rgba(255, 0, 0, 0.5) 0%, rgba(255, 0, 0, 0.5) 100%), "
        "linear-gradient(0deg, rgba(0, 0, 255, 0.5) 0%, rgba(0, 0, 255, 0.5) 100%), "
        "linear-gradient(180deg, #000000 0%, #000000 100%)"
    )

    assert "#800040" in spots
    assert "#400080" not in spots


def test_gradient_spots_never_stack_two_stops_of_one_image() -> None:
    """Two stops of one gradient blend into each other, they never stack.

    Half red to half blue, on black: no spot is red over blue or blue over
    red, #800040 or #400080, as two images would make.
    """
    spots = _spots_under_gradient(
        "linear-gradient(0deg, rgba(255, 0, 0, 0.5) 0%, rgba(0, 0, 255, 0.5) 100%), "
        "linear-gradient(180deg, #000000 0%, #000000 100%)"
    )

    assert "#800000" in spots
    assert "#000080" in spots
    assert "#800040" not in spots
    assert "#400080" not in spots


def _page_text(colours: dict[str, str], mode: str) -> dict[str, str]:
    """Return the text that sits right on the page, the theme's own or not.

    Where a theme leaves one alone, Home Assistant's own, the way the
    frontend maps it in that mode.
    """
    if mode == "light":
        primary = colours.get(
            "ha-color-text-primary", _scale_step(colours, "neutral", "05")
        )
        secondary = colours.get(
            "ha-color-text-secondary", _scale_step(colours, "neutral", "40")
        )
        link_step = "40"
    else:
        primary = _FRONTEND_DARK_PRIMARY_TEXT
        secondary = _FRONTEND_DARK_SECONDARY_TEXT
        link_step = "60"
    return {
        "primary-text-color": colours.get("primary-text-color", primary),
        "secondary-text-color": colours.get("secondary-text-color", secondary),
        "primary-color": colours.get("primary-color", _FRONTEND_PRIMARY),
        "ha-color-text-link": colours.get(
            "ha-color-text-link", _scale_step(colours, "primary", link_step)
        ),
    }


_PICTURE = re.compile(
    rf"url\('{re.escape(THEME_PICTURES_URL)}/([^'?]+)\?v=[0-9a-f]{{12}}'\)"
)


def _pictures(background: str) -> list[Path]:
    """Return the pictures of Spook's own a background paints."""
    return [THEME_PICTURES_PATH / name for name in _PICTURE.findall(background)]


def _picture_colours(picture: Path) -> list[str]:
    """Return every colour a picture paints with.

    The pictures are drawn in solid colours only, so these are all the
    colours text on the page can end up on.
    """
    return _GRADIENT_HEX.findall(picture.read_text(encoding="utf-8"))


def _backgrounds() -> list[str]:
    """Return every background Spook's themes paint behind a dashboard."""
    return [
        background
        for config in load_themes().values()
        for settings in (config, *config.get("modes", {}).values())
        if (background := settings.get("lovelace-background"))
    ]


def test_backgrounds_name_pictures_that_exist() -> None:
    """A picture a theme names is there, under the URL Spook serves them on.

    Anything else in `url()` would be a picture from somewhere else, or one
    that is missing: either way, not one the contrast test has seen. Each
    carries its version, so a browser fetches it again when it changes.
    """
    for background in _backgrounds():
        assert background.count("url(") == len(_pictures(background))
        assert all(picture.is_file() for picture in _pictures(background))


@pytest.mark.parametrize(
    "picture", sorted(THEME_PICTURES_PATH.glob("*")), ids=lambda path: path.name
)
def test_pictures_are_solid(picture: Path) -> None:
    """A picture is an SVG in solid colours: none see-through, none named.

    That is what lets the contrast test read every colour in it straight
    from the file. A see-through or a named colour would slip past it.
    """
    content = picture.read_text(encoding="utf-8")

    assert picture.suffix == ".svg"
    assert "opacity" not in content
    assert "rgb" not in content
    assert not re.search(
        r"(fill|stroke|stop-color)=\"(?!#[0-9a-fA-F]{6}\"|none\")", content
    )


@pytest.mark.parametrize("theme", sorted(_SPOOK_THEMES))
@pytest.mark.parametrize("mode", ["light", "dark"])
def test_text_reads_over_the_dashboard_background(theme: str, mode: str) -> None:
    """Text on the page of a dashboard reads over the background behind it.

    A theme can paint a gradient behind the dashboard, like a glow or a
    sunset, or a picture, like a night with a full moon. Headings,
    secondary text and links sit right on it, so each reads at level AA on
    every spot of it: every spot of the gradients, and every colour in the
    pictures.
    """
    mode = _shown_mode(theme, mode)
    config = load_themes()[theme]
    background = {**config, **config["modes"][mode]}.get("lovelace-background", "")
    if "gradient" not in background and "url(" not in background:
        return

    spots = [
        *_spots_under_gradient(background),
        *(
            colour
            for picture in _pictures(background)
            for colour in _picture_colours(picture)
        ),
    ]
    text = _page_text(_theme_colours(theme, mode), mode)
    too_low = {
        f"{name} on {spot}: {ratio:.2f}"
        for spot in spots
        for name, colour in text.items()
        if (ratio := _contrast(colour, spot)) < _AA_TEXT
    }
    assert not too_low


async def test_themes_reach_browsers(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, tmp_path: Path
) -> None:
    """Set up, the theme is in the list browsers get, and can be picked."""
    await _async_setup_frontend(hass, tmp_path)
    fired = _count_themes_updated(hass)

    await async_setup_themes(hass)
    assert len(fired) == 1

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "frontend/get_themes"})
    response = await client.receive_json()
    assert response["success"]
    assert set(response["result"]["themes"]) == {"Midnight", *_SPOOK_THEMES}

    await _async_set_theme(hass, name="Spook 👻", name_dark="Spook 👻")
    assert _defaults(hass) == ("Spook 👻", "Spook 👻")


async def test_themes_back_after_a_reload(
    hass: HomeAssistant,
    tmp_path: Path,
    configuration_yaml: Callable[[str], None],
) -> None:
    """A theme reload drops the theme, and it is back without going in circles.

    One event from the reload, one from putting the theme back. A third would
    mean Spook answers its own event.
    """
    await _async_setup_frontend(hass, tmp_path)
    await async_setup_themes(hass)

    # A theme installed in the meantime, and found by the reload.
    configuration_yaml(_CONFIGURATION + '    Forest:\n      primary-color: "#004400"\n')
    fired = _count_themes_updated(hass)
    await _async_reload_themes(hass)

    assert set(hass.data[DATA_THEMES]) == {"Midnight", "Forest", *_SPOOK_THEMES}
    assert [event.event_type for event in fired] == [EVENT_THEMES_UPDATED] * 2


@pytest.mark.usefixtures("configuration_yaml")
async def test_default_back_after_a_reload(hass: HomeAssistant, tmp_path: Path) -> None:
    """A reload resets a default that is Spook's theme, and it is put back."""
    await _async_setup_frontend(hass, tmp_path)
    await async_setup_themes(hass)
    await _async_set_theme(hass, name="Spook 👻", name_dark="Spook 👻")

    await _async_reload_themes(hass)

    assert _defaults(hass) == ("Spook 👻", "Spook 👻")


@pytest.mark.usefixtures("configuration_yaml")
async def test_default_picked_since_stays(hass: HomeAssistant, tmp_path: Path) -> None:
    """A default somebody moved away from Spook's theme is not taken back."""
    await _async_setup_frontend(hass, tmp_path)
    await async_setup_themes(hass)
    await _async_set_theme(hass, name="Spook 👻", name_dark="Spook 👻")
    await _async_set_theme(hass, name="Midnight", name_dark="none")

    await _async_reload_themes(hass)

    assert _defaults(hass) == ("Midnight", None)


async def test_default_back_after_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> None:
    """The frontend drops a stored default it does not know yet, Spook puts it back."""
    hass_storage["frontend_theme"] = {
        "version": 1,
        "key": "frontend_theme",
        "data": {
            DATA_DEFAULT_THEME: "Spook 👻",
            DATA_DEFAULT_DARK_THEME: "Spook 👻",
        },
    }
    await _async_setup_frontend(hass, tmp_path)
    assert _defaults(hass) == ("default", None)

    await async_setup_themes(hass)

    assert _defaults(hass) == ("Spook 👻", "Spook 👻")


async def test_stored_default_of_another_theme_stays(
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> None:
    """A stored default that is not Spook's theme is left alone."""
    hass_storage["frontend_theme"] = {
        "version": 1,
        "key": "frontend_theme",
        "data": {DATA_DEFAULT_THEME: "Midnight", DATA_DEFAULT_DARK_THEME: None},
    }
    await _async_setup_frontend(hass, tmp_path)

    await async_setup_themes(hass)

    assert _defaults(hass) == ("Midnight", None)


async def test_own_theme_by_that_name_wins(hass: HomeAssistant, tmp_path: Path) -> None:
    """Somebody's own theme named Spook stays theirs, and stays on unload."""
    theirs = {"primary-color": "#ff00ff"}
    await _async_setup_frontend(hass, tmp_path, {"Spook 👻": theirs})

    stop = await async_setup_themes(hass)
    assert hass.data[DATA_THEMES]["Spook 👻"] == theirs

    stop()
    assert hass.data[DATA_THEMES]["Spook 👻"] == theirs


@pytest.mark.usefixtures("configuration_yaml")
async def test_unload(hass: HomeAssistant, tmp_path: Path) -> None:
    """Spook going takes the theme out, and a default on it with it.

    Left pointing at a theme that is gone, the frontend fails on the next
    default somebody picks. After the unload a reload no longer brings the
    theme back either.
    """
    await _async_setup_frontend(hass, tmp_path)
    stop = await async_setup_themes(hass)
    await _async_set_theme(hass, name="Spook 👻", name_dark="Spook 👻")

    fired = _count_themes_updated(hass)
    stop()

    assert not _SPOOK_THEMES & set(hass.data[DATA_THEMES])
    assert _defaults(hass) == ("default", None)
    assert len(fired) == 1

    await _async_set_theme(hass, name_dark="Midnight")
    assert _defaults(hass) == ("default", "Midnight")

    await _async_reload_themes(hass)
    assert not _SPOOK_THEMES & set(hass.data[DATA_THEMES])


async def test_loaded_again_brings_the_default_back(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Spook reloaded picks up the default it reset on its way out.

    The frontend stores a picked default after a minute. Past that, the
    stored one is still Spook's theme.
    """
    await _async_setup_frontend(hass, tmp_path)
    stop = await async_setup_themes(hass)
    await _async_set_theme(hass, name="Spook 👻")
    await hass.data["frontend_themes_store"].async_save(
        {DATA_DEFAULT_THEME: "Spook 👻", DATA_DEFAULT_DARK_THEME: None}
    )

    stop()
    assert _defaults(hass) == ("default", None)

    await async_setup_themes(hass)
    assert _defaults(hass) == ("Spook 👻", None)


async def test_unloaded_before_the_frontend_stored_the_pick(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    """Spook gone within the minute the frontend waits to store a pick.

    The save still to come reads the defaults the frontend holds when it
    runs, and those are reset by then. The pick has to be what is stored.
    """
    await _async_setup_frontend(hass, tmp_path)
    stop = await async_setup_themes(hass)
    await _async_set_theme(hass, name="Spook 👻", name_dark="Spook 👻")

    stop()
    assert _defaults(hass) == ("default", None)

    await async_setup_themes(hass)
    assert _defaults(hass) == ("Spook 👻", "Spook 👻")


@pytest.mark.parametrize(
    ("pick", "expected"),
    [
        ({"name": "none"}, ("default", "Spook 👻")),
        ({"name_dark": "none"}, ("Spook 👻", None)),
        ({"name": "none", "mode": "dark"}, ("Spook 👻", None)),
    ],
    ids=["light", "dark", "dark-the-older-way"],
)
async def test_default_picked_while_setting_up_stays(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    tmp_path: Path,
    pick: dict[str, str],
    expected: tuple[str, str | None],
) -> None:
    """A default picked while Spook reads the store is newer than the store.

    Even one of the frontend's own look, which is what it holds already. A
    pick names one mode, and the stored default of the other is put back.
    """
    hass_storage["frontend_theme"] = {
        "version": 1,
        "key": "frontend_theme",
        "data": {DATA_DEFAULT_THEME: "Spook 👻", DATA_DEFAULT_DARK_THEME: "Spook 👻"},
    }
    await _async_setup_frontend(hass, tmp_path)
    load_stored = spook_themes.async_load_stored_default_themes

    async def _async_load_while_somebody_picks(
        hass: HomeAssistant,
    ) -> tuple[str | None, str | None]:
        """Read the store, with a pick of the frontend's own look meanwhile."""
        stored = await load_stored(hass)
        await _async_set_theme(hass, **pick)
        return stored

    with patch.object(
        spook_themes,
        "async_load_stored_default_themes",
        _async_load_while_somebody_picks,
    ):
        await async_setup_themes(hass)

    assert _defaults(hass) == expected


async def test_without_a_frontend(hass: HomeAssistant) -> None:
    """No frontend, no list of themes, nothing to do and nothing to undo."""
    stop = await async_setup_themes(hass)
    stop()

    assert DATA_THEMES not in hass.data


def test_a_changed_picture_gets_a_new_url(tmp_path: Path) -> None:
    """A picture's URL changes with what is in it, and only then.

    Browsers keep a picture for a month. Without a new URL, an update of
    Spook that redraws a scene would show the old one until then.
    """
    (tmp_path / "night.yaml").write_text(
        f"""\
Night:
  lovelace-background: "url('{THEME_PICTURES_URL}/night.svg') center"
  modes:
    dark:
      lovelace-background: "url('{THEME_PICTURES_URL}/night.svg')"
""",
        encoding="utf-8",
    )
    picture = tmp_path / "night.svg"
    picture.write_text("<svg/>", encoding="utf-8")

    with (
        patch.object(spook_themes, "THEMES_PATH", tmp_path),
        patch.object(spook_themes, "THEME_PICTURES_PATH", tmp_path),
    ):
        first = load_themes()["Night"]
        again = load_themes()["Night"]
        picture.write_text("<svg><circle/></svg>", encoding="utf-8")
        changed = load_themes()["Night"]

    assert first == again
    assert first["lovelace-background"] != changed["lovelace-background"]
    assert (
        first["modes"]["dark"]["lovelace-background"]
        != (changed["modes"]["dark"]["lovelace-background"])
    )
    assert re.fullmatch(
        rf"url\('{re.escape(THEME_PICTURES_URL)}/night\.svg\?v=[0-9a-f]{{12}}'\) center",
        first["lovelace-background"],
    )


_DOCUMENTATION = Path(__file__).parents[2] / "documentation"
_SHOTS = _DOCUMENTATION / "screenshots" / "shots.spec.ts"
_SCREENSHOTS = _DOCUMENTATION / "public" / "images" / "screenshots" / "en"
_THEME_PAGES = _DOCUMENTATION / "content" / "11.themes"

# A shot of a theme on a dashboard, in `shots.spec.ts`. The screenshot tool
# makes one of the template editor next to it, named the same.
_DASHBOARD_SHOT = re.compile(
    r'name: "(theme-[a-z0-9-]+)-dashboard",\s*path: "[^"]+",\s*theme: "([^"]+)"'
)


@pytest.mark.parametrize("theme", sorted(_SPOOK_THEMES))
def test_theme_is_on_the_website(theme: str) -> None:
    """A theme has its screenshots and its page on the website.

    The screenshots are made by hand, with the screenshot tool, never in CI.
    This catches a theme that ships without them: a shot on a dashboard and
    in the template editor, in light and dark, shown on a page of the themes.
    """
    shots = {name: shot for shot, name in _DASHBOARD_SHOT.findall(_SHOTS.read_text())}
    assert theme in shots, f"{theme} has no shot in shots.spec.ts"

    pages = {
        page: page.read_text(encoding="utf-8") for page in _THEME_PAGES.glob("*.md")
    }
    for shot in (f"{shots[theme]}-dashboard", f"{shots[theme]}-template"):
        for mode in ("light", "dark"):
            assert any(
                (_SCREENSHOTS / mode / f"{shot}.{file_format}").is_file()
                for file_format in ("avif", "webp")
            ), f"{shot} has no {mode} screenshot"
        assert any(f'name="{shot}"' in text for text in pages.values()), (
            f"{shot} is on no page of the themes"
        )


_FACETS = _DOCUMENTATION / "shared" / "data" / "themes.json"
_GALLERY = _THEME_PAGES / "37.theme-gallery.md"
_GALLERY_CARD = re.compile(
    r':::theme-card\{name="(theme-[a-z0-9-]+)-dashboard"[^}]* to="([^"]+)"'
)


def _facets() -> dict[str, Any]:
    """Read what the website says each theme is, for the gallery filter."""
    return json.loads(_FACETS.read_text(encoding="utf-8"))


def _gallery() -> dict[str, tuple[str, str]]:
    """Every card in the gallery by its shot: the anchor of its section, its link."""
    cards: dict[str, tuple[str, str]] = {}
    section = ""
    for line in _GALLERY.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            section = re.sub(r"[^a-z0-9]+", "-", line[3:].lower()).strip("-")
        elif card := _GALLERY_CARD.match(line):
            cards[card[1]] = (section, card[2])
    return cards


def test_every_theme_has_its_facets_once() -> None:
    """The filter of the gallery knows every theme, once, and nothing else."""
    names = [entry["theme"] for entry in _facets()["themes"]]

    assert sorted(names) == sorted(set(names)), "a theme is in themes.json twice"
    assert set(names) == _SPOOK_THEMES


@pytest.mark.parametrize("theme", sorted(_SPOOK_THEMES))
def test_facets_match_the_theme(theme: str) -> None:
    """What the website says about a theme is what the theme is.

    The modes come from the theme itself: a theme that gets a light mode
    shows up under "Light and dark" only once the file says so. The kind
    and the colour are picked by hand, from the lists the filter has.
    """
    facets = _facets()
    entry = next(entry for entry in facets["themes"] if entry["theme"] == theme)
    shots = {name: shot for shot, name in _DASHBOARD_SHOT.findall(_SHOTS.read_text())}

    assert entry["shot"] == shots[theme]
    assert entry["modes"] == [
        mode for mode in ("light", "dark") if mode in load_themes()[theme]["modes"]
    ]
    assert entry["kind"] in facets["kinds"]
    assert entry["colour"] in facets["colours"]


@pytest.mark.parametrize("theme", sorted(_SPOOK_THEMES))
def test_swatches_match_the_theme(theme: str) -> None:
    """The swatch of a theme on the website has the colours the theme has.

    Its primary and the background of the page, per mode it has, the way
    Home Assistant ends up with them: the theme's own where it sets them,
    Home Assistant's own where it leaves them alone. A colour changed in
    the YAML has to change on the website too.
    """
    entry = next(entry for entry in _facets()["themes"] if entry["theme"] == theme)

    assert list(entry["swatches"]) == entry["modes"]
    for mode, swatch in entry["swatches"].items():
        colours = _theme_colours(theme, mode)
        assert swatch == {
            "primary": colours.get(
                "primary-color", _scale_step(colours, "primary", "40")
            ),
            "background": colours.get(
                "primary-background-color", _FRONTEND_PAGE_BACKGROUND[mode]
            ),
        }, f"the {mode} swatch of {theme} is not what its YAML says"


def test_gallery_cards_have_their_facets() -> None:
    """Every theme has a card in the gallery, filtered in the section it is in.

    The kinds are the anchors of the headings of the gallery, in their
    order: the filter labels its buttons with the words of those headings.
    The swatches link where the card does.
    """
    facets = _facets()
    entries = {entry["shot"]: entry for entry in facets["themes"]}
    cards = _gallery()

    assert facets["kinds"] == list(
        dict.fromkeys(section for section, _ in cards.values())
    )
    for shot, (section, page) in cards.items():
        assert shot in entries, f"{shot} is in the gallery, not in themes.json"
        assert entries[shot]["kind"] == section, f"{shot} is not in its section"
        assert entries[shot]["page"] == page, f"{shot} links to another page"
    assert set(entries) <= set(cards), "a theme in themes.json has no card"
