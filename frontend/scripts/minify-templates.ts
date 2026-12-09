/**
 * Minifies the templates of the dashboard's elements: the `css` and `html`
 * literals of Lit.
 *
 * The bundler minifies the code, but a template literal is a string to it,
 * and it keeps a string as it is. So every stylesheet shipped with its
 * comments, and every template with its indentation, in the bundle every
 * page loads.
 *
 * Careful on purpose, it only takes out what no browser reads:
 *
 * - In `css`: comments, whitespace runs down to one space, and the space
 *   next to `{`, `}`, `;` and `,`. Quoted text, like `content: "  "`, stays
 *   as it is. So does a space next to a colon: `.a :hover` and `.a:hover`
 *   are not the same selector. A literal with a `${...}` in it is left alone.
 * - In `html`: a run of whitespace with a line break in it becomes one
 *   space. The browser shows such a run as one space, or as nothing between
 *   blocks, unless an element has `white-space: pre`. None of the dashboard's
 *   does: a template that needs it has to say so here first.
 */
import type { Plugin } from "vite";

const TIGHT = new Set(["{", "}", ";", ","]);

/** The styles, minified. */
export const minifyCss = (styles: string): string => {
  let out = "";
  let index = 0;

  const atGap = () =>
    /\s/.test(styles[index]) ||
    (styles[index] === "/" && styles[index + 1] === "*");

  while (index < styles.length) {
    const char = styles[index];

    // Quoted text goes through as it is, escapes and all.
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < styles.length && styles[end] !== char) {
        end += styles[end] === "\\" ? 2 : 1;
      }
      out += styles.slice(index, end + 1);
      index = end + 1;
      continue;
    }

    if (!atGap()) {
      out += char;
      index++;
      continue;
    }

    // Whitespace and comments, however many in a row, are one gap. A
    // comment alone is no whitespace: `.row/* */:hover` is `.row:hover`.
    let spaced = false;
    while (index < styles.length && atGap()) {
      if (styles[index] === "/") {
        const end = styles.indexOf("*/", index + 2);
        index = end === -1 ? styles.length : end + 2;
      } else {
        spaced = true;
        index++;
      }
    }

    // The space keeps two words apart, and goes where nothing needs it.
    const before = out[out.length - 1];
    const after = styles[index];
    if (spaced && before && after && !TIGHT.has(before) && !TIGHT.has(after)) {
      out += " ";
    }
  }

  return out;
};

/** A piece of a template, minified: indentation down to one space. */
export const minifyHtml = (template: string): string =>
  template.replace(/[ \t]*\n\s*/g, " ");

/** The parts of the parsed code this reads. */
interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface TemplateElement extends Node {
  value: { raw: string };
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string";

/** Every node of the tree, the root too. */
function* walk(node: Node): Generator<Node> {
  yield node;

  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) {
        yield* walk(child);
      }
    }
  }
}

/** One piece of code to put in place of another. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/** What to change in the code: the static parts of its templates. */
export const templateEdits = (code: string, program: Node): Edit[] => {
  const edits: Edit[] = [];

  for (const node of walk(program)) {
    const tag = node.tag as Node | undefined;
    if (
      node.type !== "TaggedTemplateExpression" ||
      tag?.type !== "Identifier"
    ) {
      continue;
    }

    const name = (tag as Node & { name: string }).name;
    const quasis = (node.quasi as Node & { quasis: TemplateElement[] }).quasis;
    const minify =
      name === "html"
        ? minifyHtml
        : name === "css" && quasis.length === 1
          ? minifyCss
          : undefined;
    if (!minify) {
      continue;
    }

    for (const quasi of quasis) {
      const raw = quasi.value.raw;
      // Where a parser puts the bounds of a piece differs. Only a piece
      // found exactly where it says it is gets changed.
      const start = code.indexOf(raw, quasi.start);
      if (start === -1 || start > quasi.start + 1) {
        continue;
      }

      const text = minify(raw);
      if (text !== raw) {
        edits.push({ start, end: start + raw.length, text });
      }
    }
  }

  return edits;
};

/** The code with the edits made, last first, so the positions hold. */
export const applyEdits = (code: string, edits: Edit[]): string =>
  [...edits]
    .sort((first, second) => second.start - first.start)
    .reduce(
      (result, edit) =>
        result.slice(0, edit.start) + edit.text + result.slice(edit.end),
      code,
    );

/**
 * The Vite plugin, for the dashboard's own sources. It runs after
 * TypeScript is gone, so the bundler's parser reads plain JavaScript.
 */
export const minifyTemplates = (): Plugin => ({
  name: "spook-minify-templates",
  apply: "build",
  transform(code, id) {
    if (!/\/dashboard\/src\/.*\.ts$/.test(id) || !/\b(css|html)`/.test(code)) {
      return null;
    }

    const edits = templateEdits(code, this.parse(code) as unknown as Node);
    return edits.length ? { code: applyEdits(code, edits), map: null } : null;
  },
});
