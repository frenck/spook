"""Move Spook's modules into packages, and every reference to them along.

`custom_components/spook/` used to keep everything in one flat folder. The
modules move into packages by what they are about, one package per pull
request, with their tests. `MOVES` below is the list of what went where; it
grows with every package.

    uv run python script/move_modules.py mv        # git mv what is listed
    uv run python script/move_modules.py rewrite   # fix every reference
    uv run python script/move_modules.py check     # list what still points
                                                   # at an old name

Run `rewrite` again on any branch after it rebased over a move: it only
turns old names into new ones, so running it twice changes nothing.

What `rewrite` touches:

- Imports, relative and absolute. Relative stays relative, at the depth of
  where the file lives now. A module imported by its own name keeps that
  name (`from .voice import tools as voice_tools`), so no code below the
  imports changes.
- Dotted names in Python strings, like `patch("custom_components.spook.x.y")`.
- Paths and dotted names in other text: workflows, the frontend, Markdown,
  YAML.

`script/reader_differential.py` is left alone: it names the readers by their
old and their new name on purpose, to compare a version from before a move
with one from after.
"""

from __future__ import annotations

import argparse
import ast
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import cache
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).parents[1]
SPOOK = "custom_components.spook"

# What moved where, old dotted name to new dotted name. A module is matched
# by its exact name only: `xray` became `xray.model`, and `xray.links` is
# not something that was in `xray.py`.
MOVES: dict[str, str] = {
    # Assist pipelines.
    "custom_components.spook.assistant_setup": "custom_components.spook.assist.assistant_setup",
    "custom_components.spook.pipeline_writing": "custom_components.spook.assist.pipeline_writing",
    "custom_components.spook.voice_tools": "custom_components.spook.assist.tools",
    "tests.test_voice_tools": "tests.assist.test_tools",
}

# Folders that moved as a whole, with everything in them.
FOLDERS: dict[str, str] = {}

# Never rewritten. See the docstring.
LEFT_ALONE = frozenset(
    {
        "script/move_modules.py",
        "script/reader_differential.py",
    }
)

# Where references live, besides Python.
TEXT_SUFFIXES = frozenset(
    {".md", ".yaml", ".yml", ".json", ".jsonl", ".toml", ".ts", ".js", ".vue", ".sh"}
)

# Generated, or not ours to edit.
SKIPPED_FOLDERS = ("documentation/translations/output/",)


class NeedsAHandError(Exception):
    """An import that cannot be rewritten for sure, like one that is ambiguous."""


@dataclass(frozen=True)
class Move:
    """One module or folder that moved."""

    old: str
    new: str
    is_folder: bool


def _path_of(dotted: str) -> Path:
    """Return where a dotted name lives on disk, without `.py`."""
    return ROOT.joinpath(*dotted.split("."))


@cache
def _moves() -> list[Move]:
    """Return the moves that happened, the longest old name first.

    One listed but not moved yet changes nothing: its old name is still
    the right one. Read once: a run moves nothing while it rewrites.
    """
    return sorted(
        (entry for entry in _listed() if not _still_there(entry)),
        key=lambda entry: len(entry.old),
        reverse=True,
    )


def _still_there(entry: Move) -> bool:
    """Return if a listed module or folder is still where it was.

    Git leaves a folder that moved behind when Python's ignored
    `__pycache__` is in it. Without a module in it, it moved.
    """
    path = _path_of(entry.old)
    if entry.is_folder:
        return any(path.rglob("*.py"))
    return path.with_suffix(".py").is_file()


def _listed() -> list[Move]:
    """Return every listed move."""
    return sorted(
        [
            *(Move(old, new, is_folder=False) for old, new in MOVES.items()),
            *(Move(old, new, is_folder=True) for old, new in FOLDERS.items()),
        ],
        key=lambda entry: len(entry.old),
        reverse=True,
    )


def _renamed(dotted: str) -> str | None:
    """Return the new name of a dotted module name, if it moved."""
    for entry in _moves():
        if dotted == entry.old:
            return entry.new
        if entry.is_folder and dotted.startswith(f"{entry.old}."):
            return entry.new + dotted[len(entry.old) :]
    return None


def _is_module(dotted: str) -> bool:
    """Return if a dotted name is a module or package on disk."""
    path = _path_of(dotted)
    return path.with_suffix(".py").is_file() or (path / "__init__.py").is_file()


