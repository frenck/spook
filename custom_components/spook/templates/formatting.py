"""Format Home Assistant templates in one house style, without changing what they render.

The hard rule: formatting never changes what a template renders. So the
formatter only touches whitespace Jinja throws away: the spacing inside
`{{ }}` and `{% %}`, the quotes of a string, and the indentation of a
line whose whitespace a `-` strips anyway. Text outside the tags is
output, and is left alone.

Every result is checked before it is given back: Home Assistant's own
template environment parses both, and the two trees must be the same.
Jinja compiles a template from that tree, so the same tree renders the
same. When they differ, or anything cannot be read, the template comes
back untouched. When unsure, leave the text alone.

The house style:

- One space inside the delimiters: `{{ x }}`, `{%- if x -%}`. Whitespace
  control signs stay where they are.
- One space around binary operators, `|` filters included:
  `x | float(0) + 1`. None after a unary sign: `-1`, `x * -1`.
- No space inside brackets, before a comma or a colon, or around a dot.
  One after a comma, and after the colon of a dict: `{'a': 1}`. None
  around the colon of a slice: `x[1:-1]`.
- No space around `=` of a keyword argument: `round(2, mode='floor')`.
  One around the `=` of `{% set %}`.
- Single quotes, unless the text holds one, or a backslash. Single
  quotes also sit well inside the double-quoted YAML strings most
  templates live in.
- A line whose leading whitespace is stripped by a `-` is indented two
  spaces for every `{% if %}`, `{% for %}` and other block it is in.
  Line breaks are kept, never added or removed.
- Comments, `{% raw %}` blocks and the text between tags stay as written.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cache
import re

from jinja2 import TemplateSyntaxError
from jinja2.lexer import (
    TOKEN_BLOCK_BEGIN,
    TOKEN_BLOCK_END,
    TOKEN_VARIABLE_BEGIN,
    TOKEN_VARIABLE_END,
    TOKEN_WHITESPACE,
)

from homeassistant.helpers.template import TemplateEnvironment

INDENT = "  "

_RAW_BLOCK = re.compile(
    r"\{%[-+]?\s*raw\s*[-+]?%\}.*?\{%[-+]?\s*endraw\s*[-+]?%\}", re.DOTALL
)

_OPENING = {"(": ")", "[": "]", "{": "}"}
_CLOSING = {")", "]", "}"}
_BINARY = {
    "+", "-", "*", "/", "//", "%", "**", "~",
    "==", "!=", "<", ">", "<=", ">=", "|", "=",
}  # fmt: skip
# Names that are words of the language, not something called or indexed:
# `not (a or b)`, `in [1, 2]`.
_KEYWORDS = {"and", "or", "not", "in", "is", "if", "else", "elif", "for", "recursive"}

# Block tags that open a block, and the ones in the middle of one.
_OPENING_TAGS = {
    "if", "for", "macro", "call", "filter", "with", "block", "autoescape", "trans",
}  # fmt: skip
_MIDDLE_TAGS = {"elif", "else", "pluralize"}


@dataclass(slots=True)
class _Part:
    """A piece of a template: text, a tag, or something left as written."""

    kind: str  # "text", "variable", "block", "comment" or "raw"
    source: str

    @property
    def strips_after(self) -> bool:
        """Return whether this tag strips the whitespace after it."""
        return self.kind != "text" and self.source[:-2].endswith("-")

    @property
    def strips_before(self) -> bool:
        """Return whether this tag strips the whitespace before it."""
        return self.kind != "text" and self.source[2:3] == "-"


class _Unsure(Exception):  # noqa: N818 - it says what happened
    """Something the formatter does not understand well enough to touch."""


@cache
def _environment() -> TemplateEnvironment:
    """Return Home Assistant's own template environment, for parsing."""
    return TemplateEnvironment(None)


def format_template(template: str) -> str:
    """Return a template in house style, or unchanged when not sure it is the same."""
    try:
        formatted = _format(template)
    # A formatter that breaks on a template it does not know is worse than
    # one that leaves it alone. Every failure means: not sure.
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        return template

    if formatted == template:
        return template

    if not renders_the_same(template, formatted):
        return template

    return formatted


def renders_the_same(first: str, second: str) -> bool:
    """Return whether two templates parse to the same tree, and so render the same.

    The line numbers are not compared: only error messages carry them.
    """
    environment = _environment()
    try:
        return repr(environment.parse(first)) == repr(environment.parse(second))
    except TemplateSyntaxError:
        return False


