import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { noSummary } from "../summary/none.ts";
import { useDutch } from "../../dutch.ts";
import type { TextDocument } from "vscode";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";
import {
  Draft,
  type DocumentRef,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";

import type { SummaryAbove, Texts } from "../../../src/editor/summary/above.ts";
import type { Landed } from "../../../src/editor/drafts/landing.ts";
import type { Saved } from "../../../src/editor/drafts/history/keeper.ts";
import type { HistoryItem } from "../../../src/editor/drafts/history/versions.ts";
import type {
  LostSave,
  SaveOutcome,
} from "../../../src/editor/drafts/lost-save.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},window={},workspace={};
  export class TabInputText {}
  export class Range {constructor(...at){const [start,end]=at.length===4?[{line:at[0],character:at[1]},{line:at[2],character:at[3]}]:at;Object.assign(this,{start,end})}}
  export class WorkspaceEdit {
    edits=[];
    replace(uri,range,text){this.text=text;this.edits.push({range,text})}
  }
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
`);
const { commands, window, workspace, Range } = await import(stub);
// Where a difference with a summary opens, also when its change is further down.
const top = { selection: new Range(0, 0, 0, 0) };
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");
const { puttingBack } =
  await import("../../../src/editor/drafts/history/put-back.ts");
hooks.deregister();

function fixture(
  kind: DocumentRef["kind"] = "script",
  fresh = false,
  source?: string,
  beforeWrite?: (draft: Draft) => void,
  keepPrevious?: () => boolean,
  remembered?: unknown,
) {
  const landed: Landed[] = [];
  const lost: LostSave[] = [];
  const home = "https://one.example:8123/private-proxy/";
  const ref = { kind, id: kind + ".hall" };
  const key = fresh ? "new:hall" : "hall";
  const revision = fresh ? "" : "old";
  const draft = new Draft(home, ref, {
    key,
    snapshot: { text: "alias: Hall\n", revision },
  });
  let text =
    source ??
    (kind === "dashboard"
      ? "views: []\n"
      : `alias: Hall\n${kind === "script" ? "sequence" : "initial_state: false\nactions"}:\n  - action: light.turn_on\n    data:\n      brightnes: 123\n`);
  const calls: string[] = [];
  const persisted: Draft["recovery"][] = [];
  const doc = {
    uri: {},
    version: 1,
    isDirty: true,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => ({
      line: text.slice(0, offset).split("\n").length - 1,
      offset,
    }),
    lineAt: (line: number) => ({ text: text.split("\n")[line] }),
    async save() {
      calls.push("stage");
      this.isDirty = false;
      draft.text = text;
      return true;
    },
  };
  const editor = {
    selection: undefined,
    revealRange(range: { start: { offset: number }; end: { offset: number } }) {
      assert.equal(
        text.slice(range.start.offset, range.end.offset),
        "brightnes",
      );
      calls.push("reveal");
    },
  };
  window.showTextDocument = async (target: unknown) => {
    assert.equal(target, doc);
    return editor;
  };
  window.setStatusBarMessage = () => {};
  const data = {
    supportsSchemas: true,
    supportsPlatforms: false,
    platforms: {
      async schema(scope: string, name: string) {
        calls.push(scope + "." + name);
        return inputFields({
          type: "object",
          properties: { entity_id: {} },
          additionalProperties: false,
        });
      },
    },
    async schema(action: string) {
      calls.push(action);
      return inputFields({
        type: "object",
        properties: { brightness: { type: "number" } },
        additionalProperties: false,
      });
    },
  };
  let remote: { home: string; name?: string } | undefined = { home };
  let attached: Draft | undefined = draft;
  let signedIn = true;
  const kept: { item: HistoryItem; save: Saved }[] = [];
  type Edit = {
    range: { start?: { offset: number }; end: { offset: number } };
    text: string;
  };
  workspace.applyEdit = async ({ edits }: { edits: Edit[] }) => {
    calls.push("edit");
    for (const { range, text: written } of [...edits].reverse())
      text =
        text.slice(0, range.start!.offset) +
        written +
        text.slice(range.end.offset);
    doc.version++;
    doc.isDirty = true;
    return true;
  };
  let where: unknown;
  commands.executeCommand = async (...args: unknown[]) => {
    calls.push("diff");
    where = args.at(-1);
  };
  const options = {
    dataFor: () => data,
    beforeWrite,
    keepPrevious,
    current: () => remote,
    files: {
      lookup: () => attached,
      trackSave: () => ({
        async persistClosed() {
          calls.push("closed");
          return true;
        },
        dispose() {},
      }),
      originalComparison: () => ({}),
      comparison: () => {
        calls.push("comparison");
        return {};
      },
      persist: async () => {
        calls.push("persist");
        persisted.push(draft.recovery);
      },
    },
    api: {
      open: async () => ({ key, revision, config: { alias: "Hall" } }),
      save: async (..._args: unknown[]) => {
        calls.push("publish");
        return { loaded: true, revision: "next" };
      },
    },
    globalState: remembered ?? { get: () => undefined },
    landed: (save: Landed) => landed.push(save),
    combine: async () => {
      calls.push("combine");
      return false;
    },
    unanswered: async (save: LostSave): Promise<SaveOutcome | undefined> => {
      calls.push("lost");
      lost.push(save);
      return undefined;
    },
    kept: () => calls.push("kept"),
    findVersion: async (
      _draft: Draft,
      _revision: string,
    ): Promise<string | undefined> => undefined,
    refreshExplorer: () => {},
    adopted: () => {},
    stopInspection: () => {},
    paint: () => {},
    summary: noSummary as SummaryAbove,
    tryNow: async () => {},
    compareOriginal: async () => {
      calls.push("original");
    },
  };
  const edits = draftEdits({
    ...options,
    // Tests change these later.
    findVersion: (from: Draft, wanted: string) =>
      options.findVersion(from, wanted),
    summary: { prepare: (texts: Texts) => options.summary.prepare(texts) },
    unanswered: (save: LostSave) => options.unanswered(save),
    keepVersion: (_doc: unknown, item: HistoryItem, save: Saved) =>
      void kept.push({ item, save }),
    putBack: puttingBack({
      api: options.api,
      files: options.files,
      stopInspection: options.stopInspection,
      changed: () => {},
      sameVisit: () => () => signedIn,
    } as unknown as Parameters<typeof puttingBack>[0]),
  } as unknown as Parameters<typeof draftEdits>[0]);
  return {
    save: () => edits.save(doc as unknown as TextDocument, draft),
    saveMerged: () =>
      edits.saveMerged(doc as unknown as TextDocument, draft, doc.getText()),
    // The message stays after the command is done, so wait for its answer.
    restore: async () => {
      await edits.restorePrevious(doc as unknown as TextDocument, draft);
      await new Promise((done) => setImmediate(done));
    },
    reload: () => edits.reload(doc as unknown as TextDocument, draft),
    compare: () => edits.compare(doc as unknown as TextDocument, draft),
    reconnect: () => {
      remote = { home };
    },
    disconnect: () => {
      remote = undefined;
    },
    detach: () => {
      attached = undefined;
    },
    signOut: () => {
      signedIn = false;
    },
    kept,
    openedAt: () => where,
    api: options.api,
    options,
    lost,
    files: options.files,
    doc,
    draft,
    calls,
    persisted,
    text,
    data,
    landed,
    // The message stays after the difference is on the screen.
    change: async (text?: string) => {
      await edits.seeChange(doc as unknown as TextDocument, draft, {
        revision: "old",
        text,
      });
      await new Promise((done) => setImmediate(done));
    },
  };
}

test("review selects the unsupported key and keeps the staged script local", async () => {
  const { save, draft, calls, text } = fixture();
  window.showWarningMessage = (
    _: string,
    options: { modal: boolean; detail: string },
    ...choices: { title: string }[]
  ) => {
    assert.equal(options.modal, true);
    assert.match(options.detail, /Line 5 .*brightnes/);
    assert.deepEqual(
      choices.map((c) => c.title),
      ["Review", "Save Anyway"],
    );
    return choices[0];
  };
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on", "reveal"]);
  assert.equal(draft.snapshot?.text, text);
});

test("cancel leaves a new automation recoverable without starting creation", async () => {
  const { save, draft, calls, text } = fixture("automation", true);
  window.showWarningMessage = () => undefined;
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on"]);
  assert.deepEqual(draft.snapshot, { text, revision: "" });
});

test("Dutch Save Anyway publishes the reviewed automation once", async (context) => {
  useDutch(context);
  const { save, draft, calls } = fixture("automation");
  window.showWarningMessage = (
    _message: string,
    _options: unknown,
    ...choices: { title: string }[]
  ) => {
    assert.deepEqual(
      choices.map((choice) => choice.title),
      ["Bekijken", "Toch opslaan"],
    );
    return choices.find((choice) => choice.title === "Toch opslaan");
  };
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on", "publish", "persist"]);
  assert.equal(draft.snapshot, undefined);
});

test("two changes together are asked about their fields, not their comments", async () => {
  const no = fixture("script", false, commented);
  const review = answers("Review");
  await no.saveMerged();
  assert.match(review[0].message, /fields the connected home rejects/);
  assert.ok(no.calls.includes("reveal"));
  assert.ok(!no.calls.includes("publish"));
  assert.equal(no.draft.snapshot?.text, commented);

  const yes = fixture("script", false, commented);
  const anyway = answers("Save Anyway");
  await yes.saveMerged();
  assert.equal(anyway.length, 1);
  assert.ok(yes.calls.includes("publish"));
});

test("a newer buffer cannot be approved by an earlier warning", async () => {
  const { save, draft, calls, doc, text } = fixture();
  window.showWarningMessage = () => {
    doc.version++;
    doc.isDirty = true;
    return { id: "save" };
  };
  await assert.rejects(save(), /changed during review/);
  assert.deepEqual(calls, ["stage", "light.turn_on"]);
  assert.equal(draft.snapshot?.text, text);
});

test("dashboards without calls and homes without schema support skip the field review", async () => {
  for (const kind of ["script", "dashboard"] as const) {
    const { save, calls, data } = fixture(kind);
    data.supportsSchemas = kind === "dashboard";
    window.showWarningMessage = () => assert.fail("Unexpected review");
    await save();
    assert.deepEqual(calls, ["stage", "publish", "persist"]);
  }
});

test("an edit during schema lookup cancels publication before the prompt", async () => {
  const { save, doc, data, calls } = fixture();
  const schema = data.schema;
  data.schema = async (action) => {
    doc.version++;
    return schema(action);
  };
  window.showWarningMessage = () => assert.fail("Stale field review");
  await assert.rejects(save(), /changed during review/);
  assert.deepEqual(calls, ["stage", "light.turn_on"]);
});

test("incomplete schemas cannot block a save", async () => {
  const { save, data, calls } = fixture();
  data.schema = async () =>
    inputFields({ type: "object", properties: { brightness: {} } });
  window.showWarningMessage = () => assert.fail("Unexpected review");
  await save();
  assert.deepEqual(calls, ["stage", "publish", "persist"]);
});

test("platform-only homes review trigger and condition fields together", async () => {
  const { save, data, calls } = fixture(
    "automation",
    false,
    `alias: Hall
triggers:
  - trigger: state
    entit_id: light.hall
conditions:
  - condition: state
    enity_id: light.hall
actions: []
`,
  );
  data.supportsSchemas = false;
  data.supportsPlatforms = true;
  window.showWarningMessage = (
    message: string,
    options: { detail: string },
  ) => {
    assert.doesNotMatch(message, /action/);
    const lines = options.detail.split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0], /Line 4 .*entit_id/);
    assert.match(lines[1], /Line 7 .*enity_id/);
  };
  await save();
  assert.deepEqual(calls, ["stage", "trigger.state", "condition.state"]);
});

test("save shows one warning for mutually exclusive action fields", async () => {
  const { save, data, calls } = fixture(
    "script",
    false,
    `sequence:
  - action: light.turn_on
    data:
      brightness: 128
      brightness_pct: 50
`,
  );
  data.schema = async () =>
    inputFields({
      type: "object",
      properties: { brightness: {}, brightness_pct: {} },
      additionalProperties: false,
      allOf: [{ not: { required: ["brightness", "brightness_pct"] } }],
    });
  window.showWarningMessage = (_: string, options: { detail: string }) => {
    assert.match(options.detail, /^Line 5 /);
    assert.match(options.detail, /\bbrightness\b/);
    assert.match(options.detail, /brightness_pct/);
    assert.equal(options.detail.split("\n").length, 1);
  };
  await save();
  assert.deepEqual(calls, ["stage"]);
});

test("review dashboard gesture data before publishing", async () => {
  const { save, calls } = fixture(
    "dashboard",
    false,
    `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: light.turn_on
          data: {brightnes: 123}`,
  );
  window.showWarningMessage = () => ({ id: "review" });
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on", "reveal"]);
});

test("compare and reload reject stale reads before showing saved content", async () => {
  for (const operation of ["compare", "reload"] as const) {
    for (const stale of [
      "connection",
      "draft",
      "closed",
      "version",
      "revision",
      "ref",
    ]) {
      const f = fixture();
      const open = f.api.open;
      f.api.open = async () => {
        if (stale === "connection") f.reconnect();
        if (stale === "draft") f.detach();
        if (stale === "closed") f.doc.isClosed = true;
        if (stale === "version") f.doc.version++;
        if (stale === "revision") f.draft.revision = "changed";
        if (stale === "ref") f.draft.ref = { kind: "script", id: "script.new" };
        return open();
      };
      window.showWarningMessage = () => assert.fail("stale prompt");
      await assert.rejects(f[operation](), /changed/);
      assert.deepEqual(f.calls, []);
    }
  }
});

test("reload rechecks the approved revision and editor before replacing local work", async () => {
  for (const stale of ["reconnect", "remote", "draft", "edit", "none"]) {
    const f = fixture();
    const open = f.api.open;
    let reads = 0;
    f.api.open = async () => ({
      ...(await open()),
      revision: ++reads === 2 && stale === "remote" ? "newer" : "new",
    });
    window.showWarningMessage = () => {
      if (stale === "reconnect") f.reconnect();
      return "Reload";
    };
    const apply = workspace.applyEdit;
    workspace.applyEdit = async (edit: unknown) => {
      await apply(edit);
      if (stale === "draft") f.detach();
      if (stale === "edit") f.doc.version++;
      return true;
    };
    if (stale === "none") {
      await f.reload();
      assert.equal(f.draft.revision, "new");
      assert.deepEqual(f.calls, ["edit", "persist", "stage"]);
    } else {
      await assert.rejects(f.reload(), /changed/);
      assert.equal(f.draft.revision, "old");
      assert.deepEqual(
        f.calls,
        stale === "draft" || stale === "edit" ? ["edit"] : [],
      );
    }
    assert.equal(reads, stale === "reconnect" ? 1 : 2);
  }
});

test("reload keeps the CRLF editor text as the clean baseline", async () => {
  const saved = "alias: Hall\r\n";
  for (const before of [saved, "alias: Local\r\n"]) {
    const f = fixture("script", false, before);
    f.draft.text = before;
    f.api.open = async () => ({
      key: "hall",
      revision: "new",
      config: { alias: "Hall" },
    });
    // The editor already has the saved text, so there is nothing to lose.
    window.showWarningMessage = () =>
      before === saved ? assert.fail("nothing gets lost") : "Reload";
    if (before === saved) {
      // Saving a clean editor never writes through the file provider.
      f.doc.isDirty = false;
      f.doc.save = async () => true;
    }
    await f.reload();
    assert.equal(f.doc.getText(), saved);
    assert.equal(f.draft.original, saved);
    assert.equal(f.draft.text, saved);
    assert.equal(f.draft.revision, "new");
    assert.equal(f.draft.recovery, undefined);
    await f.save();
    assert.deepEqual(
      f.calls,
      before === saved ? ["persist"] : ["edit", "persist", "stage"],
    );
  }
});

test("comparison opens a diff without editing or publishing", async () => {
  const f = fixture();
  await f.compare();
  assert.deepEqual(f.calls, ["comparison", "diff"]);
});

test("a comparison opens with a summary of the same two versions", async () => {
  for (const [kind, tries] of [
    ["script", true],
    ["scene", false],
  ] as const) {
    const f = fixture(kind, false, "alias: Other\n");
    const summaries: Texts[] = [];
    const shown: unknown[] = [];
    f.options.summary = {
      async prepare(texts) {
        summaries.push(texts);
        return (_, modified) => {
          shown.push(modified);
          f.calls.push("summary");
        };
      },
    };
    await f.compare();
    assert.deepEqual(f.calls, ["comparison", "diff", "summary"]);
    assert.deepEqual(f.openedAt(), top);
    assert.deepEqual(shown, [f.doc.uri]);
    const [{ after, shape, tryNow }] = summaries;
    assert.equal(after, "alias: Other\n");
    assert.deepEqual(shape, { kind });
    assert.equal(!!tryNow, tries);
  }
});

test("See What has a summary of the change, not of the edits in the tab", async () => {
  window.showInformationMessage = async () => undefined;
  const f = fixture("script", false, "alias: Mine\n");
  const summaries: Texts[] = [];
  f.options.summary = {
    async prepare(texts) {
      summaries.push(texts);
      return () => void f.calls.push("summary");
    },
  };
  f.draft.receive(
    { key: "hall", revision: "new", ownership: "managed", config: {} },
    f.doc.getText(),
    true,
  );
  f.api.open = async () => ({
    key: "hall",
    revision: "new",
    config: { alias: "Theirs" },
  });
  await f.change("alias: Before\n");

  assert.deepEqual(f.calls, ["comparison", "diff", "summary"]);
  assert.deepEqual(f.openedAt(), top);
  const [{ before, after, tryNow }] = summaries;
  assert.equal(before, "alias: Before\n");
  assert.match(after, /alias: Theirs/);
  assert.equal(tryNow, undefined);
});

function comparable() {
  const f = fixture();
  Object.defineProperty(f.draft, "original", { value: "alias: Before\n" });
  const saved = { key: "hall", config: { alias: "Hall" } };
  f.api.open = async () => ({ ...saved, revision: "new" });
  return f;
}

test("offline, a draft is compared with what it started from", async () => {
  const f = comparable();
  f.api.open = () => assert.fail("no home to ask");
  f.disconnect();
  await f.compare();
  assert.deepEqual(f.calls, ["original"]);
});

test("a changed home lets people choose what to compare the draft with", async () => {
  for (const [label, expected] of [
    ["Compare with Saved", ["comparison", "diff"]],
    ["Compare with Original", ["original"]],
    [undefined, []],
  ] as const) {
    const f = comparable();
    window.showQuickPick = (items: { label: string }[]) =>
      items.find((item) => item.label === label);
    await f.compare();
    assert.deepEqual(f.calls, expected);
  }

  const f = comparable();
  window.showQuickPick = (items: unknown[]) => {
    f.reconnect();
    return items[0];
  };
  await assert.rejects(f.compare(), /connection changed/);
  assert.deepEqual(f.calls, []);
});

test("an unchanged home, or a draft without an original, is not asked about", async () => {
  window.showQuickPick = () => assert.fail("nothing to choose");
  const same = comparable();
  same.draft.revision = "new";
  await same.compare();
  assert.deepEqual(same.calls, ["comparison", "diff"]);
  assert.deepEqual(same.openedAt(), top);

  const recovered = fixture();
  const open = recovered.api.open;
  recovered.api.open = async () => ({ ...(await open()), revision: "new" });
  await recovered.compare();
  assert.deepEqual(recovered.calls, ["comparison", "diff"]);
});

test("an item that left the home is compared with what the draft started from", async () => {
  const gone = Object.assign(new Error("gone"), { code: "not_found" });
  const f = comparable();
  f.api.open = async () => {
    throw gone;
  };
  await f.compare();
  assert.deepEqual(f.calls, ["original"]);

  const recovered = fixture();
  recovered.api.open = f.api.open;
  await assert.rejects(recovered.compare(), gone);

  const slow = comparable();
  slow.api.open = async () => {
    throw new Error("timeout");
  };
  await assert.rejects(slow.compare(), /timeout/);
  assert.deepEqual([...recovered.calls, ...slow.calls], []);
});

for (const confirmed of [true, false]) {
  test(`first save adopts the document before category assignment ${confirmed ? "succeeds" : "loses its reply"}`, async () => {
    const home = "https://one.example/";
    const category = { id: "cat-1", name: "Lighting" };
    const config = { alias: "Hall", sequence: [] };
    const item = {
      key: "hall_2",
      revision: "r1",
      ownership: "managed",
      config,
    } as const;
    const entity_id = "script.hall_2";
    const text = "alias: Hall\nsequence: []\n";
    let draft = new Draft(
      home,
      { kind: "script", id: "Hall" },
      {
        key: "new:hall",
        snapshot: { text, revision: "", pendingCategory: category },
      },
    );
    const doc = {
      uri: {},
      version: 1,
      isDirty: false,
      isClosed: false,
      getText: () => draft.text,
    } as unknown as TextDocument;
    const calls: unknown[] = [];
    const warnings: string[] = [];
    window.showWarningMessage = (message: string) => {
      warnings.push(message);
    };
    const landed: Landed[] = [];
    const kept: { item: HistoryItem; save: Saved }[] = [];
    const expected = {
      entity_id,
      key: item.key,
      revision: item.revision,
      registry_id: "reg-2",
      current: null,
    };
    const remote = {
      home,
      address: home,
      name: "One",
      client: {
        result: {
          capabilities: [
            "script.create",
            "script.open",
            "script.save",
            "editor.change_category",
          ],
        },
        async request(command: string, fields: unknown) {
          calls.push([command, fields]);
          switch (command) {
            case "spook/editor/create_script":
              return {
                entity_id,
                key: item.key,
                revision: item.revision,
                loaded: true,
              };
            case "spook/editor/open_script":
              return item;
            case "spook/editor/category_options":
              return { ...expected, categories: [category] };
            case "spook/editor/change_category":
              if (!confirmed) throw new Error("Disconnected");
              return { entity_id, category };
            default:
              assert.fail(command);
          }
        },
      },
    };
    const options = {
      current: () => remote,
      files: {
        lookup: () => draft,
        trackSave: () => ({ dispose() {} }),
        persist: async () => {},
        async adopt(
          uri: unknown,
          previous: Draft,
          submitted: string,
          ref: DocumentRef,
          saved: ManagedDocument,
        ) {
          assert.equal(uri, doc.uri);
          assert.equal(previous, draft);
          assert.equal(submitted, text);
          calls.push(["adopt", ref, saved]);
          draft = new Draft(home, ref, saved);
        },
      },
      api: {
        open: async () => item,
        async save(...args: unknown[]) {
          calls.push(["save", ...args]);
          return { revision: "r2", loaded: true };
        },
      },
      landed: (save: Landed) => landed.push(save),
      keepVersion: (_doc: unknown, item: HistoryItem, save: Saved) =>
        void kept.push({ item, save }),
      refreshExplorer() {},
      adopted() {},
      paint() {},
      stopInspection() {},
    };
    const edits = draftEdits(
      options as unknown as Parameters<typeof draftEdits>[0],
    );
    await edits.save(doc, draft);
    assert.equal(draft.isNew, false);
    assert.equal(draft.pendingCategory, undefined);
    assert.equal(warnings.length, confirmed ? 0 : 1);
    if (!confirmed) assert.match(warnings[0], /category|folder/i);
    // Without its category, the script itself is still in the home.
    assert.deepEqual(landed, [
      {
        doc,
        remote,
        ref: { kind: "script", id: entity_id },
        submitted: text,
        loaded: true,
        newer: false,
        first: true,
      },
    ]);

    // A new item has nothing before it, and goes by the ID it got.
    assert.deepEqual(kept, [
      {
        item: { home, ref: { kind: "script", id: entity_id }, key: item.key },
        save: { text, revision: item.revision, config: item.config },
      },
    ]);

    // A real subsequent edit must use the assigned storage key and revision.
    draft.text = text.replace("Hall", "Lobby");
    await edits.save(doc, draft);
    assert.deepEqual(calls, [
      ["spook/editor/create_script", { config }],
      ["spook/editor/open_script", { entity_id }],
      ["adopt", { kind: "script", id: entity_id }, item],
      ["spook/editor/category_options", { entity_id }],
      ["spook/editor/change_category", { ...expected, category }],
      [
        "save",
        home,
        "script",
        item.key,
        item.revision,
        { ...config, alias: "Lobby" },
      ],
    ]);
  });
}

// An automation that calls a script, both of them drafts, in a home that takes
// what it is given.
function pair(alias = "Lights") {
  const home = "https://one.example/";
  const base = "alias: Hall\nactions: []\n";
  const texts = new Map([
    ["automation", "alias: Hall\nactions:\n  - action: script.lights\n"],
    ["script", `alias: ${alias}\nsequence: []\n`],
  ]);
  const drafts = new Map([
    [
      "automation",
      new Draft(
        home,
        { kind: "automation", id: "automation.hall" },
        {
          key: "hall",
          snapshot: { text: texts.get("automation")!, base, revision: "r1" },
        },
      ),
    ],
    [
      "script",
      new Draft(
        home,
        { kind: "script", id: "Lights" },
        {
          key: "new:lights",
          snapshot: {
            text: texts.get("script")!,
            revision: "",
            calledAs: "lights",
          },
        },
      ),
    ],
  ]);
  const docs = [...texts.keys()].map((name) => ({
    uri: { toString: () => name },
    version: 1,
    isDirty: false,
    isClosed: false,
    getText: () => texts.get(name)!,
    positionAt: (offset: number) => offset,
    async save() {
      drafts.get(name)!.text = texts.get(name)!;
      this.isDirty = false;
      return true;
    },
  }));
  workspace.textDocuments = docs;
  workspace.applyEdit = async ({
    edits,
  }: {
    edits: { range: { start: number; end: number }; text: string }[];
  }) => {
    const text = texts.get("automation")!;
    const [{ range, text: written }] = edits;
    texts.set(
      "automation",
      text.slice(0, range.start) + written + text.slice(range.end),
    );
    docs[0].version++;
    return true;
  };

  const sent: unknown[] = [];
  const messages: string[] = [];
  window.showWarningMessage = async (
    _message: string,
    _options: unknown,
    yes: string,
  ) => yes;
  window.showInformationMessage = async (message: string) => {
    messages.push(message);
  };
  window.setStatusBarMessage = () => {};

  const key = alias.toLowerCase().replaceAll(" ", "_");
  const entity_id = "script." + key;
  const remote = {
    home,
    address: home,
    name: "One",
    client: {
      result: { capabilities: ["script.create", "script.open", "script.save"] },
      async request(command: string) {
        if (command === "get_services") return { light: { turn_on: {} } };
        sent.push(command.replace("spook/editor/", ""));
        return command.endsWith("create_script")
          ? { entity_id, key, revision: "r1", loaded: true }
          : {
              key,
              revision: "r1",
              ownership: "managed",
              config: { alias, sequence: [] },
            };
      },
    },
  };
  const api = {
    open: async () => ({
      key: "hall",
      revision: "r1",
      config: { alias: "Hall", actions: [] },
    }),
    async save(...args: unknown[]) {
      sent.push(args.at(-1));
      return { revision: "r2", loaded: true };
    },
  };
  const edits = draftEdits({
    current: () => remote,
    dataFor: () => undefined,
    globalState: { get: () => undefined },
    files: {
      lookup: (uri: object) => drafts.get(String(uri)),
      copies: async () => [],
      trackSave: () => ({ dispose() {} }),
      persist: async () => {},
      async adopt(
        uri: object,
        _draft: Draft,
        _submitted: string,
        ref: DocumentRef,
        saved: ManagedDocument,
      ) {
        drafts.set(String(uri), new Draft(home, ref, saved));
      },
    },
    api,
    landed() {},
    keepVersion() {},
    refreshExplorer() {},
    adopted() {},
    paint() {},
    stopInspection() {},
  } as unknown as Parameters<typeof draftEdits>[0]);
  return {
    api,
    sent,
    messages,
    type(text: string) {
      texts.set("automation", text);
      docs[0].version++;
      docs[0].isDirty = true;
    },
    client: remote.client,
    save: () =>
      edits.save(docs[0] as unknown as TextDocument, drafts.get("automation")!),
  };
}

test("an automation goes to the home right after the script it calls", async () => {
  const { save, sent, messages } = pair();
  await save();
  assert.deepEqual(sent, [
    "create_script",
    "open_script",
    { alias: "Hall", actions: [{ action: "script.lights" }] },
  ]);
  assert.deepEqual(messages, []);
});

test("an automation calls the script by the ID that it got", async () => {
  const { save, sent } = pair("Evening lights");
  await save();
  assert.deepEqual(sent.at(-1), {
    alias: "Hall",
    actions: [{ action: "script.evening_lights" }],
  });
});

test("an automation that changes while its script is saved stays a draft", async () => {
  const { client, save, sent, type } = pair();
  const { request } = client;
  client.request = async (command: string) => {
    if (command.endsWith("create_script"))
      type(
        "alias: Hall\nactions:\n  - action: script.lights\n  - action: lock.unlock\n",
      );
    return request(command);
  };

  await assert.rejects(
    save(),
    /One now has “Lights”\. “Hall” was not saved: the draft or connection changed\./,
  );
  assert.deepEqual(sent, ["create_script", "open_script"]);
});

test("an automation that is refused after its script says what is in the home", async () => {
  const { api, save, messages } = pair();
  api.save = async () => {
    throw new Error("Not valid.");
  };
  await assert.rejects(save(), /Not valid/);
  assert.deepEqual(messages, ["One now has “Lights”."]);
});

test("an edit to linked YAML during the revision read blocks publication and permits retry", async () => {
  let dirty = false;
  const { save, draft, api, calls, text } = fixture(
    "script",
    false,
    "alias: Hall\nsequence: []\n",
    (candidate) => {
      assert.equal(candidate, draft);
      if (dirty) throw new Error("Save scripts.yaml first");
    },
  );
  const open = api.open;
  api.open = async () => {
    const item = await open();
    dirty = true;
    return item;
  };
  await assert.rejects(save(), /Save scripts.yaml first/);
  assert.deepEqual(calls, ["stage"]);
  assert.deepEqual(draft.snapshot, { text, revision: "old" });
  api.open = open;
  dirty = false;
  await save();
  assert.deepEqual(calls, ["stage", "publish", "persist"]);
  assert.equal(draft.snapshot, undefined);
});

test("a reconnect during the final revision read cannot send a write on the next session", async () => {
  const { save, draft, api, calls, text, reconnect } = fixture(
    "script",
    false,
    "alias: Hall\nsequence: []\n",
  );
  const open = api.open;
  api.open = async () => {
    const item = await open();
    reconnect();
    return item;
  };
  await assert.rejects(save(), /changed during review/);
  assert.deepEqual(calls, ["stage"]);
  assert.deepEqual(draft.snapshot, { text, revision: "old" });
});

test("an alias edit after blueprint creation keeps omitted defaults without another catalog request", async () => {
  const original =
    "alias: Hall\nuse_blueprint:\n  path: test/light.yaml\n  input:\n    delay:\n    enabled: false\n";
  const text = original.replace("Hall", "Lobby");
  const f = fixture("automation", false, text);
  const config = {
    alias: "Hall",
    use_blueprint: { path: "test/light.yaml", input: { enabled: false } },
  };
  const item = {
    key: "hall",
    revision: "old",
    ownership: "managed",
    config,
  } as const;
  f.draft.reset(item, original);
  f.api.open = async () => {
    f.calls.push("open");
    return item;
  };
  f.api.save = async (...args) => {
    f.calls.push("write");
    assert.deepEqual(args[4], { ...config, alias: "Lobby" });
    return { loaded: true, revision: "next" };
  };
  await f.save();
  assert.deepEqual(f.calls, ["stage", "open", "write", "persist"]);
  assert.equal(f.draft.original, text);
  assert.equal(f.draft.snapshot, undefined);
});

test("late reload failure directs the user to reopen only when recovery survived", async () => {
  for (const updated of [true, false]) {
    const f = fixture("script", false, "alias: Changed\nsequence: []\n");
    const warnings: string[] = [];
    window.showWarningMessage = (message: string) => warnings.push(message);
    f.api.save = async () => {
      f.doc.isClosed = true;
      f.detach();
      f.doc.getText = () => assert.fail("Cannot read the closed buffer");
      return { loaded: false, revision: "new" };
    };
    f.files.trackSave = () => ({
      async persistClosed() {
        f.calls.push("closed");
        return updated;
      },
      dispose() {
        f.calls.push("disposed");
      },
    });
    await f.save();
    assert.deepEqual(f.calls, ["stage", "closed", "disposed"]);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes("Reopen the item"), updated);
    assert.equal(warnings[0].includes("Undo Last Save…"), updated);
  }
});

test("reload failure after a stored save says the version is unverified and keeps the load error", async () => {
  const f = fixture("script", false, "alias: Changed\nsequence: []\n");
  const warnings: string[] = [];
  window.showWarningMessage = (message: string) => warnings.push(message);
  f.api.save = async () => ({
    loaded: false,
    load_error: "Simulated reload failure.",
    revision: "new",
  });
  await f.save();
  assert.equal(f.landed[0].loaded, false);
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /^Saved script\.hall to one\.example:8123, but Home Assistant did not confirm that it loaded\. The version before it may still be running\. Simulated reload failure\./,
  );
});

test("a save during an Auto Save publishes once that one is done", async () => {
  const f = fixture("script", false, "alias: Hall\nsequence: []\n");
  f.doc.save = async () => false;
  workspace.onDidCloseTextDocument = () => ({ dispose() {} });
  workspace.onDidSaveTextDocument = (listener: (doc: unknown) => void) => {
    queueMicrotask(() => {
      f.doc.isDirty = false;
      f.draft.text = f.doc.getText();
      listener(f.doc);
    });
    return { dispose() {} };
  };

  await f.save();

  assert.equal(f.landed.length, 1);
});

test("a reconnect during local staging keeps existing and new drafts local", async () => {
  for (const fresh of [false, true]) {
    const f = fixture("script", fresh);
    const stage = f.doc.save.bind(f.doc);
    f.doc.save = async () => {
      const result = await stage();
      f.reconnect();
      return result;
    };
    await assert.rejects(f.save(), /changed/);
    assert.deepEqual(f.calls, ["stage"]);
    assert.equal(f.draft.snapshot?.text, f.text);
  }
});

function changedScript(keepPrevious?: () => boolean) {
  return fixture(
    "script",
    false,
    "alias: Changed\nsequence: []\n",
    undefined,
    keepPrevious,
  );
}

test("save, comparison and recovery show the host without its private proxy path", async () => {
  const f = changedScript(() => true);
  const messages: string[] = [];
  const record = (message: string) => {
    messages.push(message);
  };
  window.showWarningMessage = record;
  window.showInformationMessage = record;
  commands.executeCommand = (
    command: string,
    _left: unknown,
    _right: unknown,
    title: string,
  ) => {
    assert.equal(command, "vscode.diff");
    record(title);
  };
  await f.save();
  f.api.open = async () => ({
    key: "hall",
    revision: "next",
    config: { alias: "Changed", sequence: [] },
  });
  window.showQuickPick = (items: unknown[], options: { title: string }) => {
    record(options.title);
    return items[0];
  };
  await f.compare();
  await f.reload();
  await f.restore();
  assert.equal(messages.length, 3);
  for (const message of messages) {
    assert.match(message, /one\.example:8123|in your home/);
    assert.doesNotMatch(message, /https:|private-proxy/);
  }
});

test("an opted-in publish keeps the previous revision in memory and restores locally", async () => {
  const f = changedScript(() => true);
  await f.save();
  assert.deepEqual(f.persisted, [undefined]);
  assert.equal(f.draft.hasPrevious, true);
  f.api.open = async () => ({
    key: "hall",
    revision: "next",
    config: { alias: "Changed", sequence: [] },
  });
  window.showInformationMessage = async () => "Put It Back";
  await f.restore();
  assert.deepEqual(f.calls, [
    "stage",
    "publish",
    "persist",
    "comparison",
    "diff",
    "edit",
    "stage",
  ]);
  assert.equal(f.doc.getText(), "alias: Hall\n");
  assert.equal(f.draft.text, f.doc.getText());
  assert.equal(f.draft.revision, "next");
  assert.equal(f.draft.recovery?.previous, undefined);
});

test("a newer saved revision during review cancels putting it back", async () => {
  const f = changedScript(() => true);
  const errors: string[] = [];
  window.showErrorMessage = (message: string) => void errors.push(message);
  await f.save();
  let revision = "next";
  f.api.open = async () => ({
    key: "hall",
    revision,
    config: { alias: "Changed" },
  });
  window.showInformationMessage = async () => {
    revision = "newer";
    return "Put It Back";
  };
  await f.restore();
  assert.match(errors.join(), /changed in Home Assistant again/);
  assert.deepEqual(f.calls, [
    "stage",
    "publish",
    "persist",
    "comparison",
    "diff",
  ]);
  assert.equal(f.doc.getText(), f.text);
});

test("successful saves skip previous revisions by default and when disabled", async () => {
  for (const keepPrevious of [undefined, () => false]) {
    const f = changedScript(keepPrevious);
    await f.save();
    assert.equal(f.draft.hasPrevious, false);
    assert.equal(f.draft.recovery, undefined);
    await assert.rejects(f.restore(), /No previous revision/);
    assert.deepEqual(f.calls, ["stage", "publish", "persist"]);
  }
});

test("putting the previous revision back keeps line endings and stops when the draft goes", async () => {
  for (const when of ["answer", "edit", "save", "none"]) {
    const errors: string[] = [];
    window.showErrorMessage = (message: string) => void errors.push(message);
    const f = fixture("script", false, "alias: New\r\nsequence: []\r\n");
    f.data.supportsSchemas = false;
    f.api.save = async () => ({ loaded: false, revision: "next" });
    window.showWarningMessage = async () => undefined;
    window.showInformationMessage = async () => {
      if (when === "answer") f.signOut();
      return "Put It Back";
    };
    await f.save();
    f.api.open = async () => ({
      key: "hall",
      revision: "next",
      config: { alias: "New" },
    });
    f.calls.length = 0;
    const apply = workspace.applyEdit;
    workspace.applyEdit = async (edit: unknown) => {
      const result = await apply(edit);
      if (when === "edit") f.signOut();
      return result;
    };
    const stage = f.doc.save.bind(f.doc);
    f.doc.save = async () => {
      if (when === "save") throw new Error("The save changed");
      return stage();
    };
    await f.restore();
    if (when === "none") {
      assert.deepEqual(errors, []);
      assert.equal(f.draft.text, "alias: Hall\r\n");
    } else assert.match(errors.join(), /changed/);
    assert.equal(f.calls.includes("edit"), when !== "answer");
    assert.equal(f.calls.includes("stage"), when === "none");
    assert.equal(f.draft.revision, "next");
    assert.equal(f.draft.busy, false);
  }
});

test("cancelling the scene reload warning keeps new and existing scenes local", async () => {
  for (const fresh of [false, true]) {
    const { save, draft, calls, text } = fixture(
      "scene",
      fresh,
      'name: Hall\nentities:\n  light.hall: "on"\n',
    );
    window.showWarningMessage = (
      _: string,
      options: { modal: boolean; detail: string },
      ...choices: { title: string }[]
    ) => {
      calls.push("review");
      assert.equal(options.modal, true);
      assert.match(options.detail, /temporary scenes/i);
      assert.match(options.detail, /does not activate/i);
      assert.deepEqual(
        choices.map((choice) => choice.title),
        ["Save Scene", "Save and Don’t Ask Again"],
      );
      return undefined;
    };
    await save();
    assert.deepEqual(calls, ["stage", "review"]);
    assert.equal(draft.snapshot?.text, text);
    assert.equal(draft.revision, fresh ? "" : "old");
  }
});

test("scene approval publishes once and cannot cross a reconnect", async () => {
  for (const stale of [false, true]) {
    const { save, draft, calls, reconnect } = fixture(
      "scene",
      false,
      'name: Hall\nentities:\n  light.hall: "on"\n',
    );
    window.showWarningMessage = () => {
      calls.push("review");
      if (stale) reconnect();
      return { id: "save" };
    };
    if (stale) {
      await assert.rejects(save(), /changed during review/);
      assert.deepEqual(calls, ["stage", "review"]);
    } else {
      await save();
      assert.deepEqual(calls, ["stage", "review", "publish", "persist"]);
      assert.equal(draft.snapshot, undefined);
    }
  }
});

test("save and review stay distinct when both buttons translate identically", async (context) => {
  // This also puts English back for the tests below.
  useDutch(context);
  const { initializeTranslations } = await import("../../../src/i18n.ts");
  initializeTranslations("nl", {
    t: (key: string) =>
      ["Review", "Save Anyway"].includes(key) ? "Verder" : key,
  } as unknown as typeof import("vscode").l10n);
  for (const index of [0, 1]) {
    const { save, calls } = fixture("automation");
    window.showWarningMessage = (
      _: string,
      _options: unknown,
      ...buttons: { title: string }[]
    ) => {
      assert.deepEqual(
        buttons.map((b) => b.title),
        ["Verder", "Verder"],
      );
      return buttons[index];
    };
    await save();
    assert.deepEqual(calls, [
      "stage",
      "light.turn_on",
      ...(index === 0 ? ["reveal"] : ["publish", "persist"]),
    ]);
  }
});

const scene = 'name: Hall\nentities:\n  light.hall: "on"\n';

test("the scene warning comes once per window", async () => {
  const { save, calls, doc, draft, api } = fixture("scene", false, scene);
  const published = () => calls.filter((call) => call === "publish").length;

  // Cancelling is no answer, so the next save asks again.
  window.showWarningMessage = () => undefined;
  await save();
  assert.equal(published(), 0);
  window.showWarningMessage = () => ({ id: "save" });
  await save();
  assert.equal(published(), 1);

  api.open = async () => ({
    key: "hall",
    revision: "next",
    config: { alias: "Hall" },
  });
  draft.text = scene.replace("Hall", "Lobby");
  doc.getText = () => draft.text;
  window.showWarningMessage = () => assert.fail("asked twice in one window");
  await save();
  assert.equal(published(), 2);

  let asked = false;
  window.showWarningMessage = () => {
    asked = true;
  };
  await fixture("scene", false, scene).save();
  assert.ok(asked, "another window asks for itself");
});

test("the scene warning stays away after saying so", async () => {
  const stored = new Map<string, unknown>();
  const remembered = {
    get: (key: string) => stored.get(key),
    async update(key: string, value: unknown) {
      stored.set(key, value);
    },
  };
  const window1 = fixture(
    "scene",
    false,
    scene,
    undefined,
    undefined,
    remembered,
  );
  window.showWarningMessage = () => ({ id: "remember" });
  await window1.save();
  assert.ok(window1.calls.includes("publish"));

  const window2 = fixture(
    "scene",
    false,
    scene,
    undefined,
    undefined,
    remembered,
  );
  window.showWarningMessage = () => assert.fail("asked again");
  await window2.save();
  assert.ok(window2.calls.includes("publish"));
});

test("reloading a tab without edits does not ask", async () => {
  const f = fixture("script", false, "alias: Hall\nsequence: []\n");
  f.draft.reset(
    { key: "hall", revision: "old", ownership: "managed", config: {} },
    f.text,
  );
  f.doc.isDirty = false;
  let reads = 0;
  f.api.open = async () => {
    reads++;
    return { key: "hall", revision: "new", config: { alias: "Lobby" } };
  };
  window.showWarningMessage = () => assert.fail("nothing gets lost");
  await f.reload();
  assert.equal(reads, 1);
  assert.equal(f.doc.getText(), "alias: Lobby\n");
  assert.equal(f.draft.revision, "new");
});

test("reloading what the tab already has keeps its comments and its undo", async () => {
  const f = fixture(
    "script",
    false,
    "# Mine\nalias: Changed\nsequence: []\n",
    undefined,
    () => true,
  );
  window.showWarningMessage = () => ({ id: "publish" });
  await f.save();
  f.api.open = async () => ({
    key: "hall",
    revision: "next",
    config: { alias: "Changed" },
  });
  window.showWarningMessage = () => assert.fail("nothing gets lost");
  await f.reload();
  assert.equal(f.doc.getText(), f.text);
  assert.equal(f.draft.hasPrevious, true);
});

test("a save tells what landed, and whether typing went on", async () => {
  const f = fixture("script", false, "alias: Changed\nsequence: []\n");
  await f.save();
  assert.equal(f.landed.length, 1);
  const { ref, submitted, loaded, newer } = f.landed[0];
  assert.deepEqual(
    { ref, submitted, loaded, newer },
    { ref: f.draft.ref, submitted: f.text, loaded: true, newer: false },
  );

  const typing = fixture("script", false, "alias: Changed\nsequence: []\n");
  const { save } = typing.api;
  typing.api.save = async (...args) => {
    typing.doc.getText = () => "alias: Newer\n";
    return save(...args);
  };
  await typing.save();
  assert.equal(typing.landed[0].newer, true);
});

test("a save without an answer never lands, and is not sent again", async () => {
  const f = fixture("script", false, "alias: Changed\nsequence: []\n");
  let writes = 0;
  f.api.save = async () => {
    writes++;
    throw Object.assign(new Error("lost"), { code: "uncertain_save" });
  };
  await assert.rejects(f.save(), /lost/);
  assert.equal(writes, 1);
  assert.deepEqual(f.landed, []);
  assert.equal(f.draft.unanswered, true);
});

test("See What compares with what the tab had before", async () => {
  const messages: string[] = [];
  window.showInformationMessage = async (message: string) =>
    void messages.push(message);
  const shown: unknown[][] = [];
  function open(f: ReturnType<typeof fixture>) {
    f.files.originalComparison = ((_uri: unknown, text: string) =>
      text) as unknown as typeof f.files.originalComparison;
    commands.executeCommand = async (
      _: string,
      left: unknown,
      right: unknown,
    ) => {
      const label = (uri: unknown) =>
        uri === f.doc.uri ? "tab" : typeof uri === "string" ? uri : "saved";
      shown.push([label(left), label(right)]);
    };
  }

  // Without edits, the tab has the new version. That works offline too.
  const clean = fixture();
  open(clean);
  clean.disconnect();
  await clean.change("alias: Before\n");

  const edited = fixture();
  open(edited);
  edited.draft.receive(
    { key: "hall", revision: "new", ownership: "managed", config: {} },
    edited.text,
    true,
  );
  await edited.change("alias: Before\n");
  await edited.change();
  assert.deepEqual(shown, [
    ["alias: Before\n", "tab"],
    ["alias: Before\n", "saved"],
    ["saved", "tab"],
  ]);
  assert.deepEqual(messages, [
    "Put the version of script.hall from before this change back as a draft? Nothing changes in your home until you save it.",
    "Put the version of script.hall from before this change back as a draft? Nothing changes in your home until you save it.",
    "Spook did not see the version from before this change.",
  ]);
});

// Somebody else saved, and the tab took the new version by itself.
function changedElsewhere() {
  const f = fixture();
  const text = "alias: Theirs\n";
  let revision = "new";
  f.draft.reset(
    { key: "hall", revision, ownership: "managed", config: {} },
    text,
  );
  f.doc.isDirty = false;
  f.api.open = async () => ({
    key: "hall",
    revision,
    config: { alias: "Theirs" },
  });
  return {
    ...f,
    changeAgain: () => (revision = "newer"),
  };
}

test("See What puts the version from before the change back as a draft", async () => {
  const f = changedElsewhere();
  const buttons: string[][] = [];
  window.showInformationMessage = async (
    _message: string,
    ...actions: string[]
  ) => {
    buttons.push(actions);
    return actions[0];
  };
  const write = f.doc.getText();
  await f.change("alias: Before # mine\n");
  assert.deepEqual(buttons, [["Put It Back"]]);
  assert.notEqual(f.doc.getText(), write);
  assert.equal(f.doc.getText(), "alias: Before # mine\n");
  assert.equal(f.draft.text, f.doc.getText());
  // Saving starts from what Home Assistant has now.
  assert.equal(f.draft.revision, "new");
  assert.ok(f.draft.snapshot);
  assert.ok(!f.calls.includes("publish"));
});

test("See What asks before it replaces edits in the tab", async () => {
  for (const answer of [undefined, "Replace My Edits"]) {
    const f = fixture();
    const typed = f.doc.getText();
    f.draft.receive(
      { key: "hall", revision: "new", ownership: "managed", config: {} },
      typed,
      true,
    );
    f.api.open = async () => ({
      key: "hall",
      revision: "new",
      config: { alias: "Theirs" },
    });
    window.showInformationMessage = async (
      _message: string,
      ...actions: string[]
    ) => actions[0];
    const asked: string[] = [];
    window.showWarningMessage = async (message: string) => {
      asked.push(message);
      return answer;
    };
    await f.change("alias: Before\n");
    assert.match(asked[0], /Replace your edits to script\.hall\?/);
    assert.equal(f.doc.getText(), answer ? "alias: Before\n" : typed);
    assert.equal(f.draft.revision, answer ? "new" : "old");
    assert.equal(f.draft.conflict, !answer);
  }
});

test("a change after the comparison stops putting it back", async () => {
  const f = changedElsewhere();
  const errors: string[] = [];
  window.showErrorMessage = (message: string) => void errors.push(message);
  window.showInformationMessage = async (
    _message: string,
    ...actions: string[]
  ) => {
    f.changeAgain();
    return actions[0];
  };
  const text = f.doc.getText();
  await f.change("alias: Before\n");
  assert.match(errors.join(), /changed in Home Assistant again/);
  assert.equal(f.doc.getText(), text);
});

test("See What finds the version from before in the earlier versions", async () => {
  const f = fixture();
  f.options.findVersion = async (draft, revision) => {
    assert.equal(draft, f.draft);
    assert.equal(revision, "old");
    return "alias: Kept\n";
  };
  const messages: string[] = [];
  window.showInformationMessage = async (message: string) =>
    void messages.push(message);
  await f.change();
  assert.match(messages[0], /from before this change back as a draft/);
});

test("a save hands the text, and what was there before it, to the history", async () => {
  const f = changedScript(() => true);
  f.api.open = async () => ({
    key: "hall",
    revision: "old",
    config: { alias: "Hall" },
  });
  await f.save();
  assert.equal(f.kept.length, 1);
  const [{ item, save }] = f.kept;
  assert.deepEqual(item, {
    home: f.draft.home,
    ref: { kind: "script", id: "script.hall" },
    key: "hall",
  });
  assert.equal(save.text, f.text);
  assert.equal(save.revision, "next");
  assert.deepEqual(save.config, { alias: "Changed", sequence: [] });
  assert.equal(save.before?.revision, "old");
  assert.deepEqual(save.before?.config, { alias: "Hall" });
});

test("a save that Home Assistant did not take is not in the history", async () => {
  const f = changedScript(() => true);
  f.api.save = async () => {
    throw new Error("No room");
  };
  await f.save().catch(() => undefined);
  assert.deepEqual(f.kept, []);
});

test("saving without a connection keeps the draft, without a question or an error", async () => {
  for (const fresh of [false, true]) {
    for (const source of [undefined, "alias: [\n"]) {
      const f = fixture("automation", fresh, source);
      window.showWarningMessage = () => assert.fail("Nobody can answer this");
      f.disconnect();
      await f.save();
      assert.deepEqual(f.calls, ["stage", "kept"]);
      assert.equal(f.draft.snapshot?.text, f.text);
      assert.equal(f.draft.revision, fresh ? "" : "old");
    }
  }
});

test("without edits there is nothing to keep, connected or not", async () => {
  const f = fixture();
  const said: string[] = [];
  f.draft.settle("old", f.text);
  window.setStatusBarMessage = (message: string) => said.push(message);
  f.disconnect();
  await f.save();
  assert.deepEqual(f.calls, ["stage"]);
  assert.deepEqual(said, ["There are no edits to save."]);
});

function rejecting(code: string, kind: DocumentRef["kind"] = "dashboard") {
  const f = fixture(kind);
  f.api.save = async () => {
    throw Object.assign(new Error(code), { code });
  };
  return f;
}

test("a save that finds another version offers both together, or fails as before", async () => {
  const shown = rejecting("conflict");
  shown.options.combine = async () => true;
  // The options are read once, so this needs its own editor.
  const save = draftEdits(
    shown.options as unknown as Parameters<typeof draftEdits>[0],
  ).save;
  await save(shown.doc as unknown as TextDocument, shown.draft);
  assert.deepEqual(shown.landed, []);
  assert.ok(shown.draft.snapshot);

  const asked = rejecting("conflict");
  await assert.rejects(asked.save(), { code: "conflict" });
  assert.deepEqual(asked.calls, ["stage", "combine"]);
});

test("a save without an answer is never sent again, and is looked up instead", async () => {
  const f = rejecting("uncertain_save");
  await assert.rejects(f.save(), { code: "uncertain_save" });
  assert.deepEqual(f.calls, ["stage", "lost"]);
  assert.equal(f.lost[0].submitted, f.text);
  assert.deepEqual(f.lost[0].config, { views: [] });
  assert.equal(f.draft.unanswered, true);
  assert.deepEqual(f.landed, []);

  for (const outcome of [
    "saved",
    "unsaved",
    "unreadable",
    "changed",
  ] as const) {
    const known = rejecting("uncertain_save");
    known.options.unanswered = async () => outcome;
    const { save } = draftEdits(
      known.options as unknown as Parameters<typeof draftEdits>[0],
    );
    const saving = save(known.doc as unknown as TextDocument, known.draft);
    if (outcome === "changed")
      await assert.rejects(saving, { code: "conflict" });
    else await saving;
    assert.equal(known.calls.includes("combine"), outcome === "changed");
  }
});

const commented = `alias: Hall
sequence:
  # Only the lamp
  - action: light.turn_on
    data:
      brightnes: 123
  # entity_id: light.old
  - delay: 5
`;

type Asked = { message: string; detail: string; titles: string[] };

function answers(...picks: string[]) {
  const asked: Asked[] = [];
  window.showWarningMessage = (
    message: string,
    { detail }: { detail: string },
    ...choices: { title: string }[]
  ) => {
    asked.push({ message, detail, titles: choices.map(({ title }) => title) });
    return choices.find(({ title }) => title === picks[asked.length - 1]);
  };
  return asked;
}

test("a save can keep comments as notes first, and asks everything once", async () => {
  const { save, doc, calls, landed } = fixture("script", false, commented);
  const asked = answers("Save Anyway", "Keep as Notes and Save");
  await save();

  assert.equal(asked.length, 2);
  assert.deepEqual(asked[1].titles, [
    "Keep as Notes and Save",
    "Save",
    "Save and Don’t Ask Again About These",
  ]);
  assert.match(asked[1].detail, /1 comment can stay.*\nLine 3: # Only/);
  assert.match(asked[1].detail, /Lost either way: 1 comment\nLine 7: # entity/);

  const text = doc.getText();
  assert.match(text, /- action: light\.turn_on\n {4}note: Only the lamp\n/);
  assert.match(text, /# entity_id: light\.old/);
  // The draft has the notes before anything goes to Home Assistant.
  assert.deepEqual(
    calls.filter((call) => call !== "light.turn_on"),
    ["stage", "edit", "stage", "publish", "persist"],
  );
  assert.equal(landed[0].submitted, text);
});

test("typing while the notes are put in place asks again", async () => {
  const { save, doc, calls } = fixture("script", false, commented);
  const asked = answers("Save Anyway", "Keep as Notes and Save");
  const { applyEdit } = workspace;
  workspace.applyEdit = async (edit: unknown) => {
    await applyEdit(edit);
    return applyEdit({
      edits: [
        {
          range: { start: { offset: 0 }, end: { offset: 0 } },
          text: "# More\n",
        },
      ],
    });
  };
  await save();
  assert.equal(asked.length, 3);
  assert.match(doc.getText(), /^# More\n/);
  assert.ok(!calls.includes("publish"));
});

test("an editor that refuses the notes saves nothing", async () => {
  const { save, doc, calls } = fixture("script", false, commented);
  answers("Save Anyway", "Keep as Notes and Save");
  workspace.applyEdit = async () => false;
  await assert.rejects(save(), /Nothing was saved/);
  assert.equal(doc.getText(), commented);
  assert.ok(!calls.includes("publish"));
});

test("without a comment that can stay, the question is as it was", async () => {
  const { save, calls } = fixture(
    "script",
    false,
    "alias: Hall\nsequence:\n  # entity_id: light.old\n  - delay: 5\n",
  );
  const asked = answers("Save");
  await save();
  assert.deepEqual(asked[0].titles, [
    "Save",
    "Save and Don’t Ask Again About These",
  ]);
  assert.match(asked[0].detail, /^Line 3: # entity_id/);
  assert.ok(calls.includes("publish"));
});

test("reloading does not ask about quotes, or change them", async () => {
  const before = "alias: Hall\ntriggers:\n  - trigger: state\n    to: on\n";
  const f = fixture("automation", false, before);
  f.api.open = async () => ({
    key: "hall",
    revision: "new",
    config: {
      alias: "Hall",
      triggers: [{ trigger: "state", to: "on" }],
    } as { alias: string },
  });
  window.showWarningMessage = () => assert.fail("nothing gets lost");
  await f.reload();
  assert.equal(f.doc.getText(), before);
  assert.equal(f.draft.original, before);
  assert.equal(f.draft.snapshot, undefined);
});

test("a new dashboard that failed is looked up, and says why when it is not there", async () => {
  for (const [code, outcome] of [
    ["storage_error", "saved"],
    ["not_editable", "changed"],
    ["storage_error", "unsaved"],
  ] as const) {
    const f = fixture("dashboard", true);
    f.options.unanswered = async (save) => {
      f.lost.push(save);
      return outcome;
    };
    const remote = f.options.current() as Record<string, unknown>;
    remote.client = {
      result: {
        capabilities: ["dashboard.create", "dashboard.open", "dashboard.save"],
      },
      async request(command: string) {
        if (command === "get_panels") return {};
        assert.equal(command, "spook/editor/create_dashboard");
        throw Object.assign(new Error("No room"), { code });
      },
    };
    window.showInputBox = async ({ value }: { value: string }) =>
      value || "Wall panel";

    if (outcome === "unsaved") await assert.rejects(f.save(), /No room/);
    else await f.save();
    assert.equal(f.lost.length, 1);
    assert.match(f.lost[0].path!, /-/);
  }
});