def _dotted_of(path: Path) -> list[str]:
    """Return the dotted name of the module a file is, as parts."""
    parts = list(path.relative_to(ROOT).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return parts


def _old_dotted_of(path: Path) -> list[str]:
    """Return the dotted name a file had before it moved, as parts.

    Its relative imports were written from there.
    """
    dotted = ".".join(_dotted_of(path))
    for entry in _moves():
        if dotted == entry.new:
            return entry.old.split(".")
        if entry.is_folder and dotted.startswith(f"{entry.new}."):
            return (entry.old + dotted[len(entry.new) :]).split(".")
    return dotted.split(".")


# Imports.


def _absolute(node: ast.ImportFrom, package: list[str]) -> str:
    """Return the absolute dotted name an import reads from."""
    if not node.level:
        return node.module or ""
    base = package[: len(package) - (node.level - 1)]
    return ".".join([*base, *(node.module.split(".") if node.module else [])])


def _relative(target: str, package: list[str]) -> str:
    """Return how a file in a package writes a relative import of a target."""
    parts = target.split(".")
    common = 0
    while common < min(len(parts), len(package)) and parts[common] == package[common]:
        common += 1
    level = len(package) - common + 1
    return "." * level + ".".join(parts[common:])


def _render(
    module: str, names: list[ast.alias], package: list[str], *, relative: bool
) -> str:
    """Return one `from ... import ...` line."""
    source = _relative(module, package) if relative else module
    listed = ", ".join(
        f"{alias.name} as {alias.asname}" if alias.asname else alias.name
        for alias in names
    )
    return f"from {source} import {listed}"


def _rewrite_import(
    node: ast.ImportFrom, old_package: list[str], new_package: list[str]
) -> list[str] | None:
    """Return the lines an import becomes, or None when it stays as it is."""
    relative = bool(node.level)
    target = _absolute(node, _written_from(node, old_package, new_package))
    statements: list[tuple[str, list[ast.alias]]] = []

    if (renamed := _renamed(target)) is not None and not _already_moved(
        target, node.names
    ):
        # `from .old import thing`: the module moved, the names stay.
        statements.append((renamed, node.names))
    else:
        # `from . import old, other`: the names are modules, some moved.
        # In their own order: of two bound to the same name, the last wins.
        for alias in node.names:
            if (renamed := _renamed(f"{target}.{alias.name}")) is None:
                if statements and statements[-1][0] == target:
                    statements[-1][1].append(alias)
                else:
                    statements.append((target, [alias]))
                continue
            parent, _, name = renamed.rpartition(".")
            bound_as = alias.asname or alias.name
            statements.append(
                (
                    parent,
                    [ast.alias(name, None if name == bound_as else bound_as)],
                )
            )

    # Nothing it names moved: the file itself may have, which changes how
    # deep a relative import reaches.
    if not statements:
        statements.append((target, node.names))

    rendered = [
        _render(module, names, new_package, relative=relative)
        for module, names in statements
    ]
    original = _render(
        "." * node.level + (node.module or ""),
        node.names,
        new_package,
        relative=False,
    )
    return None if rendered == [original] else rendered


def _written_from(
    node: ast.ImportFrom, old_package: list[str], new_package: list[str]
) -> list[str]:
    """Return the package a relative import was written from.

    From where the file was, unless it already finds what it names from
    where the file is now. When it finds something from both, and those
    are not the same module, which one it meant is a guess. A wrong guess
    imports the wrong module without a sound: that stops the rewrite.
    """
    if not node.level:
        return old_package

    meant_now = _meaning(node, new_package, moved_counts=False)
    if meant_now is None:
        return old_package

    meant_before = _meaning(node, old_package, moved_counts=True)
    if old_package != new_package and meant_before not in (None, meant_now):
        msg = (
            f"line {node.lineno} finds {_absolute(node, old_package)} from "
            f"where the file was and {_absolute(node, new_package)} from "
            "where it is: write it as an absolute import, then run again"
        )
        raise NeedsAHandError(msg)
    return new_package


def _meaning(
    node: ast.ImportFrom, package: list[str], *, moved_counts: bool
) -> tuple[str, ...] | None:
    """Return what a relative import reads, read from a package, by today's names.

    None when it does not find all it names. Read from where a file was,
    what it names may have moved since (`moved_counts`): `from .settings`
    still means `settings.py` after that moved into a package.
    """
    target = _absolute(node, package)

    def found(dotted: str) -> bool:
        return _is_module(dotted) or (moved_counts and _renamed(dotted) is not None)

    if node.module:
        return (_current(target),) if found(target) else None

    meant: list[str] = []
    for alias in node.names:
        if found(name := f"{target}.{alias.name}"):
            meant.append(_current(name))
        elif alias.name in _defined_in(_current(target)):
            meant.append(f"{_current(target)}:{alias.name}")
        else:
            return None
    return tuple(meant)


def _current(dotted: str) -> str:
    """Return the name a module has today."""
    return _renamed(dotted) or dotted


@cache
def _defined_in(package: str) -> frozenset[str]:
    """Return the names a package's `__init__.py` defines or imports.

    `from .. import LOGGER` finds Spook's `LOGGER`, which is no module.
    """
    init = _path_of(package) / "__init__.py"
    if not init.is_file():
        return frozenset()
    names: set[str] = set()
    for node in ast.parse(init.read_text(encoding="utf-8")).body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names.update(
                alias.asname or alias.name.partition(".")[0] for alias in node.names
            )
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            names.update(
                target.id for target in targets if isinstance(target, ast.Name)
            )
    return frozenset(names)


def _already_moved(target: str, names: list[ast.alias]) -> bool:
    """Return if an import already reads from a moved module's new package.

    `xray.py` became the package `xray/`, with `xray/model.py` in it. Once
    rewritten, `from .xray import model as xray` imports from `.xray` again;
    that is the new package, not the old module, and stays.
    """
    if _path_of(target).with_suffix(".py").is_file():
        return False
    return all(_is_module(f"{target}.{alias.name}") for alias in names)


def _rewrite_imports(path: Path, source: str, problems: list[str]) -> str:
    """Return a Python file with its imports of moved modules rewritten.

    An import that cannot be rewritten for sure stays as it is, and goes in
    the problems.
    """
    tree = ast.parse(source)
    old_package = _old_dotted_of(path)
    new_package = _dotted_of(path)
    if path.name != "__init__.py":
        old_package, new_package = old_package[:-1], new_package[:-1]

    # The AST counts columns in bytes of UTF-8, so the edits are made on
    # those: a `"👻"` before an import on its line shifts characters only.
    encoded = source.encode()
    offsets = _line_starts(encoded)

    edits: list[tuple[int, int, bytes]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom):
            continue
        try:
            rendered = _rewrite_import(node, old_package, new_package)
            if rendered is not None:
                edits.append(_edit(encoded, offsets, node, rendered))
        except NeedsAHandError as error:
            problems.append(f"{path.relative_to(ROOT)}: {error}")

    for start, end, replacement in sorted(edits, reverse=True):
        encoded = encoded[:start] + replacement + encoded[end:]
    return encoded.decode()


def _line_starts(encoded: bytes) -> list[int]:
    """Return where each line of encoded source starts."""
    starts = [0]
    for line in encoded.splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    return starts


def _edit(
    encoded: bytes, offsets: list[int], node: ast.ImportFrom, rendered: list[str]
) -> tuple[int, int, bytes]:
    """Return where an import sits in the encoded source, and what replaces it."""
    line_start = offsets[node.lineno - 1]
    start = line_start + node.col_offset
    end = offsets[node.end_lineno - 1] + node.end_col_offset  # type: ignore[operator]
    before = encoded[line_start:start].decode()
    replaced = encoded[start:end].decode()
    after = encoded[end:].decode().partition("\n")[0].strip()
    if "#" in replaced and after and not after.startswith("#"):
        # Its comments would go after the new statements, and comment out
        # what follows them on the line.
        msg = (
            f"line {node.lineno} has comments inside the import and more code "
            "after it: put the import on lines of its own, then run again"
        )
        raise NeedsAHandError(msg)
    return start, end, _joined(rendered, replaced, before).encode()


def _joined(rendered: list[str], replaced: str, before: str) -> str:
    """Return the statements an import becomes, where the old one was.

    Each on a line of its own at the indent of the old one. After something
    else on the line, like `if enabled: from ...`, on that same line: a new
    line would leave the suite. Comments inside the parentheses of the old
    import, like the ones that quiet the linters on an import inside a
    function, go along.
    """
    comments = " ".join(re.findall(r"#[^\n]*", replaced))
    suffix = f"  {comments}" if comments else ""
    if before.strip():
        return "; ".join(rendered) + suffix
    return f"\n{before}".join(line + suffix for line in rendered)


# Names and paths in text.


def _rewrite_names(text: str) -> str:
    """Return text with dotted names and paths of moved modules rewritten."""
    for entry in _moves():
        # Most files name no moved module at all; finding that out with one
        # plain search keeps a run over the whole repository short.
        if entry.old.rpartition(".")[2] not in text:
            continue

        # A dotted name stands on its own; a path may come after `./`,
        # `../` or a folder, like `../../custom_components/spook/xray.py`.
        for old, new, before, after in (
            (entry.old, entry.new, r"(?<![A-Za-z0-9_./])", r"(?![A-Za-z0-9_])"),
            (
                entry.old.replace(".", "/") + ("/" if entry.is_folder else ".py"),
                entry.new.replace(".", "/") + ("/" if entry.is_folder else ".py"),
                r"(?<![A-Za-z0-9_])",
                "",
            ),
        ):
            pattern = re.compile(before + re.escape(old) + after)

            def _replace(match: re.Match[str], old: str = old, new: str = new) -> str:
                return (
                    match.group(0)
                    if _is_new_name(match.string, match, old, new)
                    else new
                )

            text = pattern.sub(_replace, text)
    return text


def _is_new_name(text: str, match: re.Match[str], old: str, new: str) -> bool:
    """Return if a match of an old name is in fact a new one.

    A module that became a package of the same name (`xray` became
    `xray.model`) still matches as `xray`: in `xray.model`, and in
    `xray.links.hue`, where what follows is a module of the new package.
    And as where a `from ... import` reads from: the imports are rewritten
    before this, and know which one they mean.

    On its own, like the `sys.modules` key `"custom_components.spook.xray"`,
    it is the old module. The new package holds nothing but a docstring, so
    nothing has a reason to name it.
    """
    if text.startswith(new, match.start()):
        return True
    rest = text[match.end() :]
    if new.startswith(f"{old}.") and re.match(r"(?:[ \t]|\\\n)+import\b", rest):
        return True
    following = re.match(r"\.([A-Za-z_][A-Za-z0-9_]*)", rest)
    return following is not None and _is_module(f"{old}.{following.group(1)}")


def _split_paths(path: Path, source: str) -> list[str]:
    """Return the file names of moved modules a Python file joins to a folder.

    `SPOOK / "lint_rules.py"` names a module no matching can find. Write it
    whole, `ROOT / "custom_components/spook/lint_rules.py"`, and `rewrite`
    takes it along.
    """
    names = {
        f"{entry.old.rpartition('.')[2]}.py"
        for entry in _moves()
        if not entry.is_folder
    }
    return [
        f"{path.relative_to(ROOT)}:{node.lineno}: {node.value!r} is half a path "
        "to a moved module, write the path whole"
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Constant) and node.value in names
    ]


