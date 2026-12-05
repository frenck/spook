"""Compare what Spook's template readers say on two versions of Spook.

The repairs, the checks and X-ray all lean on the readers in
`template_reading.py`, and X-ray on its doubt in `template_doubt.py` too.
A change meant for one of them can change what the others are told, and
their own tests do not always notice. So this reads every template and
every configuration the tests hold with both versions, asks every reader
about each of them, and lists every answer that differs.

    uv run python script/reader_differential.py BASE HEAD

BASE and HEAD are folders that each hold a `custom_components/spook`, like
a checkout of main next to this one. The templates and configurations come
from `tests/` (`--corpus` to read another folder).

A difference that is meant goes in `script/reader_differential_expected.jsonl`,
one per line, with the reason in the pull request. `--write-expected`
writes every difference found there. A line that matches no difference
any more fails too: once its pull request is merged, it has done its job.
"""

from __future__ import annotations

import argparse
import ast
import asyncio
from dataclasses import fields, is_dataclass
import hashlib
import importlib
import inspect
import json
import os
from pathlib import Path
import pickle
import subprocess
import sys
import tempfile
from types import ModuleType, SimpleNamespace
from typing import Any

import yaml

ROOT = Path(__file__).parents[1]
EXPECTED = ROOT / "script" / "reader_differential_expected.jsonl"

# Where X-ray's doubt lives, next to the readers.
DOUBT = "custom_components.spook.template_doubt"

# The kinds of registry thing a version knows, for one that does not say.
REGISTRY_KINDS = ("areas", "floors", "floors_or_areas", "labels")

# Readers of a template that do not end in `_in_template` or `_in_reading`.
OTHER_TEMPLATE_READERS = ("read_template", "whole_literal_lookups")

# Readers of a whole configuration that do not end in `_in_configuration`.
OTHER_CONFIGURATION_READERS = (
    "values_compared_as_text",
    "values_given_to_templates",
    "without_values_compared_as_text",
)

# How much of a template or configuration a message shows.
SHOWN = 300


def main() -> int:
    """Compare two versions, or read one of them (what a comparison runs)."""
    parser = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    commands = parser.add_subparsers(dest="command")

    compare = commands.add_parser("compare", help="compare two versions (the default)")
    compare.add_argument("base", type=Path, help="the version to compare with")
    compare.add_argument("head", type=Path, help="the version with the change")
    compare.add_argument("--corpus", type=Path, default=ROOT / "tests")
    compare.add_argument("--expected", type=Path, default=EXPECTED)
    compare.add_argument(
        "--write-expected",
        action="store_true",
        help="write every difference found to the expected file",
    )

    # Run once per version, in a process of its own: two versions of one
    # package do not fit in one process.
    read = commands.add_parser("read")
    read.add_argument("tree", type=Path)
    read.add_argument("work", type=Path)

    arguments = sys.argv[1:]
    if arguments and arguments[0] not in {"compare", "read", "-h", "--help"}:
        arguments = ["compare", *arguments]
    options = parser.parse_args(arguments)

    if options.command == "read":
        _read(options.tree, options.work)
        return 0
    if options.command != "compare":
        parser.print_help()
        return 2
    return _compare(options)


