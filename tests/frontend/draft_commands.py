"""Every websocket command that Home Assistant and Spook can register.

Read from the source, because most integrations are not set up in a test. A
name can be written out, be a constant of that file or of another one, or be
put together from those.
"""

from __future__ import annotations

import ast
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Final

import homeassistant

if TYPE_CHECKING:
    from collections.abc import Iterator

HOME_ASSISTANT: Final = Path(homeassistant.__file__).parent
SPOOK: Final = Path(__file__).parents[2] / "custom_components" / "spook"

_TYPE_NAMES: Final = {"TYPE", "WS_TYPE", "CONF_TYPE", "ATTR_TYPE"}
_SIGNS: Final = ("websocket_command", "async_register_command", "WebSocketCommand)")

# These put the name of a list in front, like `config/label_registry/create`.
# The last word is what counts, and the gate knows these.
COLLECTION_FILES: Final = {
    "helpers/collection.py",
    "components/assist_pipeline/pipeline.py",
    "components/lovelace/__init__.py",
    "components/lovelace/resources.py",
    "base/websocket.py",
}


@cache
def _tree(file: Path) -> ast.Module:
    return ast.parse(file.read_text(encoding="utf-8"))


def _imported_from(statement: ast.ImportFrom, file: Path, root: Path) -> Path | None:
    """Find the file that an import takes its names from."""
    base = root.parent
    if statement.level:
        base = file.parents[statement.level - 1]
    target = base.joinpath(*(statement.module or "").split("."))
    for candidate in (target.with_suffix(".py"), target / "__init__.py"):
        if candidate.exists():
            return candidate
    return None


def _constant(name: str, file: Path, root: Path) -> str | None:
    """Find the text behind a name at the top of a file."""
    for statement in _tree(file).body:
        if isinstance(statement, ast.ImportFrom):
            for alias in statement.names:
                source = _imported_from(statement, file, root)
                if (alias.asname or alias.name) == name and source:
                    return _constant(alias.name, source, root)
        elif isinstance(statement, ast.Assign | ast.AnnAssign) and statement.value:
            targets = (
                statement.targets
                if isinstance(statement, ast.Assign)
                else [statement.target]
            )
            if any(isinstance(to, ast.Name) and to.id == name for to in targets):
                return _text(statement.value, file, root)
    return None


def _text(node: ast.expr, file: Path, root: Path) -> str | None:
    """Work out a text that is written, named or put together."""
    match node:
        case ast.Constant(value=str() as text):
            return text
        case ast.Name(id=name):
            return _constant(name, file, root)
        case ast.FormattedValue(value=value):
            return _text(value, file, root)
        case ast.JoinedStr(values=values):
            parts = [_text(value, file, root) for value in values]
            return None if None in parts else "".join(filter(None, parts))
    return None


def _is_type(key: ast.expr | None) -> bool:
    """Say whether this key of a schema holds the name of the command."""
    if isinstance(key, ast.Call) and key.args:
        key = key.args[0]
    if isinstance(key, ast.Constant):
        return key.value == "type"
    return isinstance(key, ast.Name) and key.id in _TYPE_NAMES


def _typed_in(schema: ast.Call) -> ast.expr:
    """Find the name of a command in its schema."""
    for part in ast.walk(schema):
        if isinstance(part, ast.Dict):
            for key, value in zip(part.keys, part.values, strict=True):
                if _is_type(key):
                    return value
    return schema


def _named_in(node: ast.AST) -> ast.expr | None:
    """Find where a piece of code names the command that it registers."""
    match node:
        case ast.ClassDef(name="SpookWebSocketCommand", body=body):
            for statement in body:
                match statement:
                    case ast.Assign(targets=[ast.Name(id="command")], value=value):
                        return value
        case ast.Call(func=ast.Name(id=called) | ast.Attribute(attr=called)):
            if called == "websocket_command":
                return _typed_in(node)
            if called == "async_register_command" and len(node.args) > 2:  # noqa: PLR2004
                return node.args[1]
    return None


def registered_commands() -> Iterator[tuple[str, str | None]]:
    """Yield where every command is registered, and its name when it is clear."""
    for root in (HOME_ASSISTANT, SPOOK):
        for file in root.rglob("*.py"):
            where = file.relative_to(root).as_posix()
            if where in COLLECTION_FILES:
                continue
            text = file.read_text(encoding="utf-8")
            if not any(sign in text for sign in _SIGNS):
                continue
            for node in ast.walk(_tree(file)):
                if named := _named_in(node):
                    yield f"{where}:{named.lineno}", _text(named, file, root)
