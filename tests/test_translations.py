"""Tests for translation files."""

from __future__ import annotations

import json
import re
import string
from pathlib import Path
from typing import Any

from homeassistant.generated.languages import LANGUAGES

from tests.documentation_helpers import REFERRAL

COMPONENT_PATH = Path("custom_components/spook")
PLACEHOLDER_PATTERN = re.compile(r"\{[^{}]+\}")

# Languages translators picked up that Home Assistant does not offer. Their
# files are never loaded, and are kept for the day it does.
NOT_OFFERED_BY_HOME_ASSISTANT = {"be", "mt"}


def _translation_paths() -> list[Path]:
    """Return every directory in Spook that ships translations.

    Discovered rather than listed, so a new sub-integration is covered the
    moment it gets a translations directory.
    """
    return sorted(COMPONENT_PATH.glob("**/translations"))


def _walk_translation_strings(
    base: dict[str, Any],
    translation: dict[str, Any],
    path: str = "",
) -> list[str]:
    """Return translation strings naming a placeholder English does not."""
    mismatches: list[str] = []

    for key, base_value in base.items():
        key_path = f"{path}.{key}" if path else key

        if key not in translation:
            continue

        translation_value = translation[key]
        if isinstance(base_value, dict) and isinstance(translation_value, dict):
            mismatches.extend(
                _walk_translation_strings(base_value, translation_value, key_path)
            )
            continue

        if not isinstance(base_value, str) or not isinstance(translation_value, str):
            continue

        supplied = set(PLACEHOLDER_PATTERN.findall(base_value))
        used = set(PLACEHOLDER_PATTERN.findall(translation_value))
        if invented := used - supplied:
            mismatches.append(
                f"{key_path}: names {sorted(invented)}, "
                f"and only {sorted(supplied)} are supplied"
            )

    return mismatches


def _blank_strings(translation: dict[str, Any], path: str = "") -> list[str]:
    """Return the paths of every string in the file that has no content."""
    blanks: list[str] = []

    for key, value in translation.items():
        key_path = f"{path}.{key}" if path else key

        if isinstance(value, dict):
            blanks.extend(_blank_strings(value, key_path))
            continue

        if isinstance(value, str) and not value.strip():
            blanks.append(key_path)

    return blanks


def _strings(translation: dict[str, Any], path: str = "") -> list[tuple[str, str]]:
    """Return every string in the file, with its path."""
    found: list[tuple[str, str]] = []

    for key, value in translation.items():
        key_path = f"{path}.{key}" if path else key

        if isinstance(value, dict):
            found.extend(_strings(value, key_path))
        elif isinstance(value, str):
            found.append((key_path, value))

    return found


def test_every_string_survives_home_assistant_reading_it() -> None:
    """Test Home Assistant can read every string, so none is dropped.

    Home Assistant reads each string with Python's `string.Formatter`, and
    drops one it cannot read, with nothing but an error in its log. Nested
    braces are what it cannot read, like an ICU plural: `{count, plural,
    one {# device} other {# devices}}`. The frontend could show that one,
    but it never gets there. So a count goes after a label, `Devices:
    {count}`, in every language.
    """
    unreadable = []

    for translations_path in _translation_paths():
        for translation_file in sorted(translations_path.glob("*.json")):
            translation = json.loads(translation_file.read_text(encoding="utf-8"))
            for key, value in _strings(translation):
                try:
                    list(string.Formatter().parse(value))
                except ValueError:
                    unreadable.append(f"{translation_file}: {key}")

    assert not unreadable, "\n".join(unreadable)


def test_no_translation_names_a_placeholder_nobody_supplies() -> None:
    """Test no translation interpolates something the code does not hand over.

    A placeholder is filled from what the repair passes as
    `translation_placeholders`, and that is written against the English
    string. A translation naming anything else renders the braces to the
    person reading the repair, and nothing fails or logs to say so.

    Deliberately one-way. English is edited here and the other languages
    follow through Weblate afterwards, so a translation carrying fewer
    placeholders than English is one that has not caught up yet. It reads
    perfectly well with a detail missing, and demanding they match would
    mean no English string could ever gain a placeholder.
    """
    mismatches = []

    for translations_path in _translation_paths():
        english = json.loads(
            (translations_path / "en.json").read_text(encoding="utf-8")
        )

        for translation_file in sorted(translations_path.glob("*.json")):
            if translation_file.name == "en.json":
                continue

            translation = json.loads(translation_file.read_text(encoding="utf-8"))
            mismatches.extend(
                f"{translation_file}: {mismatch}"
                for mismatch in _walk_translation_strings(english, translation)
            )

    assert not mismatches, "\n".join(mismatches)


def test_translations_hold_no_blank_strings() -> None:
    """Test no translation file carries a string without content.

    Home Assistant loads English first and then overlays the requested
    language with a plain dictionary update. An empty string is a value, not
    a missing key, so it wins: the label renders blank instead of falling
    back to English. A string nobody has translated yet belongs out of the
    file, not in it as "".
    """
    blanks = [
        f"{translation_file}: {key}"
        for translations_path in _translation_paths()
        for translation_file in sorted(translations_path.glob("*.json"))
        for key in _blank_strings(
            json.loads(translation_file.read_text(encoding="utf-8"))
        )
    ]

    assert not blanks, f"{len(blanks)} blank strings found:\n" + "\n".join(blanks)


def test_every_translation_file_is_named_after_a_language_that_is_loaded() -> None:
    """Test no translation is left out over how its file is called.

    Home Assistant loads `<language>.json`, with the language written the way
    it knows it: `pt-BR`, not `pt_BR`, and `nb`, not `nb_NO`. A file called
    anything else is not an error to anybody. It is just never read, and the
    people speaking that language get English. The helpers had nineteen of
    those, from the names the translation platform gave new languages.
    """
    never_loaded = sorted(
        str(file)
        for path in _translation_paths()
        for file in path.glob("*.json")
        if file.stem not in LANGUAGES | NOT_OFFERED_BY_HOME_ASSISTANT
    )

    assert not never_loaded


def test_welcome_links_to_usage() -> None:
    """Older translations append the usage path to the untagged site address."""
    for path in (COMPONENT_PATH / "translations").glob("*.json"):
        welcome = (
            json.loads(path.read_text(encoding="utf-8"))
            .get("config", {})
            .get("create_entry", {})
            .get("welcome")
        )
        if not welcome:
            continue
        rendered = welcome.format(
            documentation_url="https://spook.boo", referral=REFERRAL
        )
        assert "(https://spook.boo/usage" in rendered, path
        if path.stem == "en":
            assert f"(https://spook.boo/usage{REFERRAL})" in rendered