def _compare(options: argparse.Namespace) -> int:
    """Read the corpus with both versions, and say what differs."""
    corpus = collect_corpus(options.corpus)
    _say(
        f"Reading {len(corpus['templates'])} templates and "
        f"{len(corpus['configurations'])} configurations from {options.corpus}."
    )
    # A wrong path reads nothing, and nothing differs in nothing.
    if not corpus["templates"] and not corpus["configurations"]:
        _say(f"Nothing to compare: no template in {options.corpus}.")
        return 1

    with tempfile.TemporaryDirectory() as work_folder:
        work = Path(work_folder)
        # Pickled, not JSON: a key `1` or `None` stays what it is.
        (work / "corpus.pickle").write_bytes(pickle.dumps(corpus))

        # The base says which readers and which fields there are: a reader or
        # a field the change adds has nothing to be compared with.
        _run_read(options.base, work)
        base = json.loads((work / "answers.json").read_text(encoding="utf-8"))
        (work / "shape.json").write_text(json.dumps(base["shape"]), encoding="utf-8")
        _run_read(options.head, work)
        head = json.loads((work / "answers.json").read_text(encoding="utf-8"))

    differences = find_differences(base["answers"], head["answers"], corpus)
    _say(f"{len(base['answers'])} answers, {len(differences)} differ.")

    if options.write_expected:
        write_expected(options.expected, differences)
        _say(f"Wrote {len(differences)} lines to {options.expected}.")
        return 0

    unexpected, stale = match_expected(differences, read_expected(options.expected))
    for difference in unexpected:
        _say(describe_difference(difference))
    for line_number, line in stale:
        _say(describe_stale(options.expected, line_number, line))

    if unexpected:
        _say(
            f"\n{len(unexpected)} answers differ from the base. A bug: fix it. "
            f"Meant: add them to {_shown_path(options.expected)} "
            "(--write-expected writes them all), and say why in the pull request."
        )
    if stale:
        _say(
            f"\n{len(stale)} lines of {_shown_path(options.expected)} match no "
            "difference any more: remove them."
        )
    if unexpected or stale:
        return 1

    _say("Every answer is the same, or meant to differ.")
    return 0


def _say(text: str) -> None:
    """Write a line for whoever runs this."""
    sys.stdout.write(f"{text}\n")


def _run_read(tree: Path, work: Path) -> None:
    """Read the corpus with one version of Spook, in a process of its own.

    It runs in the work folder, so a path given relative to here would
    point somewhere else there.
    """
    tree = tree.resolve()
    environment = {
        **os.environ,
        "PYTHONPATH": str(tree),
        # Sets come out in another order on every run without it.
        "PYTHONHASHSEED": "0",
    }
    subprocess.run(  # noqa: S603 - this script, with the paths it was given
        [sys.executable, str(Path(__file__).resolve()), "read", str(tree), str(work)],
        check=True,
        cwd=work,
        env=environment,
    )


def _shown_path(path: Path) -> str:
    """Return a path the way a contributor would type it."""
    try:
        return str(path.resolve().relative_to(ROOT))
    except ValueError:
        return str(path)


# Finding the templates and configurations.


def collect_corpus(folder: Path) -> dict[str, list[Any]]:
    """Return every template and configuration written in the Python and YAML of a folder.

    A template is a string with `{{`, `{%` or `{#` in it. A configuration is a
    dict or list written out whole in Python, or a YAML file, with a
    template somewhere in it. Every template in a configuration is read on
    its own too.
    """
    values = [
        value
        for path in sorted(folder.rglob("*.py"))
        for value in _written_out_in_python(path)
    ]
    values += [
        document
        for path in sorted([*folder.rglob("*.yaml"), *folder.rglob("*.yml")])
        for document in _written_in_yaml(path)
    ]

    configurations = {
        digest(value): value
        for value in values
        if not isinstance(value, str) and _holds_a_template(value)
    }
    templates = {
        text for value in values for text in _strings_in(value) if _is_template(text)
    }
    return {
        "templates": sorted(templates),
        "configurations": [configurations[key] for key in sorted(configurations)],
    }


def _written_out_in_python(path: Path) -> list[Any]:
    """Return every string, dict and list written out whole in a Python file."""
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
    except SyntaxError, UnicodeDecodeError:
        return []

    values = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            values.append(node.value)
        elif isinstance(node, (ast.Dict, ast.List)):
            try:
                values.append(ast.literal_eval(node))
            except ValueError, TypeError, SyntaxError, MemoryError, RecursionError:
                # Not written out whole: it names a variable or calls something.
                continue
    return values


def _written_in_yaml(path: Path) -> list[Any]:
    """Return every document of a YAML file, or none when it cannot be read.

    A case of `tests/corpus/` is two: what it expects, then the
    configuration.
    """
    try:
        return list(yaml.load_all(path.read_text(encoding="utf-8"), _TagsAsText))
    except yaml.YAMLError, UnicodeDecodeError:
        return []


# The ancestors are PyYAML's, not ours.
# pylint: disable-next=too-many-ancestors
class _TagsAsText(yaml.SafeLoader):
    """Read `!input lamp` and other tags as the text they are written as."""


_TagsAsText.add_multi_constructor(
    "!", lambda _loader, tag, node: f"!{tag} {getattr(node, 'value', '')}"
)


