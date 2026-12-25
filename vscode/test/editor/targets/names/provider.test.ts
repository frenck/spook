import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { InlayHint, TextDocument } from "vscode";

import type { Away } from "../../../../src/connection/away.ts";
import { lineEnds } from "../../../../src/editor/live/line-ends.ts";
import type { registerTargetProblems } from "../../../../src/editor/targets/target-problems.ts";
import { targetReferences } from "../../../../src/editor/targets/target-references.ts";
import { home, house } from "../reach/home.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {}, workspace = {}, Uri = {};
  export const Disposable = {from: () => ({dispose() {}})};
  export class EventEmitter {
    listeners = [];
    event = (listener) => {this.listeners.push(listener)};
    fire() {for (const listener of this.listeners) listener()}
  }
  export class InlayHint {
    constructor(position, label) {this.position = position; this.label = label}
  }
  export class Range {constructor(start, end) {Object.assign(this, {start, end})}}
  export class Hover {constructor(contents) {this.contents = contents}}
  export class MarkdownString {
    constructor(value = "") {this.value = value}
    appendText(text) {this.value += text; return this}
    appendMarkdown(text) {this.value += text; return this}
  }
`);
const { languages, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerTargetNames } =
  await import("../../../../src/editor/targets/names/provider.ts");
hooks.deregister();

type Resolve = ReturnType<typeof registerTargetProblems>["resolve"];
type Provider = {
  onDidChangeInlayHints(listener: () => void): void;
  provideInlayHints(...args: unknown[]): Promise<InlayHint[] | undefined>;
  resolveInlayHint(hint: InlayHint): { tooltip?: { value: string } };
};
type Contents = { value: string; isTrusted?: unknown };

const script = `sequence:
  - action: light.turn_off
    target:
      area_id: living_room
  - action: light.turn_off
    target:
      device_id: lamp
      area_id: [attic, kitchen]
