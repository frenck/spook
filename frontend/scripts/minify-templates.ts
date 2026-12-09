/**
 * Takes the indentation and the comments out of Lit's templates.
 *
 * The minifier leaves the inside of a template literal alone: it cannot know
 * what the text means. So every `css`, `html` and `svg` template reached the
 * bundle the way it is written, every line indented, every comment in. That
 * is a good part of what every page downloads, for nothing a browser shows.
 *
 * What changes is only what makes no difference where it ends up:
 *
 * - In `css`: comments go, whitespace shrinks to one space, and none is left
 *   next to `{`, `}`, `;` or `,`, after a `:`, or at either end of the
 *   template. A space anywhere else can be a descendant combinator, so it
 *   stays. The `;` before a `}` goes too.
 * - In `html` and `svg`: whitespace with a line break in it becomes one
 *   space. A browser draws the two the same, unless something is shown with
 *   `white-space: pre` and its kin, and nothing in the bundle is.
 *
 * One piece of a template at a time, the text between two `${}`, so what an
 * expression puts in never meets the text around it. Only tags imported
 * from `lit`, under their own name.
 */
import { parseAst, type Plugin } from "vite";

const TAGS = ["css", "html", "svg"] as const;
type Tag = (typeof TAGS)[number];

/**
 * A piece of a template as the parser has it. Its span takes in what is
 * around it: the backtick or `}` before, the backtick or `${` after.
 */
interface Quasi {
  start: number;
  end: number;
  tail: boolean;
  value: { raw: string };
}

interface Found {
  tag: Tag;
  quasis: Quasi[];
}

// A quoted string is text people see, like `content: "a; b"`, and a comment
// can hold a quote: both are found in one go, left to right. Comments go,
// strings are put aside and come back as they were. So does a hex escape
// with the whitespace that ends it, like `\31 ` in `.\31 0`: that space is
// part of the escape, and the one after it a combinator.
const CSS_COMMENT_OR_STRING =
  /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\\[0-9a-fA-F]{1,6}(?:\r\n|\s)?/g;
// A character of private use marks where a string was: CSS has none.
const PUT_ASIDE = /\uE000(\d+)\uE000/g;

