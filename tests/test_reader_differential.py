"""Tests for the comparison of what the template readers say on two versions.

On a handful of templates of its own, not on the whole of `tests/`: a
regression put back in a copy of the reader has to be found, the expected
file has to silence exactly what it lists, and a line that matches nothing
any more has to fail.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import ast
from dataclasses import fields
import importlib.util
import inspect
import json
from pathlib import Path
import re
import subprocess
import sys
from types import FunctionType, ModuleType
from typing import TYPE_CHECKING, Protocol

import pytest
import yaml

from custom_components.spook.dashboards import extraction as dashboard_extraction
from custom_components.spook.templates import doubt as template_doubt
from custom_components.spook.templates import reading as template_reading
from custom_components.spook.usage import finding as usage_finding

if TYPE_CHECKING:
    from types import SimpleNamespace

ROOT = Path(__file__).parents[1]

# The literal next to a rendered item of a loop is known all the same. The
# regression of #2663's fourth round forgot it as soon as a template was
# among the items.
KEEPS_THE_LITERALS = """\
    if isinstance(for_each, list):
        return tuple(for_each)
"""
FORGETS_THE_LITERALS = """\
    if isinstance(for_each, list) and not any(
        is_template_string(item) for item in for_each if isinstance(item, str)
    ):
        return tuple(for_each)
"""

CORPUS = """\
LOOP = {
    "repeat": {
        "for_each": ["light.kitchen", "{{ states('input_text.lamp') }}"],
        "sequence": [
            {"action": "light.turn_on", "target": {"entity_id": "{{ repeat.item }}"}}
        ],
    }
}
LOOP_OVER_LITERALS = {
    "repeat": {
        "for_each": ["light.kitchen", "light.hall"],
        "sequence": [
            {"action": "light.turn_on", "target": {"entity_id": "{{ repeat.item }}"}}
        ],
    }
}
TEMPLATE = "{{ states('sensor.outside') | float > 20 }}"
"""

# What the regression changes in that corpus: the loop with a template among
# its items loses the kitchen. Only that loop, and only that: in the entities
# it names, and in what it hands its templates.
DIFFERENCES = 2


# The modules the comparison reads. A version of its own holds a copy of
# each: a link leads back here, and the comparison refuses to read this
# checkout as another version.
COMPARED = (template_reading, template_doubt, dashboard_extraction, usage_finding)

# Where the doubt starts in its own module: what main held at the end of the
# readers' module, before it moved.
DOUBT_STARTS = "# Why part of what a configuration names"


def _readers(script: ModuleType) -> SimpleNamespace:
    """Return the readers of this checkout, from every one of their modules."""
    return script.readers_of(*COMPARED)


def _version(folder: Path, changed: dict[str, str | None] | None = None) -> Path:
    """Return a version of Spook, in a folder of its own.

    Everything but the compared modules is a link to this checkout. Those
    are copies at the path they have here, or the text `changed` hands for
    one, or left out where it hands `None`. `changed` names them flat, like
    `template_reading`, wherever they live.
    """
    changed = changed or {}
    unknown = set(changed) - set(FLAT_AND_PACKAGED)
    assert not unknown, f"{sorted(unknown)} name no compared module"
    copies = {
        Path(module.__file__ or ""): changed.get(
            _flat_name(module),
            Path(module.__file__ or "").read_text(encoding="utf-8"),
        )
        for module in COMPARED
    }
    _mirror(ROOT / "custom_components" / "spook", folder, copies)
    return folder


def _mirror(source: Path, version: Path, copies: dict[Path, str | None]) -> None:
    """Link what is in a folder of Spook into a version, but for the copies.

    A folder that holds a copy is made, not linked: a link would read the
    module of this checkout.
    """
    target = version / source.relative_to(ROOT)
    target.mkdir(parents=True, exist_ok=True)
    for entry in source.iterdir():
        if entry.name == "__pycache__":
            continue
        if entry in copies:
            if (text := copies[entry]) is not None:
                (target / entry.name).write_text(text, encoding="utf-8")
        elif any(entry in copy.parents for copy in copies):
            _mirror(entry, version, copies)
        else:
            (target / entry.name).symlink_to(entry)


# Each reader's module, flat and in its package. Named within Spook only:
# `script/move_modules.py rewrite` turns a whole old name into the new one,
# and this map has to keep both.
FLAT_AND_PACKAGED = {
    "template_reading": "templates.reading",
    "template_doubt": "templates.doubt",
    "dashboard_extraction": "dashboards.extraction",
    "usage_finding": "usage.finding",
}


def _flat_name(module: ModuleType) -> str:
    """Return the name a compared module has in Spook's flat layout."""
    name = module.__name__.removeprefix("custom_components.spook.")
    if name in FLAT_AND_PACKAGED:
        return name
    return next(
        flat for flat, packaged in FLAT_AND_PACKAGED.items() if packaged == name
    )


