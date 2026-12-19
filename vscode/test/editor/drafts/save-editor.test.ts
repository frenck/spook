import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import { inputFields } from "../../../src/editor/validation/input-schema.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},Range={},window={},workspace={},WorkspaceEdit={};
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
`);
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");
hooks.deregister();

function fixture(
  kind: "script" | "automation" | "dashboard" = "script",
  fresh = false,
  source?: string,
) {
  const home = "https://one.example/";
  const ref = { kind, id: kind + ".hall" };
  const key = fresh ? "new:hall" : "hall";
  const revision = fresh ? "" : "old";
  const draft = new Draft(home, ref, {
    key,
    snapshot: { text: "alias: Hall\n", revision },
  });
  const text =
    source ??
    (kind === "dashboard"
      ? "views: []\n"
      : `alias: Hall\n${kind === "script" ? "sequence" : "initial_state: false\nactions"}:\n  - action: light.turn_on\n    data:\n      brightnes: 123\n`);
  const calls: string[] = [];
  const doc = {
    uri: {},
    version: 1,
    isDirty: true,
    getText: () => text,
    positionAt: (offset: number) => ({
      line: text.slice(0, offset).split("\n").length - 1,
      offset,
    }),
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
  const remote = { home };
  const options = {
    dataFor: () => data,
    current: () => remote,
    files: {
      lookup: () => draft,
      persist: async () => {
        calls.push("persist");
      },
    },
    api: {
      open: async () => ({ key, revision, config: { alias: "Hall" } }),
      save: async () => {
        calls.push("publish");
        return { loaded: true, revision: "next" };
      },
    },
    refreshExplorer: () => {},
    stopInspection: () => {},
    paint: () => {},
  };
  const edits = draftEdits(
    options as unknown as Parameters<typeof draftEdits>[0],
  );
  return {
    save: () => edits.save(doc as unknown as TextDocument, draft),
    doc,
    draft,
    calls,
    text,
    data,
  };
}

test("review selects the unsupported key and keeps the staged script local", async () => {
  const { save, draft, calls, text } = fixture();
  window.showWarningMessage = (
    _: string,
    options: { modal: boolean; detail: string },
    ...choices: string[]
  ) => {
    assert.equal(options.modal, true);
    assert.match(options.detail, /Line 5 .*brightnes/);
    assert.deepEqual(choices, ["Review", "Save Anyway"]);
    return "Review";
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

test("Save Anyway publishes the reviewed automation once", async () => {
  const { save, draft, calls } = fixture("automation");
  window.showWarningMessage = () => "Save Anyway";
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on", "publish", "persist"]);
  assert.equal(draft.snapshot, undefined);
});

test("a newer buffer cannot be approved by an earlier warning", async () => {
  const { save, draft, calls, doc, text } = fixture();
  window.showWarningMessage = () => {
    doc.version++;
    doc.isDirty = true;
    return "Save Anyway";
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
  window.showWarningMessage = () => "Review";
  await save();
  assert.deepEqual(calls, ["stage", "light.turn_on", "reveal"]);
});
