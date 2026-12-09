"""Format every template of a corpus, and render each before and after.

The formatter promises it never changes what a template renders. This
holds it to that: every template in the corpus is formatted, both are
rendered by Home Assistant's template engine, and the outputs compared,
whitespace and all. Formatting twice must give the same as once, too.

    uv run python script/formatter_differential.py [--docs PATH] [--show N]

The corpus: every template in `tests/` (Spook's own tests and the
real-world cases in `tests/corpus/`), and, with `--docs`, the templates
in the code blocks of a checkout of the Home Assistant documentation.

Every entity named in the corpus gets a state, so a template has
something to render. A template whose own output differs between two
renders (it reads the time, or a random number) is not compared.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import Counter
import importlib.util
import logging
from pathlib import Path
import random
import re
import sys
from typing import Any

import yaml

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))

# A harness: it reaches into the formatter and the renderer on purpose,
# and survives whatever a template throws.
# pylint: disable=wrong-import-position,wrong-import-order
# pylint: disable=broad-exception-caught,protected-access
from custom_components.spook.templates import formatting  # noqa: E402
from pytest_homeassistant.common import async_test_home_assistant  # noqa: E402

from homeassistant.helpers.template import Template  # noqa: E402
from homeassistant.helpers.template.context import render_with_context  # noqa: E402

_FENCE = re.compile(r"^```(\w*)[^\n]*\n(.*?)^```", re.DOTALL | re.MULTILINE)
_RAW_MARKER = re.compile(r"\{%-?\s*(?:end)?raw\s*-?%\}")
_ENTITY = re.compile(
    r"\b((?:sensor|binary_sensor|light|switch|input_boolean|input_number|"
    r"input_select|input_text|input_datetime|climate|cover|person|sun|"
    r"device_tracker|media_player|weather|zone|lock|fan|counter|timer|"
    r"automation|script|number|select|vacuum|alarm_control_panel|"
    r"water_heater|humidifier|calendar|todo|event|button|update)\.[a-z0-9_]+)\b"
)
_ON_OFF = {"binary_sensor", "light", "switch", "input_boolean", "fan", "automation"}


def main() -> int:
    """Run the corpus through the formatter and the renderer."""
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument("--docs", type=Path, help="a home-assistant.io checkout")
    arguments.add_argument("--show", type=int, default=0, help="show N formatted")
    options = arguments.parse_args()

    corpus = dict.fromkeys(_from_tests(), "tests")
    if options.docs:
        for text in _from_docs(options.docs):
            corpus.setdefault(text, "docs")

    logging.disable(logging.CRITICAL)
    return asyncio.run(_compare(corpus, options.show))


def _from_tests() -> list[str]:
    """Return every template written in Spook's tests."""
    spec = importlib.util.spec_from_file_location(
        "reader_differential", ROOT / "script" / "reader_differential.py"
    )
    assert spec  # noqa: S101
    assert spec.loader  # noqa: S101
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.collect_corpus(ROOT / "tests")["templates"]


def _from_docs(checkout: Path) -> list[str]:
    """Return every template in the code blocks of the documentation."""
    templates: set[str] = set()
    for path in sorted((checkout / "source").rglob("*.markdown")):
        for language, fenced in _FENCE.findall(path.read_text(encoding="utf-8")):
            # The documentation wraps its templates in `{% raw %}` for Jekyll.
            block = _RAW_MARKER.sub("", fenced)
            if language in {"yaml", ""}:
                try:
                    documents = list(yaml.safe_load_all(block))
                except yaml.YAMLError:
                    documents = [block] if language == "" else []
                templates.update(
                    text for text in _strings_in(documents) if _is_template(text)
                )
            elif language in {"jinja", "text", "jinja2"} and _is_template(block):
                templates.add(block)
    return sorted(templates)