def _other_layout(folder: Path) -> Path:
    """Return a version of Spook with the readers laid out the other way.

    In their packages while this checkout has them flat, flat once it has
    them in packages. Moved by `script/move_modules.py`, the way the pull
    requests that move them do. Every module is a copy, so every folder
    that holds one is made, not linked: nothing is written in this
    checkout.
    """
    spook_name = "custom_components.spook"
    other_name = {
        f"{spook_name}.{one}": f"{spook_name}.{other}"
        for flat, packaged in FLAT_AND_PACKAGED.items()
        for one, other in ((flat, packaged), (packaged, flat))
    }
    moves = {module.__name__: other_name[module.__name__] for module in COMPARED}

    spook = ROOT / "custom_components" / "spook"
    copies: dict[Path, str | None] = {
        path: path.read_text(encoding="utf-8")
        for path in spook.rglob("*.py")
        if "__pycache__" not in path.parts
    }
    for old, new in moves.items():
        # Left out where it was, not linked from this checkout.
        source = ROOT.joinpath(*old.split(".")).with_suffix(".py")
        destination = ROOT.joinpath(*new.split(".")).with_suffix(".py")
        copies[destination], copies[source] = copies[source], None
        copies.setdefault(destination.parent / "__init__.py", '"""A package."""\n')
    _mirror(spook, folder, copies)

    for path, text in copies.items():
        written = folder / path.relative_to(ROOT)
        if written.exists() or text is None:
            continue
        written.parent.mkdir(parents=True, exist_ok=True)
        assert written.parent.resolve().is_relative_to(folder.resolve())
        written.write_text(text, encoding="utf-8")

    mover = _move_modules()
    mover.ROOT = folder
    mover.MOVES = moves
    mover.FOLDERS = {}
    # Its own copies, not what git knows of this checkout.
    # pylint: disable-next=protected-access
    mover._tracked_files = lambda: [  # noqa: SLF001
        folder / path.relative_to(ROOT)
        for path, text in copies.items()
        if text is not None
    ]
    _, problems = mover.rewrite()
    assert problems == []
    return folder