def _is_template(text: str) -> bool:
    """Return whether a string holds a template, a comment on its own too (#1520)."""
    return "{{" in text or "{%" in text or "{#" in text


def _holds_a_template(value: Any) -> bool:
    """Return whether a value has a template anywhere in it."""
    return any(_is_template(text) for text in _strings_in(value))


def _strings_in(value: Any) -> list[str]:
    """Return every string in a value, keys too, however deep."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [
            text
            for item in value.items()
            for part in item
            for text in _strings_in(part)
        ]
    if isinstance(value, (list, tuple, set)):
        return [text for item in value for text in _strings_in(item)]
    return []


def digest(value: Any) -> str:
    """Return a short name for a template or configuration that stays the same."""
    return hashlib.sha256(repr(_ordered(value)).encode()).hexdigest()[:16]


def _ordered(value: Any) -> Any:
    """Return a value with every set in one order, whatever is in it.

    A mapping keeps its order: YAML keeps it, and a template sees it. Each
    holder says what it is: an empty mapping is no empty list.
    """
    if isinstance(value, dict):
        return (
            "dict",
            [(_ordered(key), _ordered(item)) for key, item in value.items()],
        )
    if isinstance(value, (set, frozenset)):
        return (
            type(value).__name__,
            sorted((_ordered(item) for item in value), key=repr),
        )
    if isinstance(value, (list, tuple)):
        return (type(value).__name__, [_ordered(item) for item in value])
    return value


# Reading with one version.


def _read(tree: Path, work: Path) -> None:
    """Ask every reader of one version about the corpus, and write the answers."""
    modules = _modules_of_this_version()
    readers = readers_of(*modules)

    # A Spook installed in the environment would win over the tree, and the
    # comparison would compare it with itself. So would a module linked in
    # from another version: every one of them comes from this tree.
    for module in modules:
        reading_from = Path(module.__file__ or "").resolve()
        if not reading_from.is_relative_to(tree.resolve()):
            sys.exit(f"Spook was imported from {reading_from}, not from {tree}.")

    # Written by the comparison that started this process.
    corpus = pickle.loads((work / "corpus.pickle").read_bytes())  # noqa: S301
    shape_file = work / "shape.json"
    shape = (
        json.loads(shape_file.read_text(encoding="utf-8"))
        if shape_file.exists()
        else shape_of(readers)
    )

    answers: dict[str, Any] = {}
    for reader in shape["template_readers"]:
        for template in corpus["templates"]:
            for kind in kinds(reader, shape):
                answer = ask(readers, reader, template, kind)
                answers[_key(reader, kind, template)] = plain(answer, shape["fields"])
    for reader in shape["configuration_readers"]:
        for configuration in corpus["configurations"]:
            for kind in kinds(reader, shape):
                answer = ask(readers, reader, configuration, kind)
                answers[_key(reader, kind, configuration)] = plain(
                    answer, shape["fields"]
                )

    (work / "answers.json").write_text(
        json.dumps({"shape": shape, "answers": answers}), encoding="utf-8"
    )


def _modules_of_this_version() -> list[ModuleType]:
    """Return the modules of the readers, of the version on PYTHONPATH.

    Imported here: the comparison itself never imports Spook. The doubt
    X-ray has lives in a module of its own; a version from before that
    split reads everything from `template_reading`.
    """
    from custom_components.spook import (  # noqa: PLC0415 # pylint: disable=import-outside-toplevel
        template_reading,
    )

    modules = [template_reading]
    try:
        modules.append(importlib.import_module(DOUBT))
    except ModuleNotFoundError as error:
        if error.name != DOUBT:
            raise
    return modules


def readers_of(*modules: ModuleType) -> SimpleNamespace:
    """Return the functions and classes of a version, from each of its modules.

    By name, wherever they live: a reader that moves to another module is
    the same reader. Only what a module defines itself, not what it imports
    from another. A name two modules both define is a move half done: which
    of the two answers would be chance, so it stops the comparison. Not a
    private function: nobody asks it, so each module may keep its own. A
    class always counts: answers are read by the name of theirs.
    """
    found: dict[str, Any] = {}
    for module in modules:
        for name, member in vars(module).items():
            is_reader = inspect.isfunction(member) and not name.startswith("_")
            if not (is_reader or inspect.isclass(member)):
                continue
            if member.__module__ != module.__name__:
                continue
            if name in found:
                message = (
                    f"{name} is in both {found[name].__module__} and "
                    f"{module.__name__}: finish the move."
                )
                raise ValueError(message)
            found[name] = member
    return SimpleNamespace(
        **found,
        REGISTRY_LOOKUPS=getattr(modules[0], "_REGISTRY_LOOKUPS", None),
    )


def shape_of(readers: SimpleNamespace) -> dict[str, Any]:
    """Return the readers a version has, and the fields of what they answer with."""
    names = sorted(
        name
        for name, function in vars(readers).items()
        if inspect.isfunction(function) and not name.startswith("_")
    )
    return {
        "template_readers": [
            name
            for name in names
            if name.endswith(("_in_template", "_in_reading"))
            or name in OTHER_TEMPLATE_READERS
        ],
        "configuration_readers": [
            name
            for name in names
            if name.endswith("_in_configuration") or name in OTHER_CONFIGURATION_READERS
        ],
        "fields": {
            name: [field.name for field in fields(kind)]
            for name, kind in vars(readers).items()
            if inspect.isclass(kind) and is_dataclass(kind)
        },
        # Every kind a registry lookup knows: one left out is never compared.
        "registry_kinds": sorted(readers.REGISTRY_LOOKUPS or REGISTRY_KINDS),
    }


def kinds(reader: str, shape: dict[str, Any]) -> tuple[str | None, ...]:
    """Return the kinds a reader is asked about: none, or each kind of registry thing."""
    if reader.startswith("registry_lookups_"):
        return tuple(shape["registry_kinds"])
    return (None,)


def _key(reader: str, kind: str | None, value: Any) -> str:
    """Return the name of one answer: the reader, and what it read."""
    return f"{reader_name(reader, kind)} {digest(value)}"


def reader_name(reader: str, kind: str | None) -> str:
    """Return a reader with the kind it is asked about."""
    return f"{reader}({kind})" if kind else reader


def ask(readers: SimpleNamespace, reader: str, value: Any, kind: str | None) -> Any:
    """Return what one reader says about a template or configuration.

    A reader that is gone, or fails, answers with that: a version where it
    fails differs from one where it does not.
    """
    function = getattr(readers, reader, None)
    if function is None:
        return "no such reader"

    # Asked the way it takes it, on either version: a reader called wrongly
    # fails the same on both, and is never compared at all.
    takes = inspect.signature(function).parameters
    try:
        if "reading" in takes:
            # A reader of what a template reads: asked about its reading.
            reading = readers.read_template(value, frozenset())
            answer = function(reading, *([kind] if kind is not None else []))
        elif kind is not None:
            answer = function(value, kind, frozenset())
        elif "shadowed" in takes:
            answer = function(value, frozenset())
        else:
            answer = function(value)
        if inspect.isawaitable(answer):
            answer = asyncio.run(answer)
    # A failure is an answer too.
    except Exception as error:  # noqa: BLE001 # pylint: disable=broad-exception-caught
        return f"fails: {type(error).__name__}"
    return answer


def plain(value: Any, known_fields: dict[str, list[str]]) -> Any:
    """Return an answer as plain JSON, the same every time for the same answer.

    Only the fields the base has are kept: a field a change adds has
    nothing to be compared with. A set is sorted, a mapping keeps its
    order: a template sees it. A mapping says it is one, or it would read
    as a list of pairs. So does a tuple: the readers open a list, and what
    a tuple holds goes unread.
    """
    if is_dataclass(value) and not isinstance(value, type):
        kept = known_fields.get(type(value).__name__)
        return {
            field.name: plain(getattr(value, field.name), known_fields)
            for field in fields(value)
            if kept is None or field.name in kept
        }
    if isinstance(value, (set, frozenset)):
        return sorted((plain(item, known_fields) for item in value), key=repr)
    if isinstance(value, (list, tuple)):
        items = [plain(item, known_fields) for item in value]
        return items if isinstance(value, list) else {"tuple": items}
    if isinstance(value, dict):
        return {
            "mapping": [
                [plain(key, known_fields), plain(item, known_fields)]
                for key, item in value.items()
            ]
        }
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return repr(value)


# Comparing, and what is meant.


def find_differences(
    base: dict[str, Any], head: dict[str, Any], corpus: dict[str, list[Any]]
) -> list[dict[str, Any]]:
    """Return every answer of the base that the head gives another way.

    Each with the reader, what it read (its digest, and written out for
    people), and both answers.
    """
    read: dict[str, Any] = {
        digest(value): value
        for value in (*corpus["templates"], *corpus["configurations"])
    }
    differences = []
    for key in sorted(base):
        if _same(head.get(key, "no answer"), base[key]):
            continue
        reader, _, value_digest = key.rpartition(" ")
        differences.append(
            {
                "reader": reader,
                "digest": value_digest,
                "read": _written_out(read[value_digest]),
                "base": base[key],
                "head": head.get(key),
            }
        )
    return differences


def _same(first: Any, second: Any) -> bool:
    """Return whether two answers are the same, to the type: true is no one."""
    return json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)


def read_expected(path: Path) -> list[tuple[int, dict[str, Any]]]:
    """Return the lines of the expected file, with their line number."""
    if not path.exists():
        return []
    return [
        (number, json.loads(line))
        for number, line in enumerate(
            path.read_text(encoding="utf-8").splitlines(), start=1
        )
        if line.strip()
    ]


def write_expected(path: Path, differences: list[dict[str, Any]]) -> None:
    """Write every difference to the expected file, one per line."""
    path.write_text(
        "".join(
            json.dumps(difference, sort_keys=True) + "\n" for difference in differences
        ),
        encoding="utf-8",
    )


def match_expected(
    differences: list[dict[str, Any]], expected: list[tuple[int, dict[str, Any]]]
) -> tuple[list[dict[str, Any]], list[tuple[int, dict[str, Any]]]]:
    """Return the differences nobody meant, and the lines that match none.

    A line matches when the reader, what it read and both answers are the
    same: a meant difference that changes again gets looked at again.
    What it read is matched by its digest, which is exact: the text is
    there for people.
    """
    meant = {_fingerprint(line) for _, line in expected}
    found = {_fingerprint(difference) for difference in differences}
    unexpected = [
        difference
        for difference in differences
        if _fingerprint(difference) not in meant
    ]
    stale = [
        (number, line) for number, line in expected if _fingerprint(line) not in found
    ]
    return unexpected, stale


def _fingerprint(difference: dict[str, Any]) -> str:
    """Return what makes a difference the same one."""
    return json.dumps(
        [difference.get(key) for key in ("reader", "digest", "base", "head")],
        sort_keys=True,
        default=str,
    )


def describe_difference(difference: dict[str, Any]) -> str:
    """Return one difference the way a contributor reads it."""
    base, head = difference["base"], difference["head"]
    # A whole reading differs in a field or two: show only those.
    if isinstance(base, dict) and isinstance(head, dict):
        # A field one side does not answer with at all differs too.
        changed = sorted(
            key
            for key in base.keys() | head.keys()
            if key not in base or key not in head or not _same(base[key], head[key])
        )
        base = {key: base[key] for key in changed if key in base}
        head = {key: head[key] for key in changed if key in head}
    return (
        f"\n{difference['reader']} answers another way for this:\n"
        f"    {_short(difference['read'])}\n"
        f"  base: {_short(base)}\n"
        f"  head: {_short(head)}"
    )


def describe_stale(path: Path, line_number: int, line: dict[str, Any]) -> str:
    """Return a line of the expected file that no difference matches any more."""
    return (
        f"\n{_shown_path(path)}:{line_number} matches no difference any more, "
        f"remove this line. It says {line.get('reader')} reads this one way on "
        "the base and another on the head:\n"
        f"    {_short(line.get('read'))}"
    )


def _written_out(value: Any) -> str:
    """Return a template as it is, and a configuration as Python writes it."""
    return value if isinstance(value, str) else repr(value)


def _short(value: Any) -> str:
    """Return a value on one line, cut off where it gets long."""
    text = (
        value
        if isinstance(value, str)
        else json.dumps(value, sort_keys=True, default=str)
    )
    text = " ".join(text.split())
    return text if len(text) <= SHOWN else f"{text[:SHOWN]}…"


if __name__ == "__main__":
    sys.exit(main())
