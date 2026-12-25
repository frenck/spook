import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri } from "vscode";

import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { ThingNotes } from "../../../src/editor/home/thing-notes.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";

// Escapes the way VS Code does.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {};
  export class Range {
    constructor(start, end) { this.start = start; this.end = end; }
  }
  export class Hover {
    constructor(contents, range) { this.contents = contents; this.range = range; }
  }
  export class MarkdownString {
    constructor(value) { this.value = value; }
    appendText(text) {
      this.value += text
        .replace(/[\\\\\`*_{}[\\]()#+\\-!~]/g, "\\\\$&")
        .replace(/\\n/g, "\\n\\n");
      return this;
    }
    appendMarkdown(text) { this.value += text; return this; }
  }
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { notesMarkdown, registerNoteHover } =
  await import("../../../src/editor/hover/note-hover.ts");
hooks.deregister();

const written = new Date("2026-12-03T10:00:00Z");
const found: ThingNotes = {
  total: 1,
  notes: [
    {
      text: "The reading lamp",
      writtenBy: "Anna",
      writtenAt: written,
      possible: false,
    },
  ],
};

const text = `alias: Hall
actions:
  - alias: Lamp
    action: light.turn_on
    target:
      entity_id: light.hall
      area_id: study
`;

type Shown = { contents: { value: string }; range: unknown } | undefined;

function fixture(options: {
  notes?: (kind: string, id: string) => Promise<ThingNotes | undefined>;
  supported?: boolean;
  isNew?: boolean;
  known?: string[];
}) {
  const { notes = async () => found, supported = true, isNew } = options;
  const { known = ["light.hall", "study", "automation.hall"] } = options;
  const asked: string[] = [];
  const state = { current: true };
  const data = {
    notesOn: supported
      ? (kind: string, id: string) => {
          asked.push(kind + " " + id);
          return notes(kind, id);
        }
      : undefined,
    targets: async () => ({
      lookup: (_: string, id: string) =>
        known.includes(id) ? { id, name: "Name of " + id } : undefined,
    }),
    entities: async () => [],
  };
  const doc = {
    uri: {} as Uri,
    getText: () => text,
    offsetAt: (position: number) => position,
    positionAt: (offset: number) => offset,
  };
  let provider!: {
    provideHover(...args: unknown[]): Promise<Shown>;
  };
  languages.registerHoverProvider = (_: unknown, own: typeof provider) => {
    provider = own;
  };
  registerNoteHover(
    (async () => ({
      data,
      get refs() {
        assert.ok(supported, "a home without notes needs no references");
        return targetReferences(text, "automation");
      },
      templates: [],
      current: () => state.current,
    })) as unknown as Parameters<typeof registerNoteHover>[0],
    () =>
      ({
        kind: "automation",
        isNew,
        ref: { kind: "automation", id: "automation.hall" },
      }) as unknown as Draft,
  );
  return {
    asked,
    state,
    hover: (needle: string) =>
      provider.provideHover(doc, text.indexOf(needle) + 1, {}),
  };
}

test("a thing shows its notes, and its name tells whose they are", async () => {
  const h = fixture({});
  const shown = await h.hover("light.hall");
  assert.match(
    shown!.contents.value,
    /^\$\(note\) \*\*Spook notes about Name of light\.hall\*\*\n\nThe reading lamp\n\n_Written by Anna on Dec 3, 2026_$/,
  );
  await h.hover("study");
  assert.equal(await h.hover("light.turn_on"), undefined);
  assert.deepEqual(h.asked, ["entity light.hall", "area study"]);
});

test("the alias shows the notes on the automation itself", async () => {
  const h = fixture({});
  for (const needle of ["alias: Hall", "Hall"]) {
    const shown = await h.hover(needle);
    assert.match(shown!.contents.value, /not part of the YAML/);
  }
  // The name of a step is not the name of the automation.
  assert.equal(await h.hover("Lamp"), undefined);
  assert.deepEqual(new Set(h.asked), new Set(["entity automation.hall"]));

  // Nobody can have written about what is not in the home yet.
  assert.equal(await fixture({ isNew: true }).hover("Hall"), undefined);
});

test("only what the home knows is asked about", async () => {
  const h = fixture({ known: [] });
  assert.equal(await h.hover("light.hall"), undefined);
  assert.deepEqual(h.asked, []);
});

test("without notes, or without an answer, there is no hover", async () => {
  for (const options of [
    { supported: false },
    { notes: async () => undefined },
    {
      notes: async () => {
        throw new Error("away");
      },
    },
  ])
    assert.equal(await fixture(options).hover("light.hall"), undefined);
});

test("notes that take too long are left for the next time", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer!: (notes: ThingNotes) => void;
  const h = fixture({
    notes: () => new Promise((resolve) => (answer = resolve)),
  });
  const pending = h.hover("light.hall");
  await new Promise(setImmediate);
  t.mock.timers.tick(2000);
  assert.equal(await pending, undefined);
  answer(found);
});

test("notes of a home that went away meanwhile are not shown", async () => {
  const h = fixture({
    notes: async () => {
      h.state.current = false;
      return found;
    },
  });
  assert.equal(await h.hover("light.hall"), undefined);
});

test("two notes at most, and the count of the others", () => {
  const [note] = found.notes;
  const notes = [note, { ...note, text: "Two" }, { ...note, text: "Three" }];
  const { value } = notesMarkdown({ total: 5, notes }, "Hall");
  assert.match(value, /Two[^]*And 3 more\.$/);
  assert.doesNotMatch(value, /Three/);
});

test("say what is known about who wrote it, and no more", () => {
  const show = (note: Partial<ThingNotes["notes"][0]>) =>
    notesMarkdown(
      { total: 1, notes: [{ text: "Text", possible: false, ...note }] },
      "Hall",
    ).value;
  assert.match(show({}), /\n\nText$/);
  assert.match(show({ writtenAt: written }), /_Written on Dec 3, 2026_$/);
  assert.match(
    show({ writtenAt: written, changedBy: "Bert", changedAt: written }),
    /_Written on Dec 3, 2026 · Changed by Bert on Dec 3, 2026_$/,
  );
  assert.match(show({ possible: true }), /another entity that had this ID/);
});

test("what somebody wrote stays text", () => {
  const { value } = notesMarkdown(
    {
      total: 1,
      notes: [
        {
          text: "[x](command:spook.publish) <https://a.example> www.b.example\nme@c.example **bold** $(alert)",
          writtenBy: "[Anna](https://d.example)",
          writtenAt: written,
          possible: false,
        },
      ],
    },
    "Hall",
  );
  assert.doesNotMatch(value, /\]\(|(?<!\\):\/\/|www\.|[^\\]@|\*\*bold/);
});