// No whitespace after a backslash is touched: there it is part of an escape.
const WHITESPACE = /(?<!\\)\s+/g;
const AROUND_PUNCTUATION = /(?<!\\) ?([{};,]) ?/g;
const AFTER_COLON = /(?<!\\): /g;
const LAST_SEMICOLON = /(?<!\\);}/g;
// A `${` that is no escaped `\${`: an even number of backslashes before it.
const WORD_CHARACTER = /[\w-]/;
// An odd number of backslashes at the end.
const ESCAPING_END = /(?:^|[^\\])\\(?:\\\\)*$/;
const OPEN_INTERPOLATION = /(?:^|[^\\])(?:\\\\)*\$\{/;
const LINE_BREAK = /(?<!\\)[^\S\n]*\n\s*/g;

/**
 * One piece of a `css` template, smaller. The first piece starts the
 * template, the last one ends it.
 */
export function minifyCss(text: string, first = true, last = true): string {
  const strings: string[] = [];
  let minified = text
    .replace(CSS_COMMENT_OR_STRING, (found, at: number, whole: string) => {
      // A comment between two words keeps them two: `@media/**/screen`.
      if (found.startsWith("/*")) {
        return WORD_CHARACTER.test(whole[at - 1] ?? "") &&
          WORD_CHARACTER.test(whole[at + found.length] ?? "")
          ? " "
          : "";
      }
      strings.push(found);
      return `\uE000${strings.length - 1}\uE000`;
    })
    .replace(WHITESPACE, " ")
    .replace(AROUND_PUNCTUATION, "$1")
    .replace(AFTER_COLON, ":")
    .replace(LAST_SEMICOLON, "}");

  if (first) {
    minified = minified.trimStart();
  }
  if (last) {
    minified = minified.trimEnd();
  }
  minified = minified.replace(PUT_ASIDE, (_, index) => strings[Number(index)]);

  // This is the raw text of a JavaScript template. Taking out a space or a
  // comment can bring a `$` next to a `{`, like `.price$ {`, and open a `${`
  // that was not there. A piece never holds an open one, the parser cuts the
  // template there: so any open one is new, and this piece stays as it was.
  // The same goes for a backslash left at the end, like `.a\/* */` once
  // the comment is gone: it would escape the `${` or the closing backtick
  // that comes next. A piece never ends in one of its own.
  return OPEN_INTERPOLATION.test(minified) || ESCAPING_END.test(minified)
    ? text
    : minified;
}

/**
 * Whether a string or a comment of a `css` template runs across a `${}`,
 * like `content: "${label}; b"`. Each piece is minified on its own, and
 * would not know it is inside one. Such a template is left as it is. So is
 * one with a quote or a comment that never closes: better a few bytes more
 * than text changed.
 */
export function cssCrossesExpressions(pieces: string[]): boolean {
  // The pieces are the raw source: `\\` there is one backslash to CSS. A
  // backslash means reading CSS through JavaScript's escapes, and that is
  // not worth the bytes. Spook's CSS has none.
  if (pieces.some((piece) => piece.includes("\\"))) {
    return true;
  }

  const joined = pieces.join("\uE001");
  let crosses = false;
  const rest = joined.replace(CSS_COMMENT_OR_STRING, (found) => {
    crosses ||= found.includes("\uE001");
    return "";
  });
  return crosses || /["']|\/\*/.test(rest);
}

/** One piece of an `html` or `svg` template, smaller. */
export function minifyMarkup(text: string): string {
  return text.replace(LINE_BREAK, " ");
}

type Body = ReturnType<typeof parseAst>["body"];

/** What of a tagged template is read here. */
interface TaggedTemplate {
  type: "TaggedTemplateExpression";
  tag: { type: string; name?: string };
  quasi: { quasis: Quasi[] };
}

const isTag = (name: string): name is Tag =>
  (TAGS as readonly string[]).includes(name);

/** The tags of `lit` this file imports, under their own name. */
function litTags(body: Body): Set<Tag> {
  const tags = new Set<Tag>();

  for (const node of body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== "lit") {
      continue;
    }

    for (const specifier of node.specifiers) {
      if (
        specifier.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier" &&
        isTag(specifier.imported.name) &&
        specifier.local.name === specifier.imported.name
      ) {
        tags.add(specifier.imported.name);
      }
    }
  }

  return tags;
}

/** What of a node of the syntax tree is read for the names it declares. */
interface SyntaxNode {
  type?: string;
  name?: string;
  id?: SyntaxNode | null;
  params?: SyntaxNode[];
  param?: SyntaxNode | null;
  properties?: SyntaxNode[];
  argument?: SyntaxNode;
  value?: SyntaxNode;
  elements?: (SyntaxNode | null)[];
  left?: SyntaxNode;
  parameter?: SyntaxNode;
}

/**
 * Every name the file declares itself, anywhere: a variable, a parameter, a
 * function, a class. One of them called like a tag of `lit`, and that tag
 * is not Lit's everywhere in the file: it is left alone in all of it.
 */
function declaredNames(node: unknown, names: Set<string>): void {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      declaredNames(child, names);
    }
    return;
  }

  const current = node as SyntaxNode;
  switch (current.type) {
    case "ImportDeclaration":
      return;
    case "VariableDeclarator":
      patternNames(current.id, names);
      break;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      patternNames(current.id, names);
      for (const parameter of current.params ?? []) {
        patternNames(parameter, names);
      }
      break;
    case "ClassDeclaration":
    case "ClassExpression":
      patternNames(current.id, names);
      break;
    case "CatchClause":
      patternNames(current.param, names);
      break;
  }

  for (const [key, value] of Object.entries(current)) {
    if (key !== "type" && value && typeof value === "object") {
      declaredNames(value, names);
    }
  }
}

