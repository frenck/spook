import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { TestContext } from "node:test";
import test from "node:test";

import { studioHome } from "../../../src/connection/home.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, env = {}, workspace = {};
  export const ProgressLocation = { Window: 10 };
  export class Uri {
    constructor(value) { this.value = value; }
    static parse(value) { return new Uri(value); }
    toString() { return this.value; }
  }
`);
const { commands, window, env, workspace, Uri } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { openInHomeAssistant, savedItems } =
  await import("../../../src/editor/workspace/open-in-home-assistant.ts");
hooks.deregister();

const home = "https://home.example.test/ha/";
const local =
  "Home Assistant shows the saved version. Your changes are only in VS Code.";

type Options = {
  drafts?: Record<string, object>;
  changed?: { kind: string; key: string }[];
  opens?: boolean;
  front?: string;
};

function setup(
  _t: TestContext,
  { drafts = {}, changed = [], opens = true, front }: Options = {},
) {
  const events: string[] = [];
  let run!: (target?: unknown) => Promise<void>;
  commands.registerCommand = (name: string, handler: typeof run) => {
    assert.equal(name, "spook.openInHomeAssistant");
    run = handler;
  };
  env.openExternal = async (uri: unknown) => {
    events.push("open " + String(uri));
    return opens;
  };
  window.showInformationMessage = async (text: string) => {
    events.push("say " + text);
  };
  window.showErrorMessage = async (text: string) => {
    events.push("error " + text);
  };
  window.activeTextEditor = front && { document: { uri: new Uri(front) } };
  workspace.getConfiguration = () => ({
    get: () => "https://studio.example.test/",
  });

  const items = savedItems(
    {
      async open(_home: string, ref: { id: string }) {
        events.push("read " + ref.id);
        return { key: "read-key" };
      },
    } as unknown as Parameters<typeof savedItems>[0],
    {
      lookup: (uri: unknown) => drafts[String(uri)],
      localChanges: async () => ({
        found: changed.map(({ kind, key }) => ({ ref: { kind }, key })),
        unreadable: 0,
      }),
    } as unknown as Parameters<typeof savedItems>[1],
  );
  openInHomeAssistant(items);
  return { events, run };
}

const draft = (kind: string, key: string, more = {}) => ({
  home,
  ref: { kind, id: kind + ".renamed" },
  key,
  isNew: key.startsWith("new:"),
  ...more,
});
const row = (kind: string, savedKey?: string) => ({
  remote: { home },
  ref: { kind, id: kind + ".renamed" },
  savedKey,
});

test("opens the editor of Home Assistant by the saved key", async (t) => {
  const { events, run } = setup(t, {
    drafts: { "spook:hall": draft("automation", "1700000000000") },
    front: "spook:hall",
  });

  // From the palette, from the menu of the editor, and from the sidebar.
  await run();
  await run(new Uri("spook:hall"));
  await run(row("script", "good_night"));

  assert.deepEqual(events, [
    "open " + home + "config/automation/edit/1700000000000",
    "open " + home + "config/automation/edit/1700000000000",
    "open " + home + "config/script/edit/good_night",
  ]);
});

test("says once that changes stay here, and only when there are any", async (t) => {
  const { events, run } = setup(t, {
    changed: [
      { kind: "automation", key: "hall" },
      { kind: "script", key: "attic" },
    ],
  });

  await run(row("automation", "hall"));
  // Another item with the same key.
  await run(row("script", "hall"));

  assert.deepEqual(events, [
    "open " + home + "config/automation/edit/hall",
    "say " + local,
    "open " + home + "config/script/edit/hall",
  ]);
});

test("asks the home for a key the sidebar does not have", async (t) => {
  const { events, run } = setup(t);

  await run(row("automation"));

  assert.deepEqual(events, [
    "read automation.renamed",
    "open " + home + "config/automation/edit/read-key",
  ]);
});

test("does not open what Home Assistant does not have, or edits elsewhere", async (t) => {
  const { events, run } = setup(t, {
    drafts: {
      "spook:new": draft("automation", "new:1"),
      "spook:dash": draft("dashboard", "dash-home"),
    },
  });

  await run(new Uri("spook:new"));
  await run(new Uri("spook:dash"));
  await run(new Uri("file:other"));
  await run();

  assert.deepEqual(events, [
    "error Save this draft to Home Assistant first.",
    "error Open an automation or script first.",
    "error Select a Spook draft first.",
    "error Select a Spook draft first.",
  ]);
});

test("goes to the address of the home in the browser from Studio", async (t) => {
  const { events, run } = setup(t);

  await run({ ...row("automation", "hall"), remote: { home: studioHome } });

  assert.deepEqual(events, [
    "open https://studio.example.test/config/automation/edit/hall",
  ]);
});

test("says so when the browser does not open, and nothing about changes", async (t) => {
  const { events, run } = setup(t, {
    opens: false,
    changed: [{ kind: "automation", key: "hall" }],
  });

  await run(row("automation", "hall"));

  assert.deepEqual(events.slice(1), [
    "error Could not open Home Assistant in your browser.",
  ]);
});
