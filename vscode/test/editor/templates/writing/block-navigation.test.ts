import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {
    registerDocumentHighlightProvider(_, provider) { this.highlight = provider },
    registerDefinitionProvider(_, provider) { this.definition = provider },
    registerFoldingRangeProvider(selector, provider) {
      this.folding = provider;
      this.foldingSelector = selector;
    },
  };
  export class Disposable { static from() {} }
  export class DocumentHighlight { constructor(range) { this.range = range } }
  export const DocumentHighlightKind = { Text: 0 };
  export class FoldingRange {
    constructor(start, end, kind) { Object.assign(this, { start, end, kind }) }
  }
  export const FoldingRangeKind = { Comment: 1 };
  export class Range {
    constructor(start, end) { this.start = start; this.end = end }
  }
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve: (id, context, next) =>
    id === "vscode" ? { url: api, shortCircuit: true } : next(id, context),
});
const { registerTemplateBlocks } =
  await import("../../../../src/editor/templates/writing/block-navigation.ts");
hooks.deregister();

const token = { isCancellationRequested: false };

// Positions remember their offset. ¦ marks the cursor.
function open(marked: string, jinja = false) {
  const text = marked.replace("¦", "");
  const doc = {
    uri: "file",
    getText: () => text,
    lineAt: (line: number) => ({ text: text.split("\n")[line] }),
    offsetAt: ({ offset }: { offset: number }) => offset,
    positionAt: (offset: number) => ({
      offset,
      line: text.slice(0, offset).split("\n").length - 1,
    }),
  };
  registerTemplateBlocks(async () => ({
    text,
    start: 0,
    jinja,
    current: () => true,
  }));
  const read = ({ start, end }: Record<string, { offset: number }>) =>
    text.slice(start.offset, end.offset) + "@" + start.offset;
  return { doc, cursor: doc.positionAt(marked.indexOf("¦")), read };
}

async function highlights(marked: string, jinja = false) {
  const { doc, cursor, read } = open(marked, jinja);
  const found = await languages.highlight.provideDocumentHighlights(
    doc,
    cursor,
    token,
  );
  return found?.map((item: { range: never }) => read(item.range));
}

async function target(marked: string) {
  const { doc, cursor, read } = open(marked);
  const found = await languages.definition.provideDefinition(
    doc,
    cursor,
    token,
  );
  return found && read(found[0].targetSelectionRange);
}

test("the tags of a block light up together, in YAML and in a macro file", async () => {
  assert.deepEqual(
    await highlights("x: >\n  {% i¦f a %}\n  b\n  {% else %}\n  {% endif %}"),
    ["if@10", "else@27", "endif@40"],
  );
  // Two quotes in the file are one in the template, before the block.
  assert.deepEqual(
    await highlights("x: '{{ ''a'' }}{% if¦ b %}c{% endif %}'"),
    ["if@18", "endif@29"],
  );
  assert.deepEqual(await highlights("{% macro a() %}\n{% end¦macro %}", true), [
    "macro@3",
    "endmacro@19",
  ]);
  assert.equal(await highlights("x: >\n  {% if a¦a %}{% endif %}"), undefined);
});

test("jump from the start to the end, and from the rest to the start", async () => {
  const text = "x: >\n  {% if a %}\n  {% else %}\n  {% endif %}";
  assert.equal(await target(text.replace("if a", "i¦f a")), "endif@36");
  assert.equal(await target(text.replace("else", "el¦se")), "if@10");
  assert.equal(await target(text.replace("endif", "end¦if")), "if@10");
});

test("fold the parts of a block and long comments in a macro file", () => {
  const { doc } = open(
    "{# a\nb #}\n{% macro c() %}\n{% if d %}\n  e\n{% else %}\n  f\n{% endif %}\n{% if g %}h{% endif %}\n{% endmacro %}",
    true,
  );
  assert.deepEqual(
    languages.folding
      .provideFoldingRanges(doc)
      .map(({ start, end, kind }: Record<string, number>) => [
        start,
        end,
        ...(kind ? [kind] : []),
      ]),
    [
      [3, 4],
      [5, 6],
      [2, 8],
      [0, 1, 1],
    ],
  );
  assert.deepEqual(languages.foldingSelector, [
    { pattern: "**/custom_templates/**/*.jinja" },
    { scheme: "spook-scratch" },
  ]);
});
