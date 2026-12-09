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
  Line breaks between tags are kept, never added or removed.
- Line breaks inside a tag are the formatter's: a tag that fits in 80
  columns is one line, whatever it was. A longer one that starts a line
  is wrapped, its `{{` and `}}` on lines of their own, and broken where
  it binds loosest: before `if` and `else` of a choice, then before
  `or`, then `and`, then comparing, adding, `~` and multiplying (when
  what follows has filters or is long), then before every `|` filter,
  indented one step.
  Still too long, the longest brackets get one item per line. A
  `{% if %}`, `{% elif %}`, `{% set x = %}` and `{% for x in %}` keep
  their head on the first line. A tag after text on its line is only
  wrapped when it would not fit on a line of its own either. One with
  nowhere to break that would not fit on a line of its own stays put.
- Comments, `{% raw %}` blocks and the text between tags stay as written.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cache
from itertools import pairwise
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

# The tool that formats a template, for what sends an assistant to it.
FORMAT_TEMPLATE = "spook__format_template"

INDENT = "  "
WIDTH = 80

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

# Where a long expression breaks, loosest first, the way Jinja binds them:
# a choice, `or`, `and`, comparing, adding, joining with `~`, multiplying,
# then filters. Each is a kind of token and the values it has.
_FILTER = frozenset({"|"})
_OPERATORS = (
    frozenset({"==", "!=", "<", ">", "<=", ">="}),
    frozenset({"+", "-"}),
    frozenset({"~"}),
    frozenset({"*", "/", "//", "%"}),
)
_BREAKS = (
    ("name", frozenset({"if", "else"})),
    ("name", frozenset({"or"})),
    ("name", frozenset({"and"})),
    *(("operator", operators) for operators in _OPERATORS),
    ("operator", _FILTER),
)
# An operator with something this short after it, and without filters,
# stays on the line before it: `| count == 6`, `) / 3`.
_SHORT_OPERAND = 30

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


@dataclass(slots=True)
class _Tokens:
    """The tokens inside a tag: as Jinja lexed them, as written, and the space before each."""

    lexed: list[tuple[str, str]]
    words: list[str]
    spaces: list[str]

    def joined(self, start: int, stop: int, breaks: dict[int, str]) -> str:
        """Return a span of the tokens as text, broken where asked."""
        pieces = [self.words[start]] if start < stop else []
        for index in range(start + 1, stop):
            if index in breaks:
                pieces.append("\n" + breaks[index])
            else:
                pieces.append(self.spaces[index])
            pieces.append(self.words[index])
        return "".join(pieces)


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

    try:
        same = renders_the_same(template, formatted)
    # Comparing builds the repr of both trees, which can run too deep on a
    # long chain, or refuse a huge number written in hex. Not sure, then.
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        return template
    if not same:
        return template

    return formatted


def renders_the_same(first: str, second: str) -> bool:
    """Return whether two templates parse to the same tree, and so render the same.

    The line numbers are not compared: only error messages carry them.
    """
    environment = _environment()
    try:
        return repr(environment.parse(first)) == repr(environment.parse(second))
    # The lexer turns a number into an int, which Python refuses past 4300
    # digits, and a deep enough template runs out of stack.
    except RecursionError, TemplateSyntaxError, ValueError:
        return False


def parse_error(template: str) -> str | None:
    """Return why Home Assistant cannot parse a template, or None when it can."""
    try:
        _environment().parse(template)
    except TemplateSyntaxError as err:
        return f"line {err.lineno}: {err.message}"
    except RecursionError:
        return "nested too deep to read"
    except ValueError as err:
        return str(err)
    return None


def _format(template: str) -> str:
    """Return a template in house style, unchecked."""
    # A template that does not parse is not ours to touch.
    _environment().parse(template)

    return "".join(_formatted(_split(template)))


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