def _move_modules() -> ModuleType:
    """Return a copy of `script/move_modules.py` of its own, to point elsewhere."""
    name = "move_modules_for_a_version"
    spec = importlib.util.spec_from_file_location(
        name, ROOT / "script" / "move_modules.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up there while they are made.
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _script() -> ModuleType:
    """Return the comparison script, loaded the way it is run."""
    spec = importlib.util.spec_from_file_location(
        "reader_differential", ROOT / "script" / "reader_differential.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def script() -> ModuleType:
    """Return the comparison script."""
    return _script()


@pytest.fixture
def regression(tmp_path: Path) -> Path:
    """Return a version of Spook with the regression put back: only the reader differs."""
    reader = Path(template_reading.__file__).read_text(encoding="utf-8")
    assert reader.count(KEEPS_THE_LITERALS) == 1
    return _version(
        tmp_path / "regression",
        {"template_reading": reader.replace(KEEPS_THE_LITERALS, FORGETS_THE_LITERALS)},
    )


@pytest.fixture
def corpus(tmp_path: Path) -> Path:
    """Return a folder with a few templates and configurations."""
    folder = tmp_path / "corpus"
    folder.mkdir()
    (folder / "sample.py").write_text(CORPUS, encoding="utf-8")
    return folder


# A call is all it is.
# pylint: disable-next=too-few-public-methods
class Compare(Protocol):
    """Run a comparison, and return how it ends and what it says."""

    def __call__(self, *arguments: str | Path) -> tuple[int, str]:
        """Run a comparison with these arguments."""


@pytest.fixture
def compare(
    script: ModuleType,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> Compare:
    """Return a way to run a comparison, the way it runs from the command line.

    Against an empty expected file, unless one is handed: the lines of the
    checkout are for its own corpus, not for the corpus of a test.
    """
    nothing_expected = tmp_path / "nothing-expected.jsonl"
    nothing_expected.touch()

    def run(*arguments: str | Path) -> tuple[int, str]:
        if "--expected" not in arguments:
            arguments = (*arguments, "--expected", nothing_expected)
        monkeypatch.setattr(
            sys, "argv", ["reader_differential.py", *map(str, arguments)]
        )
        ended = script.main()
        return ended, capsys.readouterr().out

    return run


def test_a_regression_is_found_and_the_expected_file_silences_it(
    compare: Compare,
    regression: Path,
    corpus: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test the regression gives its differences, and the expected file exactly those.

    A line added to the expected file that matches no difference fails, and
    says which line to remove. The version with the regression is given
    relative to where it runs, the way CI gives the base.
    """
    expected = tmp_path / "expected.jsonl"
    monkeypatch.chdir(tmp_path)

    ended, said = compare(
        ROOT,
        regression.relative_to(tmp_path),
        "--corpus",
        corpus,
        "--expected",
        expected,
        "--write-expected",
    )

    assert ended == 0, said
    assert f"{DIFFERENCES} differ" in said
    lines = expected.read_text(encoding="utf-8").splitlines()
    assert len(lines) == DIFFERENCES
    meant = json.loads(lines[0])
    assert meant["reader"] == "async_entity_ids_in_configuration"
    assert meant["base"] == ["input_text.lamp", "light.kitchen"]
    assert meant["head"] == ["input_text.lamp"]

    # Meant once, the regression changed since: that line matches nothing.
    stale = meant | {"head": ["light.somewhere_else"]}
    with expected.open("a", encoding="utf-8") as file:
        file.write(json.dumps(stale) + "\n")

    ended, said = compare(ROOT, regression, "--corpus", corpus, "--expected", expected)

    assert ended == 1
    assert "answers another way" not in said
    assert f"expected.jsonl:{DIFFERENCES + 1} matches no difference any more" in said
    assert "remove this line" in said


def test_nothing_to_read_fails(compare: Compare, tmp_path: Path) -> None:
    """Test a corpus with nothing in it fails, and does not pass on nothing.

    A wrong path reads nothing, and nothing differs in nothing.
    """
    ended, said = compare(ROOT, ROOT, "--corpus", tmp_path / "nowhere")

    assert ended == 1
    assert "Nothing to compare" in said


def test_a_difference_says_where_and_what(script: ModuleType) -> None:
    """Test a difference names the reader, what it read and both answers, and nothing more.

    A whole reading shows only the fields that differ.
    """
    said = script.describe_difference(
        {
            "reader": "read_template",
            "digest": "0123456789abcdef",
            "read": "{{ states('light.kitchen') }}",
            "base": {"findings": ["light.kitchen"], "unread": None},
            "head": {"findings": [], "unread": None},
        }
    )

    assert said == (
        "\nread_template answers another way for this:\n"
        "    {{ states('light.kitchen') }}\n"
        '  base: {"findings": ["light.kitchen"]}\n'
        '  head: {"findings": []}'
    )


def test_the_corpus_keeps_what_a_key_is(script: ModuleType, tmp_path: Path) -> None:
    """Test a configuration with keys of different types is read and named.

    Variables can be keyed by a number and by nothing, side by side.
    """
    (tmp_path / "sample.py").write_text(
        'MIXED = {"variables": {1: "{{ one }}", None: "{{ none }}"}}\n',
        encoding="utf-8",
    )

    corpus = script.collect_corpus(tmp_path)

    assert {"variables": {1: "{{ one }}", None: "{{ none }}"}} in corpus[
        "configurations"
    ]
    assert corpus["templates"] == ["{{ none }}", "{{ one }}"]


def test_the_order_of_a_mapping_counts(script: ModuleType, tmp_path: Path) -> None:
    """Test two mappings that differ only in order are two, read and answered.

    YAML keeps the order, and a template sees it: `first` of a mapping is
    its first key. A set has no order, and is the same either way.
    """
    (tmp_path / "sample.py").write_text(
        'KITCHEN_FIRST = {"variables": {"lamps": {"light.kitchen": 1, '
        '"light.hall": 2}}, "value_template": "{{ states(lamps | first) }}"}\n'
        'HALL_FIRST = {"variables": {"lamps": {"light.hall": 2, '
        '"light.kitchen": 1}}, "value_template": "{{ states(lamps | first) }}"}\n',
        encoding="utf-8",
    )

    corpus = script.collect_corpus(tmp_path)

    assert [
        next(iter(configuration["variables"]["lamps"]))
        for configuration in corpus["configurations"]
    ] == ["light.hall", "light.kitchen"]
    assert script.plain({"b": 1, "a": 2}, {}) != script.plain({"a": 2, "b": 1}, {})
    assert script.plain({"b", "a"}, {}) == script.plain({"a", "b"}, {})


def test_every_reader_is_asked_the_way_it_takes_it(script: ModuleType) -> None:
    """Test no reader fails on how it is called.

    A reader called with the wrong arguments fails the same way on both
    versions, and so is never compared at all.
    """
    readers = _readers(script)
    shape = script.shape_of(readers)
    template = "{{ states('light.kitchen') }}"
    configuration = {
        "action": "light.turn_on",
        "target": {"entity_id": "{{ 'light.' ~ room }}"},
    }
    card = {"type": "markdown", "content": "{{ states('light.kitchen') }}"}

    wrongly_called = [
        script.reader_name(reader, kind)
        for asked, value in (
            (shape["template_readers"], template),
            (shape["configuration_readers"], configuration),
            (shape["dashboard_readers"], card),
        )
        for reader in asked
        for kind in script.kinds(reader, shape)
        if script.ask(readers, reader, value, kind) == "fails: TypeError"
    ]

    assert not wrongly_called


def test_a_case_of_the_corpus_is_read(script: ModuleType, tmp_path: Path) -> None:
    """Test every document of a YAML file is read.

    A case of `tests/corpus/` is two: what it expects, then the
    configuration.
    """
    (tmp_path / "case.yaml").write_text(
        "note: A lamp in a loop.\n"
        "---\n"
        "actions:\n"
        "  - action: light.turn_on\n"
        "    target:\n"
        "      entity_id: \"{{ states('input_text.lamp') }}\"\n",
        encoding="utf-8",
    )

    corpus = script.collect_corpus(tmp_path)

    assert {
        "actions": [
            {
                "action": "light.turn_on",
                "target": {"entity_id": "{{ states('input_text.lamp') }}"},
            }
        ]
    } in corpus["configurations"]


def test_every_reader_and_kind_the_base_has_is_asked(script: ModuleType) -> None:
    """Test a registry lookup is asked about every kind, and every reader is asked.

    A kind or a reader left out is never compared.
    """
    readers = _readers(script)
    shape = script.shape_of(readers)

    assert {"areas", "areas_by_name", "floor_names_first"} <= set(
        script.kinds("registry_lookups_in_template", shape)
    )
    public = {
        name
        for module in (template_reading, template_doubt)
        for name, function in inspect.getmembers(module, inspect.isfunction)
        if function.__module__ == module.__name__ and not name.startswith("_")
    }
    # Helpers that read no template or configuration of their own.
    helpers = {
        "compared_states",
        "every_node",
        "is_template_string",
        "read_outright_wins",
        "template_tree",
    }
    assert public - helpers == set(shape["template_readers"]) | set(
        shape["configuration_readers"]
    ) - set(script.USAGE_READERS)
    assert script.ask(
        readers,
        "whole_literal_lookups",
        "{{ states('sensor.gone') }}",
        None,
    ).findings


def test_a_yml_file_is_read_too(script: ModuleType, tmp_path: Path) -> None:
    """Test a YAML file is read whatever it ends in."""
    (tmp_path / "case.yml").write_text(
        "value_template: \"{{ states('sensor.outside') }}\"\n", encoding="utf-8"
    )

    corpus = script.collect_corpus(tmp_path)

    assert corpus["configurations"] == [
        {"value_template": "{{ states('sensor.outside') }}"}
    ]


def test_what_a_value_is_counts(script: ModuleType, tmp_path: Path) -> None:
    """Test a mapping is no list, a list no tuple, and true no one.

    Not in what is read, and not in what is answered.
    """
    (tmp_path / "sample.py").write_text(
        'EMPTY_MAPPING = {"variables": {"x": {}}, "value_template": "{{ x }}"}\n'
        'EMPTY_LIST = {"variables": {"x": []}, "value_template": "{{ x }}"}\n',
        encoding="utf-8",
    )

    corpus = script.collect_corpus(tmp_path)

    assert len(corpus["configurations"]) == len({"mapping", "list"})
    assert script.digest(("a",)) != script.digest(["a"])
    assert script.plain({"a": 1}, {}) != script.plain([["a", 1]], {})
    # The readers open a list, not a tuple: what a tuple holds goes unread.
    assert script.plain((["light.kitchen"],), {}) != script.plain(
        [("light.kitchen",)], {}
    )
    template = "{{ enabled }}"
    answer = f"values_given_to_templates {script.digest(template)}"
    assert script.find_differences(
        {answer: [True]},
        {answer: [1]},
        {"templates": [template], "configurations": []},
    )


def test_a_field_gone_from_the_head_is_shown(script: ModuleType) -> None:
    """Test a field the head does not answer with is shown as gone."""
    said = script.describe_difference(
        {
            "reader": "read_template",
            "digest": "0123456789abcdef",
            "read": "{{ states('light.kitchen') }}",
            "base": {"findings": [], "unread": None},
            "head": {"findings": []},
        }
    )

    assert said.endswith('  base: {"unread": null}\n  head: {}')


def test_a_comment_is_a_template_too(script: ModuleType, tmp_path: Path) -> None:
    """Test a template that is only a comment is read.

    Home Assistant takes one as a template, and so do the readers (#1520).
    """
    (tmp_path / "sample.py").write_text(
        'CONDITION = {"conditions": "{# nothing yet #}"}\n', encoding="utf-8"
    )

    corpus = script.collect_corpus(tmp_path)

    assert corpus["templates"] == ["{# nothing yet #}"]
    assert corpus["configurations"] == [{"conditions": "{# nothing yet #}"}]


def _moved_back(tmp_path: Path, *, changed: str = "") -> Path:
    """Return a version with the doubt back in the readers' module, as main had it.

    The dashboards and what uses what get the doubt from there too. With
    `changed`, one reason of doubt says that instead.
    """
    doubt = Path(template_doubt.__file__).read_text(encoding="utf-8")
    assert doubt.count(DOUBT_STARTS) == 1
    block = doubt[doubt.index(DOUBT_STARTS) :]
    if changed:
        assert block.count('"worked_out_when_it_runs"') == 1
        block = block.replace('"worked_out_when_it_runs"', f'"{changed}"')
    reader = Path(template_reading.__file__).read_text(encoding="utf-8")

    def doubt_from_the_readers(module: ModuleType) -> str:
        text = Path(module.__file__ or "").read_text(encoding="utf-8")
        package = module.__name__.split(".")[:-1]

        # Read by the name it resolves to, wherever the modules live.
        def from_the_readers(match: re.Match[str]) -> str:
            base = package[: len(package) - len(match.group(1)) + 1]
            if ".".join([*base, match.group(2)]) != template_doubt.__name__:
                return match.group(0)
            return f"from {template_reading.__name__} import"

        text, found = re.subn(r"from (\.+)([\w.]+) import", from_the_readers, text)
        assert text.count(f"from {template_reading.__name__} import") == 1, found
        return text

    return _version(
        tmp_path / "moved-back",
        {
            "template_reading": (
                f"{reader}\nfrom functools import partial  # noqa: E402\n\n\n{block}"
            ),
            "template_doubt": None,
            "dashboard_extraction": doubt_from_the_readers(dashboard_extraction),
            "usage_finding": doubt_from_the_readers(usage_finding),
        },
    )


def test_a_reader_that_moved_is_compared_where_it_lives(
    compare: Compare, tmp_path: Path
) -> None:
    """Test a reader in another module on each side is compared, not skipped.

    The same answers in another module are no difference. Were the reader
    missed on either side, it would answer "no such reader" there, and
    differ. Another answer in another module is a difference.
    """
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    # Which light it looks up, only running tells.
    (corpus / "sample.py").write_text(
        "LAMP = {\"value_template\": \"{{ is_state('light.' ~ room, 'on') }}\"}\n",
        encoding="utf-8",
    )

    ended, said = compare(ROOT, _moved_back(tmp_path / "same"), "--corpus", corpus)

    assert ended == 0, said
    assert ", 0 differ." in said

    ended, said = compare(
        ROOT, _moved_back(tmp_path / "other", changed="other"), "--corpus", corpus
    )

    assert ended == 1
    assert "unsure_in_template answers another way" in said
    assert "unsure_in_configuration answers another way" in said
    assert '"other"' in said


def test_readers_in_packages_compare_with_flat_ones(
    compare: Compare, corpus: Path, tmp_path: Path
) -> None:
    """Test a version with the readers in packages compares with a flat one.

    Spook's modules move from one flat folder into packages, and the base
    and the head of a pull request can sit on either side of that move.
    """
    other = _other_layout(tmp_path / "other")
    for module in COMPARED:
        assert not (other / Path(module.__file__ or "").relative_to(ROOT)).exists()

    for base, head in ((ROOT, other), (other, ROOT)):
        ended, said = compare(base, head, "--corpus", corpus)

        assert ended == 0, said
        assert ", 0 differ." in said
        assert "no such reader" not in said


def test_a_reader_gone_from_every_module_is_reported(
    compare: Compare, tmp_path: Path
) -> None:
    """Test a reader the head has in neither module answers that, and differs."""
    doubt = Path(template_doubt.__file__).read_text(encoding="utf-8")
    assert doubt.count("def unsure_in_template(") == 1
    renamed = doubt.replace("def unsure_in_template(", "def unsure_in_one_template(")
    # The dashboards ask for it by its name.
    dashboards = Path(dashboard_extraction.__file__).read_text(encoding="utf-8")
    _version(
        tmp_path / "gone",
        {
            "template_doubt": renamed,
            "dashboard_extraction": dashboards.replace(
                "unsure_in_template", "unsure_in_one_template"
            ),
        },
    )
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "sample.py").write_text(
        "TEMPLATE = \"{{ states('sensor.outside') }}\"\n", encoding="utf-8"
    )

    ended, said = compare(ROOT, tmp_path / "gone", "--corpus", corpus)

    assert ended == 1
    assert "unsure_in_template answers another way" in said
    assert "head: no such reader" in said


def test_a_module_from_another_version_is_refused(
    compare: Compare, tmp_path: Path
) -> None:
    """Test every module of the readers comes from the version it reads.

    A doubt linked from here into another version would answer for that
    version too, and differ from nothing.
    """
    spook = ROOT / "custom_components" / "spook"
    reader = Path(template_reading.__file__)
    linked = tmp_path / "linked" / "custom_components" / "spook"

    # Linked all the way, but for the folders down to the reader: those are
    # real, so the reader in them is a copy of its own.
    source, folder = spook, linked
    for part in reader.relative_to(spook).parts:
        folder.mkdir(parents=True, exist_ok=True)
        for entry in source.iterdir():
            if entry.name not in {part, "__pycache__"}:
                (folder / entry.name).symlink_to(entry)
        source, folder = source / part, folder / part
    folder.write_text(reader.read_text(encoding="utf-8"), encoding="utf-8")
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "sample.py").write_text(
        "TEMPLATE = \"{{ states('sensor.outside') }}\"\n", encoding="utf-8"
    )

    with pytest.raises(subprocess.CalledProcessError):
        compare(ROOT, tmp_path / "linked", "--corpus", corpus)


def test_a_reader_in_both_modules_is_a_half_done_move(script: ModuleType) -> None:
    """Test a name two modules both define stops the comparison.

    Which of the two would answer is chance, and the other is never asked.
    """

    def unsure_in_template() -> None:
        """Stand in for a reader."""

    modules = []
    for name in ("readers", "doubt"):
        module = ModuleType(name)
        reader = FunctionType(unsure_in_template.__code__, {}, "unsure_in_template")
        reader.__module__ = name
        module.unsure_in_template = reader  # type: ignore[attr-defined]
        modules.append(module)

    with pytest.raises(ValueError, match="unsure_in_template is in both"):
        script.readers_of(*modules)


def test_a_helper_in_both_modules_is_no_reader(script: ModuleType) -> None:
    """Test a private function both modules define is left alone.

    Only public readers are asked, so a helper of the same name in each is
    nobody's answer.
    """

    def _helper() -> None:
        """Stand in for a helper."""

    modules = []
    for name in ("readers", "doubt"):
        module = ModuleType(name)
        helper = FunctionType(_helper.__code__, {}, "_helper")
        helper.__module__ = name
        vars(module)["_helper"] = helper
        modules.append(module)

    assert script.shape_of(script.readers_of(*modules))["template_readers"] == []


def test_the_workflow_runs_on_whatever_can_change_an_answer() -> None:
    """Test the workflow runs on every module the readers import, and no other.

    The readers, the doubt next to them, the dashboards, what uses what, and
    every module of Spook they lean on, however far down: each can change
    what they say. A module in a package runs that package first, so the
    package counts too.
    """
    package = ROOT / "custom_components" / "spook"
    leaned_on: set[Path] = set()
    to_read = [
        module.__name__.removeprefix("custom_components.spook.") for module in COMPARED
    ]
    while to_read:
        dotted = to_read.pop()
        if (path := _file_of(package, dotted)) is None or path in leaned_on:
            continue
        leaned_on.add(path)

        parts = dotted.split(".")
        to_read += [".".join(parts[:depth]) for depth in range(1, len(parts))]
        # Where a relative import starts from: the package the module is in.
        here = parts if path.name == "__init__.py" else parts[:-1]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.ImportFrom) or not node.level:
                continue
            start = here[: len(here) - node.level + 1]
            if node.module:
                to_read.append(".".join([*start, node.module]))
            else:
                to_read += [".".join([*start, alias.name]) for alias in node.names]

    workflow = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "reader-differential.yaml").read_text(
            encoding="utf-8"
        )
    )
    # YAML reads a key `on` as true.
    paths = workflow[True]["pull_request"]["paths"]

    assert {path for path in paths if path.startswith("custom_components/")} == {
        path.relative_to(ROOT).as_posix() for path in leaned_on
    }


def _file_of(package: Path, dotted: str) -> Path | None:
    """Return the file of a module of Spook, a package's `__init__.py` for a package."""
    path = package.joinpath(*dotted.split("."))
    if path.with_suffix(".py").is_file():
        return path.with_suffix(".py")
    if (path / "__init__.py").is_file():
        return path / "__init__.py"
    return None


def test_every_dashboard_reader_is_asked(script: ModuleType) -> None:
    """Test every reader of a dashboard node is asked, and what uses what where it reads.

    Picked by name: a reader of that shape added later is asked without
    being listed.
    """
    shape = script.shape_of(_readers(script))
    public = {
        name
        for name, function in inspect.getmembers(
            dashboard_extraction, inspect.isfunction
        )
        if function.__module__ == dashboard_extraction.__name__
        and not name.startswith("_")
    }
    # A card type to look for, a text instead of a node, the type the
    # frontend makes of a badge, or what notes where the readers read.
    not_readers = {
        "badge_type",
        "cards_of_type",
        "javascript_number",
        "javascript_trim",
        "noting_where_read",
    }

    assert public - not_readers == set(shape["dashboard_readers"]) - set(
        script.USAGE_READERS
    )
    assert set(script.USAGE_READERS) <= set(shape["dashboard_readers"]) | set(
        shape["configuration_readers"]
    )
    assert script.kinds("registry_names_in_configuration", shape) == (
        "area",
        "floor",
        "label",
    )


def test_the_dashboards_are_read_with_or_without_a_template(
    script: ModuleType, tmp_path: Path
) -> None:
    """Test a card in Python and in YAML is a dashboard node, a template or not.

    And a list of cards. A mapping that is part of no dashboard is not one.
    """
    (tmp_path / "sample.py").write_text(
        'CARD = {"type": "markdown", "content": "{{ states(\'light.kitchen\') }}"}\n'
        'PLAIN = {"type": "tile", "entity": "light.hall"}\n'
        'CARDS = [{"type": "tile", "entity": "light.attic"}]\n'
        'ACTION = {"action": "light.turn_on", "target": {"entity_id": "light.hall"}}\n',
        encoding="utf-8",
    )
    (tmp_path / "view.yaml").write_text(
        "title: Home\ncards:\n  - type: entities\n    entities:\n      - light.hall\n",
        encoding="utf-8",
    )

    dashboards = script.collect_corpus(tmp_path)["dashboards"]

    assert {
        "type": "markdown",
        "content": "{{ states('light.kitchen') }}",
    } in dashboards
    assert {"type": "tile", "entity": "light.hall"} in dashboards
    assert [{"type": "tile", "entity": "light.attic"}] in dashboards
    assert {
        "title": "Home",
        "cards": [{"type": "entities", "entities": ["light.hall"]}],
    } in dashboards
    assert not any("action" in node for node in dashboards if isinstance(node, dict))


def test_the_parts_of_a_yaml_dashboard_are_read_on_their_own(
    script: ModuleType, tmp_path: Path
) -> None:
    """Test the views and cards in a YAML dashboard are nodes of their own.

    Python gives every list and mapping in it; YAML only whole documents.
    A dashboard made by a strategy, a sections view and a view of only
    badges count too.
    """
    (tmp_path / "dashboard.yaml").write_text(
        "views:\n"
        "  - sections:\n"
        "      - cards:\n"
        "          - type: tile\n"
        "            entity: light.hall\n",
        encoding="utf-8",
    )
    (tmp_path / "strategy.yaml").write_text(
        "strategy:\n  type: original-states\n", encoding="utf-8"
    )
    (tmp_path / "badges.yaml").write_text(
        "badges:\n  - entity: person.frenck\n", encoding="utf-8"
    )

    dashboards = script.collect_corpus(tmp_path)["dashboards"]

    assert {"type": "tile", "entity": "light.hall"} in dashboards
    assert {"sections": [{"cards": [{"type": "tile", "entity": "light.hall"}]}]} in (
        dashboards
    )
    assert {"strategy": {"type": "original-states"}} in dashboards
    assert {"badges": [{"entity": "person.frenck"}]} in dashboards


def test_a_dashboard_reader_that_answers_another_way_differs(
    compare: Compare, tmp_path: Path
) -> None:
    """Test a dashboard reader with another answer on the head is a difference."""
    dashboards = Path(dashboard_extraction.__file__).read_text(encoding="utf-8")
    assert dashboards.count('_ICON_KEY = "icon"') == 1
    other = _version(
        tmp_path / "other",
        {
            "dashboard_extraction": dashboards.replace(
                '_ICON_KEY = "icon"', '_ICON_KEY = "icons"'
            )
        },
    )
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "sample.py").write_text(
        'BUTTON = {"type": "button", "entity": "light.kitchen", "icon": "mdi:lamp"}\n',
        encoding="utf-8",
    )

    ended, said = compare(ROOT, other, "--corpus", corpus)

    assert ended == 1
    assert "extract_icons_from_dashboard_node answers another way" in said
    assert '"mdi:lamp"' in said


def test_a_field_one_version_drops_is_told_once_per_reader(
    compare: Compare, tmp_path: Path
) -> None:
    """Test a field the head drops is one difference per reader, not one per answer.

    Named in the expected file, it passes. The answers are compared on the
    fields both have, so nothing else differs. The other way around, the
    head adds the field: that is never compared.
    """
    reader = Path(template_reading.__file__).read_text(encoding="utf-8")
    field = "    entities_worked_out: tuple[str, ...] = ()\n"
    assert reader.count(field) == 1
    spare = _version(
        tmp_path / "spare",
        {
            "template_reading": reader.replace(
                field, f"{field}    spare: bool = False\n"
            )
        },
    )
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "sample.py").write_text(
        "TEMPLATE = \"{{ states('sensor.outside') }}\"\n"
        "OTHER = \"{{ is_state('light.kitchen', 'on') }}\"\n",
        encoding="utf-8",
    )
    expected = tmp_path / "expected.jsonl"
    expected.touch()

    ended, said = compare(spare, ROOT, "--corpus", corpus, "--expected", expected)

    assert ended == 1
    assert "answers another way" not in said
    assert (
        "TemplateReading.spare is gone from the head, and read_template answers with it."
        in said
    )
    assert ", 2 differ." in said

    ended, said = compare(
        spare, ROOT, "--corpus", corpus, "--expected", expected, "--write-expected"
    )

    assert ended == 0, said
    assert [json.loads(line) for line in expected.read_text().splitlines()] == [
        {"dropped_field": "spare", "of": "TemplateReading", "reader": reader_name}
        for reader_name in ("read_template", "whole_literal_lookups")
    ]

    ended, said = compare(spare, ROOT, "--corpus", corpus, "--expected", expected)

    assert ended == 0, said
    assert "Every answer is the same, or meant to differ." in said

    # Added on the head, the field is nothing to compare, and the lines
    # about dropping it match nothing any more.
    ended, said = compare(ROOT, spare, "--corpus", corpus)

    assert ended == 0, said
    assert ", 0 differ." in said

    ended, said = compare(ROOT, spare, "--corpus", corpus, "--expected", expected)

    assert ended == 1
    assert "expected.jsonl:1 matches no difference any more" in said
    assert "It says TemplateReading.spare is gone from the head" in said


def test_a_dataclass_only_in_a_dropped_field_is_still_met(script: ModuleType) -> None:
    """Test a field left out is still gone through for the dataclasses in it.

    The head may drop `TemplateReading.findings` and `Finding.span` both:
    the second is told only when `Finding` is met.
    """
    reading = template_reading.read_template("{{ states('light.kitchen') }}")
    kept = [field.name for field in fields(reading) if field.name != "findings"]
    met: set[str] = set()

    answer = script.plain(reading, {"TemplateReading": kept}, met=met)

    assert "findings" not in answer
    assert {"Finding", "Span"} <= met


def test_a_module_one_version_lacks_has_no_such_reader(
    compare: Compare, tmp_path: Path
) -> None:
    """Test a version without what uses what is read all the same.

    Without it on the base, its readers are not asked, and nothing differs.
    Without it on the head, they answer that there is no such reader.
    """
    without = _version(tmp_path / "without", {"usage_finding": None})
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "sample.py").write_text(
        'VIEW = {"title": "Home", "cards": [{"type": "tile", "entity": "light.hall"}]}\n',
        encoding="utf-8",
    )

    ended, said = compare(without, ROOT, "--corpus", corpus)

    assert ended == 0, said
    assert ", 0 differ." in said

    ended, said = compare(ROOT, without, "--corpus", corpus)

    assert ended == 1
    assert "read_dashboard answers another way" in said
    assert "head: no such reader" in said
