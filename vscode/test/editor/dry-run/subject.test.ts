import assert from "node:assert/strict";
import test from "node:test";

import type { Uri } from "vscode";

import { parseMapping } from "../../../src/editor/drafts/draft.ts";
import { editor } from "./tab.ts";
import { rawAnswer, read, turnsOn } from "./told.ts";

const text = `alias: Hall
actions:
  - alias: Lamp
    action: light.turn_on
`;
const automations = `- id: "1"
  alias: Hall
  actions:
    - action: light.turn_on
- id: "2"
  alias: Stairs
  actions:
    - action: light.turn_off
`;

test("a new draft has no key a home would know", async (context) => {
  const h = editor(context);
  await h.ask(h.draft(text, { isNew: true, key: "ours" }));
  assert.equal("key" in h.requests[0], false);
  assert.equal(h.view().heading, "Hall");
});

test("an automation without a name is still one", async (context) => {
  const h = editor(context);
  await h.ask(h.draft("actions: []\n"), "actions");
  assert.equal(h.view().heading, "This automation");
});

test("in a file it is the automation the cursor is in, with its ID as the key", async (context) => {
  const h = editor(context);
  const doc = h.file(automations);
  await h.ask(doc, "light.turn_off");
  assert.deepEqual(h.requests, [
    {
      kind: "automation",
      key: "2",
      config: { alias: "Stairs", actions: [{ action: "light.turn_off" }] },
    },
  ]);
  await h.answer(rawAnswer({ steps: [turnsOn("action/0")] }));

  // It stays that one, also when others move it.
  await h.type(doc, `- id: "1"`, `- alias: First\n  actions: []\n- id: "1"`);
  await h.showLine(h.view().rows[0]);
  assert.deepEqual(h.went, [
    {
      uri: String(doc.uri),
      at: doc.text.lastIndexOf("- action: light.turn_off"),
    },
  ]);
  await h.send({ action: "again" });
  assert.equal(h.requests[1].key, "2");
});

test("a script in a file has the key above it", async (context) => {
  const h = editor(context);
  const doc = h.file("evening:\n  alias: Evening\n  sequence: []\n", "script");
  await h.ask(doc, "alias");
  assert.deepEqual(h.requests, [
    {
      kind: "script",
      key: "evening",
      config: { alias: "Evening", sequence: [] },
    },
  ]);
});

test("an automation that left its file says so, and nothing else changes", async (context) => {
  const h = editor(context);
  const doc = h.file(automations);
  await h.ask(doc, "Stairs");
  await h.answer(rawAnswer({ steps: [turnsOn("action/0")] }));
  const { result } = h.view();
  await h.type(doc, automations.slice(automations.indexOf(`- id: "2"`)), "");
  await h.send({ action: "again" });
  assert.deepEqual(h.said, [
    "Spook can no longer find this automation in the file.",
  ]);
  assert.equal(h.view().result, result);
  assert.equal(h.requests.length, 1);

  h.domains.clear();
  await h.send({ action: "again" });
  assert.match(h.said[1], /no longer linked to this home/);
});

test("a line that is not finished in a file says where", async (context) => {
  const h = editor(context);
  const doc = h.file(automations);
  await h.ask(doc, "Stairs");
  await h.answer(rawAnswer({ steps: [turnsOn("action/0")] }));
  await h.type(doc, "alias: Stairs", "alias: [Stairs");
  await h.send({ action: "again" });
  assert.equal(h.view().result, "");
  assert.equal(h.view().rows.length, 1);
  assert.throws(() => parseMapping(doc.text), {
    message: h.view().rows[0].text.join(""),
  });
  await h.showLine(h.view().rows[0]);
  assert.equal(h.went.length, 1);
});