def _format_tag(part: _Part, line: str) -> str:
    """Return one `{{ }}` or `{% %}` tag in house style.

    `line` is what comes before the tag on its line, to know whether it
    fits, and how deep a wrapped tag is indented.
    """
    begin, inside, end = _lexed(part.source)
    lexed = [token for token in inside if token[0] != TOKEN_WHITESPACE]
    if not lexed:
        return begin + (" " if inside else "") + end

    tokens = _Tokens(
        lexed,
        [_quoted(value) if kind == "string" else value for kind, value in lexed],
        _spaces(lexed),
    )
    one_line = f"{begin} {tokens.joined(0, len(lexed), {})} {end}"
    if len(line) + len(one_line) <= WIDTH:
        return one_line

    head = _head(part.kind, lexed)
    if head is None or head == len(lexed):
        return one_line

    # Wrapped, the tag is indented from the line it starts on.
    margin = line[: len(line) - len(line.lstrip())]
    indent = margin + INDENT

    # A tag after text on its line, like a value in a sentence, stays in
    # the sentence, unless it is too long for a line of its own anyway.
    if line.strip() and len(indent) + len(tokens.joined(head, len(lexed), {})) <= WIDTH:
        return one_line

    breaks = _breaks(tokens, (head, len(lexed)), indent, len(indent))
    body = tokens.joined(head, len(lexed), breaks)
    if not breaks and len(indent) + len(body) > WIDTH:
        # Nowhere to break, and too long for a line of its own: lines of
        # their own for `{{` and `}}` alone make it longer, not easier to read.
        return one_line

    opening = f"{begin} {tokens.joined(0, head, {})}" if head else begin
    return f"{opening}\n{indent}{body}\n{margin}{end}"


def _head(kind: str, tokens: list[tuple[str, str]]) -> int | None:
    """Return how many tokens of a tag stay on its first line, or None to not wrap.

    Nothing of a `{{ }}`. The name of an `{% if %}` and `{% elif %}`, and
    up to the `=` of a `{% set %}` and the `in` of a `{% for %}`. Other
    block tags are not wrapped.
    """
    if kind == "variable":
        return 0

    name = tokens[0][1]
    if name in {"if", "elif"}:
        return 1
    until = {"set": ("operator", "="), "for": ("name", "in")}.get(name)
    if until is None:
        return None
    for index in _top_level(tokens, 0, len(tokens)):
        if tokens[index] == until:
            return index + 1
    return None


def _breaks(
    tokens: _Tokens,
    span: tuple[int, int],
    indent: str,
    column: int,
) -> dict[int, str]:
    """Return where tokens of a span break, and the indentation after each break.

    Nothing when the span fits from its column. Otherwise at the loosest
    kind of break the span has outside brackets, every one of them, and
    the pieces in between broken further when they are still too long.
    Without any, the longest brackets get one item per line.
    """
    start, stop = span
    if column + len(tokens.joined(start, stop, {})) <= WIDTH:
        return {}

    top_level = _top_level(tokens.lexed, start, stop)
    for kind, values in _BREAKS:
        cuts = _cuts(tokens, top_level, (start, stop), (kind, values))
        if not cuts:
            continue

        # A filter hangs under what it filters; everything else lines up
        # with what it joins.
        after_cut = indent + INDENT if values is _FILTER else indent
        breaks = dict.fromkeys(cuts, after_cut)
        for number, piece in enumerate(pairwise([start, *cuts, stop])):
            if number == 0:
                breaks |= _breaks(tokens, piece, indent, column)
            else:
                breaks |= _breaks(tokens, piece, after_cut, len(after_cut))
        return breaks

    return _bracket_breaks(tokens, top_level, indent)


def _cuts(
    tokens: _Tokens,
    top_level: list[int],
    span: tuple[int, int],
    breaking: tuple[str, frozenset[str]],
) -> list[int]:
    """Return where a span breaks at one kind of break, outside its brackets."""
    start, stop = span
    kind, values = breaking
    lexed = tokens.lexed
    cuts = [
        index
        for index in top_level
        if index > start
        and lexed[index][0] == kind
        and lexed[index][1] in values
        and lexed[index - 1][1] != "."
        # A sign is not an operator between two things: `x * -1`.
        and not (kind == "operator" and _starts_operand(lexed[index - 1]))
    ]
    if not cuts or values not in _OPERATORS:
        return cuts

    ends = [*cuts[1:], stop]
    return [
        cut
        for cut, end in zip(cuts, ends, strict=True)
        if _worth_a_line(tokens, cut, end)
    ]


def _worth_a_line(tokens: _Tokens, operator: int, stop: int) -> bool:
    """Return whether an operator starts a line: what comes after has filters, or is long.

    Filters bind tighter than any operator, so breaking before every `|`
    on both sides of one would read as if it filtered the whole.
    """
    operand = (operator + 1, stop)
    if len(tokens.joined(*operand, {})) > _SHORT_OPERAND:
        return True
    return any(
        tokens.lexed[index] == ("operator", "|")
        for index in _top_level(tokens.lexed, *operand)
    )


