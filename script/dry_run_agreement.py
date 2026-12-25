"""Hold the dry run against real runs, for a corpus of configurations.

What the dry run says for sure must be what Home Assistant does. This
holds it to that: every automation and script in the corpus is walked, then
run for real in a house of its own, and the two are compared. See
`tests/dry_run/agreement.py` for how.

    uv run python script/dry_run_agreement.py [--docs PATH] [--programs N] [--show N]

The corpus: every automation and script written out in `tests/`, and, with
`--docs`, the ones in the code blocks of a checkout of the Home Assistant
documentation. A list of steps in there counts as a script. Then as many
programs of `tests/dry_run/programs.py` as `--programs` says: loops and
scripts in each other, the way nobody writes them.

It ends with where the dry run could not tell, by the kind of step.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
import importlib.util
import json
import logging
import multiprocessing
from pathlib import Path
import re
import sys
import tempfile
from typing import TYPE_CHECKING, Any, Final

import yaml

ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))

# A harness: it survives whatever a configuration throws, and says so.
# pylint: disable=wrong-import-position,wrong-import-order
# pylint: disable=broad-exception-caught,protected-access
from pytest_homeassistant.common import async_test_home_assistant  # noqa: E402
from tests.dry_run.agreement import Compared, async_compare  # noqa: E402
from tests.dry_run.programs import program  # noqa: E402

if TYPE_CHECKING:
    from collections.abc import Iterator

_FENCE: Final = re.compile(r"^```(\w*)[^\n]*\n(.*?)^```", re.DOTALL | re.MULTILINE)
_RAW_MARKER: Final = re.compile(r"\{%-?\s*(?:end)?raw\s*-?%\}")

# What makes a dict a step of a sequence.
_STEP_KEYS: Final = frozenset(
    {
        "action",
        "choose",
        "condition",
        "delay",
        "device_id",
        "event",
        "if",
        "parallel",
        "repeat",
        "scene",
        "sequence",
        "service",
        "set_conversation_response",
        "stop",
        "variables",
        "wait_for_trigger",
        "wait_template",
    }
)
_TRIGGER_KEYS: Final = frozenset({"platform", "trigger", "triggers"})

# How many configurations one process takes before a fresh one goes on.
_IN_ONE_PROCESS: Final = 25


@dataclass(frozen=True, slots=True)
class Written:
    """An automation or script found in the corpus."""

    source: str
    kind: str
    config: dict[str, Any]
    #: The scripts it calls, by name, when those are written out with it.
    scripts: dict[str, dict[str, Any]] = field(default_factory=dict)


def main() -> int:
    """Hold the corpus against real runs, and report."""
    arguments = argparse.ArgumentParser(description=__doc__)
    arguments.add_argument("--docs", type=Path, help="a home-assistant.io checkout")
    arguments.add_argument("--programs", type=int, default=1000, help="how many")
    arguments.add_argument("--show", type=int, default=20, help="show N failures")
    options = arguments.parse_args()

    corpus = written_in_tests()
    if options.docs:
        there = {_digest(written) for written in corpus}
        corpus += [
            written
            for written in written_in_docs(options.docs)
            if _digest(written) not in there
        ]

    corpus += [Written("programs", *program(seed)) for seed in range(options.programs)]

    batches = [
        corpus[start : start + _IN_ONE_PROCESS]
        for start in range(0, len(corpus), _IN_ONE_PROCESS)
    ]
    # A house that did not stop well must not spoil the ones after it.
    with ProcessPoolExecutor(
        mp_context=multiprocessing.get_context("spawn"), max_tasks_per_child=1
    ) as pool:
        found = [compared for batch in pool.map(_hold, batches) for compared in batch]

    return _report(corpus, found, options.show)


def _hold(batch: list[Written]) -> list[Compared]:
    """Hold one batch against real runs."""
    logging.disable(logging.CRITICAL)
    return asyncio.run(_async_hold(batch))


async def _async_hold(batch: list[Written]) -> list[Compared]:
    """Hold each against a real run, in a house of its own."""
    found = []
    for written in batch:
        # A house can still be writing when it stops.
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as config_dir:
            async with async_test_home_assistant(config_dir=config_dir) as hass:
                try:
                    compared = await async_compare(
                        hass, written.kind, written.config, written.scripts
                    )
                except Exception as err:  # noqa: BLE001
                    compared = Compared("CRASHED", wrong=[repr(err)])
                await hass.async_stop(force=True)
        found.append(compared)
    return found


def _report(corpus: list[Written], found: list[Compared], show: int) -> int:
    """Say how they ended, where the walk stopped, and what was wrong."""
    sources = Counter((written.source, written.kind) for written in corpus)
    for (source, kind), count in sorted(sources.items()):
        _say(f"{count:5}  {kind} in the {source}")

    for source in dict.fromkeys(written.source for written in corpus):
        _report_ends(
            source,
            [
                compared
                for written, compared in zip(corpus, found, strict=True)
                if written.source == source
            ],
        )

    failures = [
        (written, compared)
        for written, compared in zip(corpus, found, strict=True)
        if compared.wrong
    ]
    for written, compared in failures[:show]:
        _say(f"\nFAILED, a {written.kind} in the {written.source}")
        _say(json.dumps(written.config))
        if written.scripts:
            _say(json.dumps(written.scripts))
        for wrong in compared.wrong:
            _say(f"  {wrong}")
    _say(f"\n{len(failures)} failures out of {len(corpus)}")
    return 1 if failures else 0


def _report_ends(source: str, found: list[Compared]) -> None:
    """Say how the walks of one source ended, and where they could not tell."""
    _say(f"\nHow the walk ended, in the {source}")
    for how, count in Counter(compared.ended for compared in found).most_common():
        _say(f"{count:5}  {how}")

    _say("Where it could not tell, by the kind of step, and why")
    stuck = Counter(
        (str(compared.stuck_on), str(compared.why))
        for compared in found
        if compared.ended == "cannot_tell"
    )
    for (kind, because), count in stuck.most_common():
        _say(f"{count:5}  {kind}: {because}")


def _say(line: str) -> None:
    """Write one line of the report."""
    sys.stdout.write(f"{line}\n")


# Finding the automations and scripts.


def written_in_tests() -> list[Written]:
    """Return every automation and script written out whole in Spook's tests."""
    differential = _reader_differential()
    values: list[Any] = []
    for path in sorted((ROOT / "tests").rglob("*.py")):
        values += differential._written_out_in_python(path)  # noqa: SLF001
    for path in sorted([*(ROOT / "tests").rglob("*.yaml")]):
        values += differential._written_in_yaml(path)  # noqa: SLF001
    return _each_once(
        "tests", (found for value in values for found in _found_in(value))
    )