# Commands.


def _tracked_files() -> list[Path]:
    """Return the files git knows, that may hold a reference."""
    listed = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.splitlines()
    return [
        ROOT / name
        for name in listed
        if name not in LEFT_ALONE
        and not name.startswith(SKIPPED_FOLDERS)
        and (name.endswith(".py") or Path(name).suffix in TEXT_SUFFIXES)
        and (ROOT / name).is_file()
        and not (ROOT / name).is_symlink()
    ]


def rewrite() -> tuple[list[Path], list[str]]:
    """Rewrite every reference to a moved module.

    Returns what changed, and what needs a hand.
    """
    changed: list[Path] = []
    problems: list[str] = []
    for path in _tracked_files():
        before = path.read_text(encoding="utf-8")
        after = before
        if path.suffix == ".py":
            after = _rewrite_imports(path, after, problems)
            problems.extend(_split_paths(path, after))
        after = _rewrite_names(after)
        if after != before:
            path.write_text(after, encoding="utf-8")
            changed.append(path)
    return changed, problems


def check() -> list[str]:
    """Return every place that still names a module by its old name."""
    found: list[str] = []
    for path in _tracked_files():
        text = path.read_text(encoding="utf-8")
        if path.suffix == ".py":
            rewritten = _rewrite_names(_rewrite_imports(path, text, found))
            found.extend(_split_paths(path, text))
        else:
            rewritten = _rewrite_names(text)
        if rewritten == text:
            continue
        # An import may become more lines, or fewer: line up what changed,
        # not the lines at the same number.
        lines = text.splitlines()
        changes = SequenceMatcher(None, lines, rewritten.splitlines(), autojunk=False)
        found.extend(
            f"{path.relative_to(ROOT)}:{number + 1}: {lines[number].strip()}"
            for kind, first, last, _, _ in changes.get_opcodes()
            if kind in {"replace", "delete"}
            for number in range(first, last)
        )
    return found


