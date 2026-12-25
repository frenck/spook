import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import {
  Draft,
  type ManagedDocument,
  render,
} from "../../../../src/editor/drafts/draft.ts";
import { memoryVersions } from "../../../../src/editor/drafts/history/memory-store.ts";
import type {
  HistoryItem,
  Version,
  VersionStore,
} from "../../../../src/editor/drafts/history/versions.ts";
import { useDutch } from "../../../dutch.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const window={},commands={},workspace={},QuickPickItemKind={Separator:-1},ProgressLocation={},env={};
export class TabInputText {}
export class Range {}
export class WorkspaceEdit { replace(uri,range,text){this.text=text} }
export class Uri {
  constructor(scheme,path,query="") { Object.assign(this,{scheme,path,query}); }
  with(change) { return new Uri(change.scheme??this.scheme,this.path,change.query??this.query); }
  toString() { return this.scheme+"://"+this.path+(this.query&&"?"+this.query); }
}
`);
const { window, commands, workspace, Uri } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { earlierVersions, versionRows } =
  await import("../../../../src/editor/drafts/history/earlier-versions.ts");
const { puttingBack } =
  await import("../../../../src/editor/drafts/history/put-back.ts");
const { versionKeeper } =
  await import("../../../../src/editor/drafts/history/keeper.ts");
hooks.deregister();

const home = "https://house.example:8123/private/";
const ref = { kind: "automation", id: "automation.hall" } as const;
const item: HistoryItem = { home, ref, key: "42" };
const oldText = "alias: Old # mine\n";
const nowConfig = { alias: "Hall" };
const settled = () => new Promise((done) => setImmediate(done));

type Row = { label: string; kind?: number; version?: Version };
type Pick = {
  rows: Row[];
  title: string;
  placeHolder: string;
};

async function fixture({
  tab = true,
  enabled = true,
  store = memoryVersions(),
  fill = true,
}: {
  tab?: boolean;
  enabled?: boolean;
  store?: VersionStore;
  fill?: boolean;
} = {}) {
  const uri = new Uri("spook", "home/hall.yaml");
  const saved = {
    key: "42",
    revision: "now",
    ownership: "managed",
    config: nowConfig,
  } as ManagedDocument;
  const draft = new Draft(home, ref, saved);
  const calls: string[] = [];
  const told: string[] = [];
  const asked: string[] = [];
  const errors: string[] = [];
  const picks: Pick[] = [];
  const diffs: { left: string; right: string; title: string }[] = [];
  const state = {
    connected: true,
    away: false,
    visit: 0,
    open: async (): Promise<ManagedDocument> => saved,
    pick: (rows: Row[]) => rows.filter(({ version }) => version).at(-1),
    answer: "Put It Back" as string | undefined,
    replace: undefined as string | undefined,
  };
  const remote = { home, name: "Beach house" };

  let text = render(nowConfig);
  const doc = {
    uri,
    isDirty: false,
    isClosed: !tab,
    getText: () => text,
    positionAt: (offset: number) => offset,
    type(next: string) {
      text = next;
      doc.isDirty = true;
    },
    async save() {
      calls.push("stage");
      draft.text = text;
      doc.isDirty = false;
      return true;
    },
  };
  let attached = tab;

  workspace.textDocuments = [doc];
  workspace.getConfiguration = () => ({ get: () => enabled });
  workspace.onDidChangeConfiguration = () => ({ dispose() {} });
  workspace.applyEdit = async (edit: { text: string }) => {
    calls.push("edit");
    doc.type(edit.text);
    return true;
  };
  window.activeTextEditor = tab ? { document: doc } : undefined;
  window.showTextDocument = async (target: unknown) => {
    calls.push(target === doc ? "show" : "read");
  };
  window.setStatusBarMessage = (message: string) => void told.push(message);
  window.showErrorMessage = (message: string) => void errors.push(message);
  window.showInformationMessage = async (
    message: string,
    ...actions: string[]
  ) => {
    if (!actions.length) return void told.push(message);
    asked.push(message);
    return state.answer;
  };
  window.showWarningMessage = async (
    message: string,
    options?: { modal: boolean; detail: string },
  ) => {
    if (!options) return void told.push(message);
    assert.equal(options.modal, true);
    asked.push(message);
    return state.replace;
  };
  window.showQuickPick = async (
    rows: Row[],
    options: { title: string; placeHolder: string },
  ) => {
    picks.push({ rows, ...options });
    return state.pick(rows);
  };

  const files = {
    lookup: (target: { toString(): string }) =>
      attached && target.toString() === uri.toString() ? draft : undefined,
    sourceUri: async () => uri,
    comparison: () => "saved now",
    originalComparison: (_uri: unknown, content: string) => content,
    persist: async () => void calls.push("persist"),
  };
  const api = {
    open: () => state.open(),
    save: () => assert.fail("Never write by yourself"),
  };
  const sameVisit = () => {
    const from = state.visit;
    return () => from === state.visit;
  };
  const keeper = versionKeeper(store);
  if (fill) {
    await store.signedIn(home, "lee");
    await keeper.saved(item, {
      text: oldText,
      revision: "old",
      config: { alias: "Old" },
    });
    await keeper.saved(item, {
      text: render(nowConfig),
      revision: "now",
      config: nowConfig,
      before: { ...saved, revision: "old", config: { alias: "Old" } },
    });
  }

  let command!: (target?: unknown) => Promise<void>;
  commands.registerCommand = (name: string, run: typeof command) => {
    assert.equal(name, "spook.earlierVersions");
    command = run;
  };
  commands.executeCommand = async (
    name: string,
    left: string,
    right: string,
    title: string,
  ) => {
    calls.push(name);
    if (name === "vscode.diff") diffs.push({ left, right, title });
  };
  earlierVersions({
    api,
    files,
    current: () => (state.connected ? remote : undefined),
    away: () => (state.away ? remote : undefined),
    keeper,
    async openDraft() {
      calls.push("open");
      attached = true;
      doc.isClosed = false;
      return doc;
    },
    putBack: puttingBack({
      api,
      files,
      stopInspection() {},
      changed() {},
      sameVisit,
    } as unknown as Parameters<typeof puttingBack>[0]),
    deleted: {
      openAsNew: async (...args: string[]) =>
        void calls.push(["new", ...args].join("|")),
      offer() {},
    },
    sameVisit,
  } as unknown as Parameters<typeof earlierVersions>[0]);
  return {
    async run(target?: unknown) {
      await command(target);
      await settled();
    },
    calls,
    told,
    asked,
    errors,
    picks,
    diffs,
    state,
    draft,
    doc,
    saved,
    keeper,
  };
}

test("versions are grouped by day, newest first", () => {
  const now = new Date(2026, 5, 10, 15, 0).getTime();
  const at = (day: number, hour: number) =>
    new Date(2026, 5, day, hour).getTime();
  const version = (
    time: number,
    revision: string,
    origin: Version["origin"],
    changes?: Version["changes"],
  ): Version => ({ at: time, text: revision, revision, origin, changes });

  const rows = versionRows(
    [
      version(at(10, 14), "e", "saved", [{ key: "mode" }]),
      version(at(10, 9), "d", "outside"),
      version(at(9, 23), "c", "deleted"),
      version(at(3, 12), "b", "saved"),
      version(at(3, 11), "a", "before"),
    ],
    "e",
    now,
  );
  assert.deepEqual(
    rows.filter(({ version }) => !version).map(({ label }) => label),
    ["Today", "Yesterday", "Wednesday, June 3, 2026"],
  );
  assert.deepEqual(
    rows.flatMap(({ version, detail }) => (version ? [detail] : [])),
    [
      "In Home Assistant now · Changed: mode",
      "Changed outside VS Code",
      "Deleted here",
      "Created here",
      "Found in Home Assistant, before the first change kept here",
    ],
  );
  assert.match(rows[1].label, /2:00/);
  assert.match(rows[1].description!, /1 hr\. ago/);
});

test("a version from outside says what is known about it, and no more", () => {
  const detail = (version: Partial<Version>) =>
    versionRows([
      { at: 1, text: "", revision: "a", origin: "outside", ...version },
    ])[1].detail;
  const changes = [{ key: "mode" }];

  assert.equal(
    detail({ by: "agent", changes }),
    "Changed by an AI agent · Changed: mode",
  );
  assert.equal(detail({ by: "vscode" }), "Saved in VS Code");
  assert.equal(
    detail({ found: true }),
    "Changed outside VS Code · Found at this time",
  );
  assert.equal(
    detail({ by: "agent", unseen: true }),
    "Changed by an AI agent · Spook did not see the version from before this change.",
  );
  assert.equal(detail({ origin: "gone" }), "No longer editable");
  assert.equal(detail({ origin: "replaced" }), "Replaced in Home Assistant");
});

test("a version of an item that was gone is not called the one of now", () => {
  const rows = versionRows(
    [
      { at: 2, text: "", revision: "a", origin: "gone" },
      { at: 1, text: "", revision: "a", origin: "saved", changes: [] },
    ],
    "a",
  );
  const now = rows.filter(({ detail }) => /Assistant now/.test(detail ?? ""));
  assert.deepEqual(
    now.map(({ version }) => version?.origin),
    ["saved"],
  );
});

test("Dutch days and texts are Dutch", (context) => {
  useDutch(context);
  const now = Date.now();
  const [day, row] = versionRows(
    [{ at: now, text: "", revision: "a", origin: "deleted" }],
    undefined,
    now,
  );
  assert.equal(day.label, "Vandaag");
  assert.doesNotMatch(row.detail!, /Deleted/);
});

test("a version is compared with Home Assistant and put back as a draft", async () => {
  const f = await fixture();
  await f.run();
  assert.equal(f.picks.length, 1);
  assert.match(f.picks[0].title, /Hall · house\.example:8123$/);
  assert.match(f.picks[0].placeHolder, /what Home Assistant has/);
  assert.deepEqual(f.diffs[0].left, "saved now");
  assert.equal(f.diffs[0].right, oldText);
  assert.match(f.diffs[0].title, /Saved ↔ /);
  assert.match(f.asked[0], /Nothing changes in your home until/);

  assert.deepEqual(f.calls, ["vscode.diff", "edit", "stage", "show"]);
  assert.equal(f.draft.text, oldText);
  assert.equal(f.draft.revision, "now");
  assert.match(f.told[0], /back as a draft/);
  assert.deepEqual(f.errors, []);
});

test("closing the message, or the list, changes nothing", async () => {
  for (const at of ["list", "message"]) {
    const f = await fixture();
    if (at === "list") f.state.pick = () => undefined;
    f.state.answer = undefined;
    await f.run();
    assert.deepEqual(f.calls, at === "list" ? [] : ["vscode.diff"]);
    assert.equal(f.doc.getText(), render(nowConfig));
    assert.equal(f.draft.busy, false);
  }
});

test("a draft with edits is only replaced after a question", async () => {
  for (const replace of [undefined, "Replace My Edits"]) {
    const f = await fixture();
    f.doc.type("alias: Typing\n");
    f.state.replace = replace;
    await f.run();
    assert.equal(f.asked.length, 2);
    assert.match(f.asked[1], /Replace your edits to automation\.hall\?/);
    assert.equal(f.doc.getText(), replace ? oldText : "alias: Typing\n");
    assert.equal(f.draft.busy, false);
  }
});

test("without a tab, the item opens once somebody puts the version back", async () => {
  const f = await fixture({ tab: false });
  await f.run({ remote: { home }, ref, savedKey: "42" });
  assert.deepEqual(f.calls, ["vscode.diff", "open", "edit", "stage", "show"]);
  assert.equal(f.draft.text, oldText);
});

test("a change in Home Assistant in the meantime stops it", async () => {
  const f = await fixture();
  window.showInformationMessage = async () => {
    f.state.open = async () => ({ ...f.saved, revision: "newer" });
    return "Put It Back";
  };
  await f.run();
  assert.match(f.errors[0], /changed in Home Assistant again/);
  assert.equal(f.doc.getText(), render(nowConfig));
});

test("a draft from before the version of now starts from that one", async () => {
  const f = await fixture();
  f.state.open = async () => ({ ...f.saved, revision: "newer" });
  await f.run();
  assert.equal(f.draft.revision, "newer");
  assert.equal(f.draft.text, oldText);
  assert.ok(f.calls.includes("persist"));
});

test("the list has the version of now, also when no tab saw it change", async () => {
  const f = await fixture({ tab: false });
  f.state.open = async () => ({
    ...f.saved,
    revision: "newer",
    config: { alias: "Attic" },
    written: { by: "agent", since: ["now"] },
  });
  await f.run({ remote: { home }, ref, savedKey: "42" });
  const [row] = f.picks[0].rows.filter(({ version }) => version);
  assert.match(
    JSON.stringify(row),
    /In Home Assistant now · Changed by an AI agent · Changed: alias · Found at this time/,
  );

  // Looking again adds nothing.
  await f.run({ remote: { home }, ref, savedKey: "42" });
  assert.equal(f.picks[1].rows.length, f.picks[0].rows.length);
});

test("nobody says who changed it while a save has no answer", async () => {
  const f = await fixture();
  f.draft.unanswered = true;
  f.state.open = async () => ({
    ...f.saved,
    revision: "newer",
    config: { alias: "Attic" },
  });
  await f.run();
  assert.doesNotMatch(JSON.stringify(f.picks[0].rows), /Changed outside/);
});

test("signing out while the message is there keeps the version away", async () => {
  const f = await fixture();
  window.showInformationMessage = async () => {
    f.state.visit++;
    return "Put It Back";
  };
  await f.run();
  assert.equal(f.errors.length, 1);
  assert.deepEqual(f.calls, ["vscode.diff"]);
});

test("offline, the list still works and compares with the draft", async () => {
  const f = await fixture();
  f.state.connected = false;
  f.state.away = true;
  f.state.open = () => assert.fail("There is no connection");
  await f.run();
  assert.match(f.picks[0].placeHolder, /Not connected.*with your draft/);
  assert.match(f.diffs[0].title, /Draft ↔ /);
  assert.equal(f.diffs[0].left, render(nowConfig));
  assert.equal(f.draft.text, oldText);
  // Nothing says what Home Assistant has now.
  assert.ok(
    f.picks[0].rows.every((row) => !/Assistant now/.test(JSON.stringify(row))),
  );
});

test("offline without a tab, the item is chosen from a list and can be read", async () => {
  const f = await fixture({ tab: false });
  f.state.connected = false;
  f.state.away = true;
  f.state.pick = (rows) => rows.at(-1);
  await f.run();
  assert.equal(f.picks.length, 2);
  assert.equal(f.picks[0].rows[0].label, "Hall");
  assert.match(f.picks[1].placeHolder, /to read it/);
  assert.deepEqual(f.calls, ["read"]);
  assert.deepEqual(f.asked, []);
});

test("a deleted item is in the list, and its version becomes a new draft", async () => {
  const f = await fixture({ tab: false });
  await f.keeper.deleted(item, {
    text: "alias: Hall # last\n",
    revision: "now",
    name: "Hall",
  });
  f.state.open = async () => {
    throw Object.assign(new Error("Gone"), { code: "not_found" });
  };
  f.state.pick = (rows) => rows.find(({ version }) => version) ?? rows[0];
  await f.run();
  assert.match(JSON.stringify(f.picks[0].rows[0]), /Deleted here/);
  assert.match(f.picks[1].placeHolder, /no such item.*new draft/);
  assert.deepEqual(f.calls, [
    `new|${home}|automation|alias: Hall # last\n|Hall`,
  ]);
});