def _format(template: str) -> str:
    """Return a template in house style, unchecked."""
    # A template that does not parse is not ours to touch.
    _environment().parse(template)

    parts = _split(template)
    formatted = [
        _Part(part.kind, _format_tag(part))
        if part.kind in {"variable", "block"}
        else part
        for part in parts
    ]
    return "".join(_indented(formatted))


def _split(template: str) -> list[_Part]:
    """Split a template into its text and its tags, the way Jinja does."""
    parts: list[_Part] = []
    position = 0
    text_from = 0

    while (position := template.find("{", position)) != -1:
        opener = template[position : position + 2]
        if opener not in {"{{", "{%", "{#"}:
            position += 1
            continue

        if raw := _RAW_BLOCK.match(template, position):
            kind, end = "raw", raw.end()
        elif opener == "{#":
            kind, end = "comment", template.find("#}", position + 2) + 2
            if end == 1:
                raise _Unsure
        else:
            kind = "variable" if opener == "{{" else "block"
            end = _end_of_tag(template, position, "}}" if kind == "variable" else "%}")

        if text_from < position:
            parts.append(_Part("text", template[text_from:position]))
        parts.append(_Part(kind, template[position:end]))
        position = text_from = end

    if text_from < len(template):
        parts.append(_Part("text", template[text_from:]))
    return parts


def _end_of_tag(template: str, start: int, closer: str) -> int:
    """Return where a tag ends: its closer, outside strings and brackets."""
    depth = 0
    position = start + 2
    while position < len(template):
        character = template[position]
        if character in "'\"":
            position = _end_of_string(template, position)
            continue
        if depth == 0 and template.startswith(closer, position):
            return position + 2
        if character in _OPENING:
            depth += 1
        elif character in _CLOSING:
            depth = max(depth - 1, 0)
        position += 1
    raise _Unsure


def _end_of_string(template: str, start: int) -> int:
    """Return where a string that starts at a quote ends."""
    quote = template[start]
    position = start + 1
    while position < len(template):
        if template[position] == "\\":
            position += 2
            continue
        if template[position] == quote:
            return position + 1
        position += 1
    raise _Unsure


def _format_tag(part: _Part) -> str:
    """Return one `{{ }}` or `{% %}` tag in house style."""
    begin, inside, end = _lexed(part.source)
    expression = _spaced(inside)
    if not expression:
        return begin + (" " if inside else "") + end
    return begin + _edge(inside[:1]) + expression + _edge(inside[-1:]) + end


def _lexed(tag: str) -> tuple[str, list[tuple[str, str]], str]:
    """Return the opener, the tokens inside and the closer of a tag, as Jinja lexes it."""
    tokens = [(kind, value) for _line, kind, value in _environment().lex(tag)]
    if "".join(value for _kind, value in tokens) != tag or len(tokens) < 2:  # noqa: PLR2004
        raise _Unsure

    (begin_kind, begin), *inside, (end_kind, end) = tokens
    if begin_kind not in {TOKEN_VARIABLE_BEGIN, TOKEN_BLOCK_BEGIN}:
        raise _Unsure
    if end_kind not in {TOKEN_VARIABLE_END, TOKEN_BLOCK_END}:
        raise _Unsure
    return begin, inside, end


def _spaced(tokens: list[tuple[str, str]]) -> str:
    """Return the tokens inside a tag, spaced in house style."""
    pieces: list[str] = []
    gap = ""
    previous: tuple[str, str] | None = None
    previous_is_unary = False
    brackets: list[str] = []

    for kind, value in tokens:
        if kind == TOKEN_WHITESPACE:
            gap = value
            continue

        if previous is not None and "\n" in gap:
            # A line break someone put in a long expression is kept, with
            # the indentation of the line after it.
            pieces.append(_kept_line_break(gap))
        else:
            pieces.append(
                _space_between(previous, (kind, value), brackets, previous_is_unary)
            )
        pieces.append(_quoted(value) if kind == "string" else value)

        if kind == "operator" and value in _OPENING:
            brackets.append(value)
        elif kind == "operator" and value in _CLOSING:
            if not brackets:
                raise _Unsure
            brackets.pop()

        previous_is_unary = (
            kind == "operator" and value in {"-", "+"} and _starts_operand(previous)
        )
        previous = (kind, value)
        gap = ""

    return "".join(pieces)


def _edge(tokens: list[tuple[str, str]]) -> str:
    """Return the whitespace next to a delimiter: one space, or a kept line break."""
    if tokens and tokens[0][0] == TOKEN_WHITESPACE and "\n" in tokens[0][1]:
        return _kept_line_break(tokens[0][1])
    return " "