def move_files() -> None:
    """Run `git mv` for every listed move that has not happened yet."""
    for entry in _listed():
        old, new = _path_of(entry.old), _path_of(entry.new)
        if not entry.is_folder:
            old, new = old.with_suffix(".py"), new.with_suffix(".py")
        if not _still_there(entry):
            continue
        # `git mv` into a folder that exists puts the folder *inside* it. A
        # left over `__pycache__` is enough to make one.
        if new.exists():
            sys.exit(f"{new.relative_to(ROOT)} is in the way, remove it first.")
        if not (new.parent / "__init__.py").is_file():
            sys.exit(f"{new.parent.relative_to(ROOT)} has no __init__.py yet.")
        subprocess.run(["git", "mv", str(old), str(new)], cwd=ROOT, check=True)  # noqa: S603, S607


def main() -> None:
    """Run the command asked for."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("mv", "rewrite", "check"))
    command = parser.parse_args().command

    if command == "mv":
        move_files()
        return

    if command == "rewrite":
        changed, problems = rewrite()
        for path in changed:
            print(path.relative_to(ROOT))  # noqa: T201
        if problems:
            print("\nNeeds a hand:\n" + "\n".join(problems))  # noqa: T201
            sys.exit(1)
        return

    if found := check():
        print("\n".join(found))  # noqa: T201
        sys.exit(1)


if __name__ == "__main__":
    main()