def _strings_in(value: Any) -> list[str]:
    """Return every string in a value, however deep."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [text for item in value.values() for text in _strings_in(item)]
    if isinstance(value, list):
        return [text for item in value for text in _strings_in(item)]
    return []


def _is_template(text: str) -> bool:
    """Return whether a string holds a template."""
    return "{{" in text or "{%" in text


async def _compare(corpus: dict[str, str], show: int) -> int:  # noqa: C901
    """Format and render the corpus, and report."""
    counts: Counter[str] = Counter()
    by_source: Counter[tuple[str, str]] = Counter()
    failures: list[str] = []
    shown = 0

    async with async_test_home_assistant() as hass:
        _give_states(hass, corpus)

        for text, source in corpus.items():
            outcome, formatted = _classify(text)
            counts[outcome] += 1
            by_source[source, outcome] += 1

            if outcome.startswith("CRASHED"):
                failures.append(f"{outcome}\n{text!r}")

            if formatting.format_template(formatted) != formatted:
                failures.append(f"NOT IDEMPOTENT\n{text!r}\n{formatted!r}")

            if formatted == text:
                continue

            if shown < show:
                shown += 1
                print(f"--- {source}\n{text}\n+++\n{formatted}\n")  # noqa: T201

            before = _render(hass, text)
            if before != _render(hass, text):
                counts["renders differ by themselves"] += 1
                continue
            counts["rendered and compared"] += 1
            if before.startswith("ERROR"):
                counts["rendered and compared: an error both times"] += 1
            if before != _render(hass, formatted):
                failures.append(f"RENDERS DIFFERENTLY\n{text!r}\n{formatted!r}")

        await hass.async_stop(force=True)

    print(f"{len(corpus)} templates.")  # noqa: T201
    for (source, outcome), count in sorted(by_source.items()):
        print(f"  {source}: {outcome}: {count}")  # noqa: T201
    for outcome, count in sorted(counts.items()):
        print(f"{outcome}: {count}")  # noqa: T201
    print(f"Failures: {len(failures)}")  # noqa: T201
    for failure in failures:
        print(failure)  # noqa: T201
    return 1 if failures else 0


def _classify(text: str) -> tuple[str, str]:
    """Return what the formatter did with a template, and its result."""
    try:
        formatting._environment().parse(text)  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return "left alone: does not parse", text

    try:
        attempt = formatting._format(text)  # noqa: SLF001
    except formatting._Unsure:  # noqa: SLF001
        return "left alone: not sure", text
    except Exception as error:  # noqa: BLE001
        # The formatter leaves it alone too, but a crash is a bug to see.
        return f"CRASHED {type(error).__name__}: {error}", text

    if attempt == text:
        return "already in house style", text
    if not formatting.renders_the_same(text, attempt):
        return "left alone: the check refused it", text
    return "formatted", formatting.format_template(text)


def _render(hass: Any, text: str) -> str:
    """Return what a template renders, unstripped, or the error it raises."""
    random.seed(0)
    template = Template(text, hass)
    # Home Assistant strips a template and its output; this compares
    # without, so the whitespace at either end counts too.
    template.template = text
    try:
        compiled = template._ensure_compiled()  # noqa: SLF001
        return "OK " + render_with_context(text, compiled)
    except Exception as error:  # noqa: BLE001
        # The message quotes the template; what it says about it counts.
        message = str(error).replace(text, "<template>")
        return f"ERROR {type(error).__name__}: {message}"


def _give_states(hass: Any, corpus: dict[str, str]) -> None:
    """Give every entity the corpus names a state to render."""
    named = {found for text in corpus for found in _ENTITY.findall(text)}
    for entity_id in sorted(named):
        if entity_id.endswith("_") or "__" in entity_id:
            continue
        domain = entity_id.split(".")[0]
        state = "on" if domain in _ON_OFF else "21.5"
        hass.states.async_set(
            entity_id,
            "home" if domain in {"person", "device_tracker"} else state,
            {"friendly_name": entity_id, "brightness": 128, "temperature": 20.5},
        )


if __name__ == "__main__":
    sys.exit(main())