/** The names a pattern binds, like `{ a, b: [c] }` or `d = 1`. */
function patternNames(
  pattern: SyntaxNode | null | undefined,
  names: Set<string>,
): void {
  switch (pattern?.type) {
    case "Identifier":
      if (pattern.name) {
        names.add(pattern.name);
      }
      break;
    case "ObjectPattern":
      for (const property of pattern.properties ?? []) {
        patternNames(
          property.type === "RestElement" ? property.argument : property.value,
          names,
        );
      }
      break;
    case "ArrayPattern":
      for (const element of pattern.elements ?? []) {
        patternNames(element, names);
      }
      break;
    case "AssignmentPattern":
      patternNames(pattern.left, names);
      break;
    case "RestElement":
      patternNames(pattern.argument, names);
      break;
    case "TSParameterProperty":
      patternNames(pattern.parameter, names);
      break;
  }
}

/** Every template with one of those tags, nested ones too. */
function findTemplates(node: unknown, tags: Set<Tag>, found: Found[]): void {
  if (!node || typeof node !== "object") {
    return;
  }

  const { type } = node as { type?: unknown };
  if (type === "TaggedTemplateExpression") {
    const { tag, quasi } = node as TaggedTemplate;
    if (
      tag.type === "Identifier" &&
      tag.name &&
      isTag(tag.name) &&
      tags.has(tag.name)
    ) {
      found.push({ tag: tag.name, quasis: quasi.quasis });
    }
  }

  for (const value of Object.values(node)) {
    findTemplates(value, tags, found);
  }
}

/** The source with its Lit templates made smaller, or nothing to change. */
export function minifyTemplates(
  code: string,
  filename: string,
): string | undefined {
  if (!/\b(css|html|svg)`/.test(code)) {
    return undefined;
  }

  const { body } = parseAst(code, { lang: "ts" }, filename);
  const tags = litTags(body);
  const declared = new Set<string>();
  declaredNames(body, declared);
  for (const tag of tags) {
    if (declared.has(tag)) {
      tags.delete(tag);
    }
  }
  if (!tags.size) {
    return undefined;
  }

  const found: Found[] = [];
  findTemplates(body, tags, found);

  const pieces = found
    .filter(
      ({ tag, quasis }) =>
        tag !== "css" ||
        !cssCrossesExpressions(quasis.map((quasi) => quasi.value.raw)),
    )
    .flatMap(({ tag, quasis }) =>
      quasis.map((quasi, index) => ({
        start: quasi.start + 1,
        end: quasi.end - (quasi.tail ? 1 : 2),
        raw: quasi.value.raw,
        minify: (text: string) =>
          tag === "css"
            ? minifyCss(text, index === 0, quasi.tail)
            : minifyMarkup(text),
      })),
    )
    .sort((first, second) => second.start - first.start);

  // From the end of the file back, so the offsets still ahead stay right.
  let result = code;
  for (const { start, end, raw, minify } of pieces) {
    // The parser counts in what `slice` counts in, until it does not. Then
    // the build stops here, not with a template cut in the wrong place. The
    // raw text of a template has its line breaks as `\n`, also in a checkout
    // with `\r\n` (Windows with `core.autocrlf`): compared like that.
    if (code.slice(start, end).replace(/\r\n?/g, "\n") !== raw) {
      throw new Error(`Could not find a template of ${filename} at ${start}.`);
    }
    result =
      result.slice(0, start) +
      minify(code.slice(start, end)) +
      result.slice(end);
  }
  return result === code ? undefined : result;
}

export function minifyLitTemplates(): Plugin {
  return {
    name: "spook-minify-templates",
    apply: "build",
    // Before TypeScript is taken out, so the tags still have their names.
    enforce: "pre",
    transform(code, id) {
      if (!/\.ts$/.test(id) || id.includes("/node_modules/")) {
        return undefined;
      }

      const minified = minifyTemplates(code, id);
      return minified === undefined ? undefined : { code: minified, map: null };
    },
  };
}