def written_in_docs(checkout: Path) -> list[Written]:
    """Return the ones in the code blocks of the documentation."""
    loader = _reader_differential()._TagsAsText  # noqa: SLF001
    found: list[tuple[str, dict[str, Any]]] = []
    for block in code_blocks(checkout):
        try:
            documents = list(yaml.load_all(block, loader))
        except yaml.YAMLError:
            continue
        for document in documents:
            found += list(_found_in(document)) or list(_steps_of(document))
    return _each_once("documentation", found)


def code_blocks(checkout: Path) -> Iterator[str]:
    """Yield the YAML in the code blocks of the documentation."""
    for path in sorted((checkout / "source").rglob("*.markdown")):
        for language, fenced in _FENCE.findall(path.read_text(encoding="utf-8")):
            if language in {"yaml", ""}:
                # The documentation wraps its templates in `{% raw %}` for Jekyll.
                yield _RAW_MARKER.sub("", fenced)


def _reader_differential() -> Any:
    """Return the script that knows how to read what is written in the tests."""
    spec = importlib.util.spec_from_file_location(
        "reader_differential", ROOT / "script" / "reader_differential.py"
    )
    assert spec  # noqa: S101
    assert spec.loader  # noqa: S101
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _found_in(value: Any) -> Iterator[tuple[str, dict[str, Any]]]:
    """Return every automation and script in a value, however deep."""
    if isinstance(value, list):
        for part in value:
            yield from _found_in(part)
    if not isinstance(value, dict):
        return

    triggers = value.get("triggers", value.get("trigger"))
    if isinstance(triggers, (dict, list)) and {"action", "actions"} & value.keys():
        yield "automation", value
        return
    if isinstance(scripts := value.get("script"), dict):
        for script in scripts.values():
            if isinstance(script, dict) and "sequence" in script:
                yield "script", script
    for key, part in value.items():
        if key != "script":
            yield from _found_in(part)


def _steps_of(document: Any) -> Iterator[tuple[str, dict[str, Any]]]:
    """Return a script of the steps a code block shows on their own."""
    if isinstance(document, dict) and not _TRIGGER_KEYS & document.keys():
        steps = document.get("actions", document.get("sequence"))
        if isinstance(steps, (dict, list)) and steps:
            yield "script", {"sequence": steps}
        elif isinstance(document.get("action"), str):
            yield "script", {"sequence": [document]}
    elif (
        isinstance(document, list)
        and document
        and all(
            isinstance(step, dict)
            and _STEP_KEYS & step.keys()
            and not _TRIGGER_KEYS & step.keys()
            for step in document
        )
    ):
        yield "script", {"sequence": document}


def _each_once(source: str, found: Any) -> list[Written]:
    """Return the configurations found, each once, as JSON holds them."""
    once: dict[str, Written] = {}
    for kind, config in found:
        try:
            plain = json.loads(json.dumps(config, default=str))
        except TypeError, ValueError:
            # A key JSON has no way to write: Home Assistant does not either.
            continue
        written = Written(source, kind, plain)
        once.setdefault(_digest(written), written)
    return list(once.values())


def _digest(written: Written) -> str:
    """Return what tells one from another."""
    return json.dumps([written.kind, written.config], sort_keys=True)


if __name__ == "__main__":
    sys.exit(main())