def _bracket_breaks(
    tokens: _Tokens, top_level: list[int], indent: str
) -> dict[int, str]:
    """Return the breaks that put the items of the longest brackets on lines of their own."""
    lexed = tokens.lexed
    pairs = [
        (index, _closer_of(lexed, index))
        for index in top_level
        if lexed[index][0] == "operator" and lexed[index][1] in _OPENING
    ]
    pairs = [(opener, closer) for opener, closer in pairs if closer - opener > 1]
    if not pairs:
        return {}

    opener, closer = max(pairs, key=lambda pair: pair[1] - pair[0])
    inner = indent + INDENT
    commas = [
        index
        for index in _top_level(lexed, opener + 1, closer)
        if lexed[index] == ("operator", ",")
    ]
    bounds = [opener + 1, *(comma + 1 for comma in commas if comma + 1 < closer)]
    breaks = dict.fromkeys(bounds, inner)
    breaks[closer] = indent

    for item_start, item_stop in zip(bounds, [*bounds[1:], closer], strict=True):
        breaks |= _breaks(tokens, (item_start, item_stop), inner, len(inner))
    return breaks


def _top_level(tokens: list[tuple[str, str]], start: int, stop: int) -> list[int]:
    """Return the indexes of a span's tokens that are outside any brackets in it."""
    depth = 0
    found = []
    for index in range(start, stop):
        kind, value = tokens[index]
        if kind == "operator" and value in _CLOSING:
            depth -= 1
        if depth == 0:
            found.append(index)
        if kind == "operator" and value in _OPENING:
            depth += 1
    return found


def _closer_of(tokens: list[tuple[str, str]], opener: int) -> int:
    """Return the index of the bracket that closes the one at an index."""
    depth = 0
    for index in range(opener, len(tokens)):
        kind, value = tokens[index]
        if kind == "operator" and value in _OPENING:
            depth += 1
        elif kind == "operator" and value in _CLOSING:
            depth -= 1
            if depth == 0:
                return index
    raise _Unsure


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


def _spaces(tokens: list[tuple[str, str]]) -> list[str]:
    """Return the space before every token of a tag, in house style, all on one line."""
    spaces: list[str] = []
    previous: tuple[str, str] | None = None
    previous_is_unary = False
    brackets: list[str] = []

    for kind, value in tokens:
        spaces.append(
            _space_between(previous, (kind, value), brackets, previous_is_unary)
        )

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

    return spaces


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


def _formatted(parts: list[_Part]) -> list[str]:
    """Return the parts in house style, left to right.

    The whitespace a `-` strips is indented to its block. Only whitespace
    that holds a line break is touched, and only when a tag next to it
    strips it: Jinja throws it away, so it is not output.
    """
    depth = 0
    pieces: list[str] = []
    line = ""

    for index, part in enumerate(parts):
        name = _tag_name(part.source) if part.kind == "block" else ""
        if name.startswith("end") or name in _MIDDLE_TAGS:
            depth = max(depth - 1, 0)

        if part.kind in {"variable", "block"}:
            piece = _format_tag(part, line)
        elif part.kind == "text":
            before = parts[index - 1] if index else None
            after = parts[index + 1] if index + 1 < len(parts) else None
            piece = _reindented_text(part.source, before, after, depth)
        else:
            piece = part.source

        if name in _MIDDLE_TAGS or (name and _opens_a_block(name, part.source)):
            depth += 1

        pieces.append(piece)
        line = (line + piece).rsplit("\n", 1)[-1]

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
    if name != "set":
        return False

    # `{% set x %}...{% endset %}` is a block, `{% set x = 1 %}` is not. The
    # `=` of a keyword argument, like in `{% set x | replace(old='a') %}`,
    # sits in brackets, so those go first.
    outside = re.sub(r"(['\"]).*?\1", "", source[2:-2])
    while (inner := _BRACKETED.sub("", outside)) != outside:
        outside = inner
    return _ASSIGNMENT.search(outside) is None


# The innermost brackets of an expression, and an `=` that is not part of
# a comparison like `==`, `!=`, `<=` or `>=`.
_BRACKETED = re.compile(r"\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}")
_ASSIGNMENT = re.compile(r"(?<![=!<>])=(?!=)")
