"""Tests for the comparison of what the template readers say on two versions.

On a handful of templates of its own, not on the whole of `tests/`: a
regression put back in a copy of the reader has to be found, the expected
file has to silence exactly what it lists, and a line that matches nothing
any more has to fail.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import ast
import importlib.util
import inspect
import json
from pathlib import Path
import sys
from typing import TYPE_CHECKING, Protocol

import pytest
import yaml

if TYPE_CHECKING:
    from types import ModuleType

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
# its items loses the kitchen. Only that loop, and only that.
DIFFERENCES = 1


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
    """Return a version of Spook with the regression put back.

    Everything but the reader is a link to this checkout: only the reader
    differs.
    """
    package = tmp_path / "regression" / "custom_components" / "spook"
    package.mkdir(parents=True)
    for entry in (ROOT / "custom_components" / "spook").iterdir():
        if entry.name not in {"template_reading.py", "__pycache__"}:
            (package / entry.name).symlink_to(entry)

    reader = (ROOT / "custom_components" / "spook" / "template_reading.py").read_text(
        encoding="utf-8"
    )
    assert reader.count(KEEPS_THE_LITERALS) == 1
    (package / "template_reading.py").write_text(
        reader.replace(KEEPS_THE_LITERALS, FORGETS_THE_LITERALS), encoding="utf-8"
    )
    return tmp_path / "regression"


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
) -> Compare:
    """Return a way to run a comparison, the way it runs from the command line."""

    def run(*arguments: str | Path) -> tuple[int, str]:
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
    # pylint: disable-next=import-outside-toplevel
    from custom_components.spook import template_reading  # noqa: PLC0415

    shape = script.shape_of(template_reading)
    template = "{{ states('light.kitchen') }}"
    configuration = {
        "action": "light.turn_on",
        "target": {"entity_id": "{{ 'light.' ~ room }}"},
    }

    wrongly_called = [
        script.reader_name(reader, kind)
        for readers, value in (
            (shape["template_readers"], template),
            (shape["configuration_readers"], configuration),
        )
        for reader in readers
        for kind in script.kinds(reader, shape)
        if script.ask(template_reading, reader, value, kind) == "fails: TypeError"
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
    # pylint: disable-next=import-outside-toplevel
    from custom_components.spook import template_reading  # noqa: PLC0415

    shape = script.shape_of(template_reading)

    assert {"areas", "areas_by_name", "floor_names_first"} <= set(
        script.kinds("registry_lookups_in_template", shape)
    )
    public = {
        name
        for name, function in inspect.getmembers(template_reading, inspect.isfunction)
        if function.__module__ == template_reading.__name__ and not name.startswith("_")
    }
    # Helpers that read no template or configuration of their own.
    helpers = {"compared_states", "every_node", "is_template_string", "template_tree"}
    assert public - helpers == set(shape["template_readers"]) | set(
        shape["configuration_readers"]
    )
    assert script.ask(
        template_reading,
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


def test_the_workflow_runs_on_whatever_can_change_an_answer() -> None:
    """Test the workflow runs on every module the readers import, and no other.

    A module of Spook that the readers lean on, however far down, can
    change what they say.
    """
    package = ROOT / "custom_components" / "spook"
    leaned_on: set[str] = set()
    to_read = ["template_reading"]
    while to_read:
        module = to_read.pop()
        if module in leaned_on:
            continue
        leaned_on.add(module)
        tree = ast.parse((package / f"{module}.py").read_text(encoding="utf-8"))
        to_read += [
            node.module
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom) and node.level == 1 and node.module
        ]

    workflow = yaml.safe_load(
        (ROOT / ".github" / "workflows" / "reader-differential.yaml").read_text(
            encoding="utf-8"
        )
    )
    # YAML reads a key `on` as true.
    paths = workflow[True]["pull_request"]["paths"]

    assert {
        Path(path).stem for path in paths if path.startswith("custom_components/")
    } == leaned_on