def _kept_line_break(whitespace: str) -> str:
    """Return the line breaks of some whitespace, with the last line's indentation."""
    return "\n" * whitespace.count("\n") + whitespace.rsplit("\n", 1)[1]


def _starts_operand(previous: tuple[str, str] | None) -> bool:
    """Return whether what comes next starts a value, so a `-` there is a sign."""
    if previous is None:
        return True
    kind, value = previous
    if kind == "operator":
        return value in _BINARY or value in _OPENING or value in {",", ":"}
    return kind == "name" and value in _KEYWORDS


# One rule of the house style per return.
# pylint: disable-next=too-many-return-statements
def _space_between(  # noqa: PLR0911
    previous: tuple[str, str] | None,
    current: tuple[str, str],
    brackets: list[str],
    previous_is_unary: bool,  # noqa: FBT001
) -> str:
    """Return the space between two tokens in house style."""
    if previous is None:
        return ""

    previous_kind, previous_value = previous
    kind, value = current
    inner = brackets[-1] if brackets else None
    previous_operator = previous_value if previous_kind == "operator" else None
    operator = value if kind == "operator" else None

    if operator in _CLOSING or operator == ",":
        return ""
    if operator == "." or previous_operator == "." or previous_is_unary:
        return ""
    if previous_operator in _OPENING:
        return ""
    if operator == ":":
        return ""
    if previous_operator == ":":
        return " " if inner == "{" else ""
    if operator == "=" or previous_operator == "=":
        return "" if inner == "(" else " "
    if operator in {"(", "["}:
        calls = previous_kind in {"string", "integer", "float"} or (
            previous_kind == "name" and previous_value not in _KEYWORDS
        )
        if previous_operator in {")", "]"} or calls:
            return ""
    return " "


def _quoted(string: str) -> str:
    """Return a string literal in single quotes, when that is plainly the same."""
    if string.startswith('"') and "'" not in string and "\\" not in string:
        return "'" + string[1:-1] + "'"
    return string


def _indented(parts: list[_Part]) -> list[str]:
    """Return the parts, with the whitespace a `-` strips indented to its block.

    Only whitespace that holds a line break is touched, and only when a
    tag next to it strips it: Jinja throws it away, so it is not output.
    """
    depth = 0
    pieces: list[str] = []

    for index, part in enumerate(parts):
        if part.kind == "block":
            name = _tag_name(part.source)
            if name.startswith("end") or name in _MIDDLE_TAGS:
                depth = max(depth - 1, 0)
            pieces.append(part.source)
            if name in _MIDDLE_TAGS or _opens_a_block(name, part.source):
                depth += 1
            continue

        if part.kind != "text":
            pieces.append(part.source)
            continue

        before = parts[index - 1] if index else None
        after = parts[index + 1] if index + 1 < len(parts) else None
        pieces.append(_reindented_text(part.source, before, after, depth))

    return pieces


def _reindented_text(
    text: str,
    before: _Part | None,
    after: _Part | None,
    depth: int,
) -> str:
    """Return a text between tags, its stripped whitespace indented."""
    leading_free = before is not None and before.strips_after
    trailing_free = after is not None and after.strips_before

    if not text.strip():
        if (leading_free or trailing_free) and "\n" in text:
            return "\n" * text.count("\n") + INDENT * _depth_of(after, depth)
        return text

    start = text[: len(text) - len(text.lstrip())]
    finish = text[len(text.rstrip()) :]
    middle = text[len(start) : len(text) - len(finish)]

    if leading_free and "\n" in start:
        start = "\n" * start.count("\n") + INDENT * depth
    if trailing_free and "\n" in finish:
        finish = "\n" * finish.count("\n") + INDENT * _depth_of(after, depth)
    return start + middle + finish


def _depth_of(tag: _Part | None, depth: int) -> int:
    """Return the indentation depth of a tag that comes at a depth."""
    if tag is None or tag.kind != "block":
        return depth
    name = _tag_name(tag.source)
    if name.startswith("end") or name in _MIDDLE_TAGS:
        return max(depth - 1, 0)
    return depth


def _tag_name(source: str) -> str:
    """Return the name of a block tag, like `if` or `endfor`."""
    match = re.match(r"\{%[-+]?\s*(\w+)", source)
    return match.group(1) if match else ""


def _opens_a_block(name: str, source: str) -> bool:
    """Return whether a block tag opens a block that needs an end tag."""
    if name in _OPENING_TAGS:
        return True
    # `{% set x %}...{% endset %}` is a block, `{% set x = 1 %}` is not.
    return name == "set" and "=" not in re.sub(r"(['\"]).*?\1", "", source)
