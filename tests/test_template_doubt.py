"""Tests for where X-ray's doubt lives, apart from what the repairs read.

The repairs read what a template names. X-ray also asks what reading it
cannot tell. That doubt lives in `template_doubt`, so whoever changes what
counts as sure changes no repair. These hold the line: the readers never
reach for the doubt, and only the doubt reads what only it needs.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

PACKAGE = Path(__file__).parents[1] / "custom_components" / "spook"
DOUBT = "template_doubt"

# What a reading holds for the doubt only.
DOUBT_FIELDS = frozenset({"worked_out", "states_gone_through"})

# The walk counts what a template writes out as a target as a reference
# for the doubt only.
DOUBT_ONLY_WALK = "targets_are_references"

# X-ray's modules: who uses what, its dashboards, its tools.
READ_BY = frozenset({"usage_finding", "dashboard_extraction", "xray_tools"})


def _modules() -> dict[str, ast.Module]:
    """Return every module of Spook, read, by its dotted name in the package.

    The repairs under `ectoplasms/` too, however deep.
    """
    return {
        ".".join(path.relative_to(PACKAGE).with_suffix("").parts): ast.parse(
            path.read_text(encoding="utf-8")
        )
        for path in sorted(PACKAGE.rglob("*.py"))
    }


def _imports_doubt(tree: ast.Module) -> bool:
    """Return whether a module imports the doubt, relative or not.

    From it (`from .template_doubt import ...`), it from its package
    (`from .. import template_doubt`), or it whole (`import
    custom_components.spook.template_doubt`).
    """
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if (node.module or "").split(".")[-1] == DOUBT or any(
                alias.name == DOUBT for alias in node.names
            ):
                return True
        elif isinstance(node, ast.Import) and any(
            alias.name.split(".")[-1] == DOUBT for alias in node.names
        ):
            return True
    return False


@pytest.mark.parametrize(
    "source",
    [
        "from .template_doubt import UNSURE_NOT_READ",
        "from ...template_doubt import UNSURE_NOT_READ",
        "from .. import template_doubt",
        "from custom_components.spook.template_doubt import UNSURE_NOT_READ",
        "from custom_components.spook import template_doubt",
        "import custom_components.spook.template_doubt",
        "import custom_components.spook.template_doubt as doubt",
    ],
)
def test_every_way_to_import_the_doubt_counts(source: str) -> None:
    """Test an import of the doubt is seen, relative or not."""
    assert _imports_doubt(ast.parse(source))


def test_an_import_of_something_else_does_not_count() -> None:
    """Test a module that only shares the end of its name is no import of the doubt."""
    assert not _imports_doubt(
        ast.parse("from .template_reading import read_template\nimport doubt_free")
    )


def test_the_readers_never_reach_for_the_doubt() -> None:
    """Test only X-ray imports the doubt, and the readers never do."""
    importers = {name for name, tree in _modules().items() if _imports_doubt(tree)}

    assert importers == READ_BY


def test_only_the_doubt_reads_what_only_it_needs() -> None:
    """Test no module but the doubt reads its fields or walks for it.

    The reader fills those fields, under names of its own. Reading them, or
    asking the walk for targets as references, is the doubt's alone: a
    view of the repairs that did would change with it.
    """
    readers_of_doubt = {
        name
        for name, tree in _modules().items()
        for node in ast.walk(tree)
        if (isinstance(node, ast.Attribute) and node.attr in DOUBT_FIELDS)
        or (isinstance(node, ast.keyword) and node.arg == DOUBT_ONLY_WALK)
    }

    assert readers_of_doubt == {DOUBT}