`;

function editor(start = script, connected = home()) {
  let text = start;
  let version = 1;
  let online = true;
  let shown = true;
  let away: Away | undefined;
  let provider!: Provider;
  let hovers!: {
    provideHover(
      ...args: unknown[]
    ): Promise<{ contents: Contents } | undefined>;
  };
  let changedText!: (event: object) => void;
  workspace.getConfiguration = () => ({ get: () => shown });
  workspace.onDidChangeConfiguration = () => {};
  workspace.onDidChangeTextDocument = (run: typeof changedText) => {
    changedText = run;
  };
  languages.registerInlayHintsProvider = (_: unknown, own: Provider) => {
    provider = own;
  };
  languages.registerHoverProvider = (_: unknown, own: typeof hovers) => {
    hovers = own;
  };

  const lines = () => text.split("\n");
  const doc = {
    uri: { toString: () => "spook:/script" },
    get version() {
      return version;
    },
    getText: () => text,
    offsetAt: Number,
    positionAt(offset: number) {
      const before = text.slice(0, offset).split("\n");
      return { line: before.length - 1, character: before.at(-1)!.length };
    },
    lineAt: (line: number) => ({ text: lines()[line] }),
  } as unknown as TextDocument;

  const ends = lineEnds();
  const names = registerTargetNames(
    (async () =>
      online
        ? {
            refs: targetReferences(text, "script"),
            data: connected.data,
            kind: "script",
            current: () => online,
          }
        : undefined) as unknown as Resolve,
    ends,
    () => away,
  );
  let changes = 0;
  provider.onDidChangeInlayHints(() => changes++);

  const token = {};
  const hints = async (start = 0, end = text.length) =>
    (await provider.provideInlayHints(doc, { start, end }, token)) ?? [];
  return {
    ...connected,
    doc,
    ends,
    names,
    hints,
    changes: () => changes,
    async labels(start?: number, end?: number) {
      return (await hints(start, end)).map(
        ({ position, label }) => `${position.line + 1}: ${label}`,
      );
    },
    async tooltip(index: number) {
      return provider.resolveInlayHint((await hints())[index]).tooltip?.value;
    },
    async hover(word: string) {
      const found = await hovers.provideHover(doc, text.indexOf(word), token);
      return found?.contents;
    },
    type(find: string, put: string) {
      const rangeOffset = text.indexOf(find);
      text = text.replace(find, put);
      version++;
      changedText({
        document: doc,
        contentChanges: [{ rangeOffset, rangeLength: find.length, text: put }],
      });
    },
    lose() {
      online = false;
      away = { home: "h", name: "Home", since: 0, state: "reconnecting" };
      names.refresh();
    },
    hide() {
      shown = false;
    },
  };
}

test("the number stands behind the name, or alone when the ID says enough", async () => {
  const { labels, type } = editor();
  assert.deepEqual(await labels(), [
    "4: 3 lights",
    "7: 3 lights",
    "8: no lights here",
    "8: 1 light",
  ]);
  const random = {
    ...house,
    areas: [{ id: "living_room", name: "Salon" }],
  };
  const named = editor(script, home(random));
  assert.equal((await named.labels())[0], "4: Salon · 3 lights");

  type("light.turn_off", "switch.turn_off");
  assert.equal((await labels())[0], "4: 1 switch");
});

test("a problem or a live answer goes first at the end of a line", async () => {
  const { ends, doc, labels, changes } = editor();
  await labels();

  // The list on the last line closes behind its numbers, so those are in
  // nobody's way.
  ends.claim(doc, "live", [3, 7]);
  assert.equal(changes(), 1);
  assert.deepEqual(await labels(), [
    "7: 3 lights",
    "8: no lights here",
    "8: 1 light",
  ]);

  ends.claim(doc, "live", []);
  assert.equal(changes(), 2);
  assert.equal((await labels()).length, 4);
});

test("the setting that hides the names hides the numbers", async () => {
  const { labels, hover, hide } = editor();
  hide();
  assert.deepEqual(await labels(), []);
  assert.equal(await hover("living_room"), undefined);
});

test("lines nobody looks at are not counted, and scrolling asks nothing", async () => {
  const { labels, requests } = editor();
  const from = script.indexOf("device_id");
  assert.deepEqual(await labels(from, from + 15), ["7: 3 lights"]);
  const asked = requests.length;
  await labels();
  assert.equal(requests.length, asked);
});

test("everything stays in place while the home is away, and says from when it is", async () => {
  const { labels, lose, type, tooltip, hover } = editor();
  const before = await labels();
  lose();
  assert.deepEqual(await labels(), before);
  assert.match(
    (await tooltip(0)) ?? "",
    /Reconnecting\. This is how it was at/,
  );

  type("sequence:", "alias: Off\nsequence:");
  assert.equal((await labels())[0], "5: 3 lights");
  // Nobody looked this one up.
  type("living_room", "kitchen");
  assert.equal((await labels())[0], "8: 3 lights");

  const { value } = (await hover("lamp"))!;
  assert.doesNotMatch(value, /command:/);
  assert.match(value, /This is how it was at/);
});

test("another home, or signing out, clears what the last one said", async () => {
  const { labels, lose, names } = editor();
  await labels();
  lose();
  names.forget();
  assert.deepEqual(await labels(), []);
});

test("a line that is not finished leaves the other numbers alone", async () => {
  const { labels, type } = editor();
  const before = await labels();
  type("sequence:", 'alias: "Off\nsequence:');
  assert.deepEqual(
    await labels(),
    before.map((label) => label.replace(/^\d+/, (line) => String(+line + 1))),
  );
});

test("the number follows the home, and stays when the home does not answer", async () => {
  const { labels, data, answers, names } = editor();
  await labels();
  answers["spook/editor/target_registry"] = {
    ...house,
    entities: house.entities.filter(({ id }) => id !== "light.lamp"),
  };
  data.invalidateTargets();
  names.refresh();
  assert.equal((await labels())[0], "4: 2 lights");

  delete answers["spook/editor/target_registry"];
  data.invalidateTargets();
  names.refresh();
  assert.equal((await labels())[0], "4: 2 lights");
});

test("the hover names the entities, says how many it leaves out and opens the rest", async () => {
  const { hover, tooltip, doc } = editor();
  const { value, isTrusted } = (await hover("living_room"))!;
  assert.ok(
    value.startsWith(
      "**Living room**  ·  3 lights\n\n- All lights\n- Lamp\n- Ring\n\n$(target) [",
    ),
    value,
  );
  assert.equal(await tooltip(0), value, "the number says the same");
  assert.deepEqual(isTrusted, { enabledCommands: ["spook.explainTarget"] });
  const args = /explainTarget\?([^)]*)/.exec(value)![1];
  assert.deepEqual(JSON.parse(decodeURIComponent(args)), [
    {
      uri: "spook:/script",
      version: 1,
      offset: doc.getText().indexOf("living_room"),
    },
  ]);
  // There is no list of nothing.
  assert.doesNotMatch((await hover("attic"))!.value, /command:/);

  const many = Array.from({ length: 13 }, (_, index) => ({
    id: "light.lamp_" + index,
    name: "Lamp " + index,
    area_id: "living_room",
  }));
  const long = (await editor(script, home({ ...house, entities: many })).hover(
    "living_room",
  ))!;
  assert.match(long.value, /- Lamp 9\n\n3 more are not shown\.\n/);
});