test("where there is nothing to ask about, it says why and opens nothing", async (context) => {
  const h = editor(context);
  const asks = async (doc: Parameters<typeof h.ask>[0], at?: string) => {
    await h.ask(doc, at);
    return h.said.at(-1)!;
  };
  assert.match(
    await asks(h.draft(text, { kind: "scene" })),
    /Open an automation or script first/,
  );
  assert.match(
    await asks(h.draft(text, { home: "https://other.test/" })),
    /Connect to the home that owns this draft first/,
  );
  assert.match(
    await asks(h.file("- use_blueprint:\n    path: a.yaml\n"), "path"),
    /Place the cursor in a linked automation or script/,
  );
  await h.run();
  assert.match(h.said.at(-1)!, /Open an automation or script first/);
  await h.connect();
  await h.ask(h.draft(text));
  assert.match(h.said.at(-1)!, /Connect to Home Assistant first/);
  assert.equal(h.panels.length, 0);
  assert.equal(h.requests.length, 0);
});

test("an older Spook says what it needs", async (context) => {
  const h = editor(context, { capabilities: [] });
  const doc = h.draft(text);
  await h.ask(doc);
  assert.match(
    h.said[0],
    /needs a newer Spook in Home Assistant: trying an automation or script before it runs/,
  );
  assert.equal(h.panels.length, 0);
  assert.equal(await h.hover(doc, "Hall"), undefined);
});

test("the alias asks for what the pointer is on, not where the cursor is", async (context) => {
  const h = editor(context);
  const link = async (doc: Parameters<typeof h.hover>[0], at: string) => {
    const shown = await h.hover(doc, at);
    if (!shown) return;
    assert.match(shown.contents.value, /What Would This Do Now\?/);
    const query = /tryNow\?([^)]+)/.exec(shown.contents.value)![1];
    assert.equal(
      doc.text.slice(shown.range.start, shown.range.end),
      "alias: " + at,
    );
    return JSON.parse(decodeURIComponent(query)) as unknown[];
  };

  const doc = h.file(automations);
  await h.run(...(await link(doc, "Stairs"))!);
  assert.equal(h.requests[0].key, "2");

  // Also for one the home does not have yet, and never for a step.
  const draft = h.draft(text, { isNew: true });
  assert.ok(await link(draft, "Hall"));
  assert.equal(await link(draft, "Lamp"), undefined);
  assert.equal(await h.hover(draft, "actions"), undefined);
  assert.equal(await link(h.draft(text, { kind: "scene" }), "Hall"), undefined);
  assert.equal(
    await h.hover(doc, "Stairs", { isCancellationRequested: true }),
    undefined,
  );
  h.domains.clear();
  assert.equal(await link(doc, "Stairs"), undefined);
});

test("the answer of a script has its fields", async (context) => {
  const h = editor(context);
  await h.ask(h.draft("alias: Evening\nsequence: []\n", { kind: "script" }));
  await h.answer(
    rawAnswer(
      { changes: "nothing" },
      { kind: "script", fields: [{ field: "level", required: true }] },
    ),
  );
  await h.send({ action: "change", key: "field level", value: "40" });
  await h.send({ action: "again" });
  assert.deepEqual(h.requests[1].variables, { level: 40 });
  assert.equal(
    read([h.view().values[0].mark]),
    "Filled in",
    "it is not about how the home is",
  );
});

test("a difference asks about the draft at once, compared to what is saved", async (context) => {
  const h = editor(context);
  await h.compare(h.draft(text));
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].compare, true);
  assert.equal(h.requests[0].key, "187");
});

test("a suggested change is asked about with its own text", async (context) => {
  const h = editor(context);
  const uri = { toString: () => "spook-proposal://a/after.yaml" } as Uri;
  let suggested: string | undefined = text.replace("Hall", "Stairs");
  const doc = h.draft(text);
  await h.compare(doc, { uri, text: () => suggested });
  assert.equal(h.view().heading, "Stairs");
  assert.equal(h.requests[0].compare, true);
  assert.equal(h.requests[0].key, "187");
  assert.equal((h.requests[0].config as { alias: string }).alias, "Stairs");
  await h.answer(rawAnswer({ steps: [turnsOn("action/0")] }));

  // Its review is closed: the answer stays, and there is nothing to ask again.
  suggested = undefined;
  await h.send({ action: "again" });
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.said, ["This suggested change is no longer open."]);
});