test("not being able to read the item is not the same as an item that is gone", async () => {
  const f = await fixture();
  f.state.open = async () => {
    throw Object.assign(new Error("Slow"), { code: "timeout" });
  };
  await f.run();
  assert.match(f.picks[0].placeHolder, /Could not read this item/);
  assert.ok(!f.calls.some((call) => call.startsWith("new")));
});

test("a connection that changed while choosing asks to try again", async () => {
  const f = await fixture();
  f.state.pick = (rows) => {
    f.state.connected = false;
    return rows.at(-1);
  };
  await f.run();
  assert.match(f.errors[0], /connection changed/);
  assert.deepEqual(f.calls, []);
});

test("off, nothing kept, unreadable and no home each say something else", async () => {
  const texts: string[] = [];
  const off = await fixture({ enabled: false });
  off.state.answer = undefined;
  await off.run();
  texts.push(off.asked[0]);

  const nothing = await fixture({ fill: false });
  await nothing.run();
  texts.push(nothing.told[0]);

  const damaged = await fixture({
    fill: false,
    store: {
      ...memoryVersions(),
      list: async () => ({ versions: [], unreadable: 2 }),
    },
  });
  await damaged.run();
  texts.push(damaged.told[0]);

  const nowhere = await fixture({ tab: false, fill: false });
  nowhere.state.connected = false;
  await nowhere.run();
  texts.push(nowhere.told[0]);

  assert.match(texts[0], /off in Settings/);
  assert.match(texts[1], /no earlier versions here yet/);
  assert.match(texts[2], /Could not read/);
  assert.match(texts[3], /Connect to a Home Assistant home/);
});

test("versions that could not be read are mentioned next to those that could", async () => {
  const memory = memoryVersions();
  const f = await fixture({
    store: {
      ...memory,
      list: async (...args) => ({
        ...(await memory.list(...args)),
        unreadable: 1,
      }),
    },
  });
  await f.run();
  assert.match(f.picks[0].placeHolder, /Some versions could not be read/);
});
