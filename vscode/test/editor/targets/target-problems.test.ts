import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Diagnostic, ExtensionContext, TextDocument } from "vscode";
import { sections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={registerCommand(){}}, Disposable={from(){}};
export const languages={
  registerCodeActionsProvider(){}, registerHoverProvider(){},
  onDidChangeDiagnostics(fn){this.changed=fn},
};
export const window={onDidChangeTextEditorSelection(){},onDidChangeActiveTextEditor(){},onDidChangeWindowState(){},onDidChangeVisibleTextEditors(){}};
export const workspace={
  isTrusted:true,
  getConfiguration:()=>({get:(_,fallback)=>fallback}),
  getWorkspaceFolder:()=>({uri:{scheme:"file"}}),
  onDidSaveTextDocument(){},onDidChangeConfiguration(){},onDidOpenTextDocument(){},onDidChangeTextDocument(){},
  onDidCloseTextDocument(fn){this.close=fn}
};
export const DiagnosticSeverity={Warning:1}, CodeActionKind={QuickFix:"quickfix"},CodeActionTriggerKind={Automatic:2};
export const Uri={},FileType={},FileSystemError=class{},ColorThemeKind={},env={},MarkdownString=class{};
export class Range {
  constructor(start,end){Object.assign(this,{start,end})}
  contains(other){return this.start<=other.start && other.end<=this.end}
}
export class Diagnostic {constructor(range,message,severity){Object.assign(this,{range,message,severity})}}
export class Hover {}
export class WorkspaceEdit {}
export class CodeAction {}
`);
const { languages, window, workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "vscode" ? { url: api, shortCircuit: true } : next(id, ctx);
  },
});
const { missingIn } =
  await import("../../../src/editor/targets/ignore/missing.ts");
const { leaveIgnored, weighProblems } =
  await import("../../../src/editor/validation/calm/calm-problems.ts");
const { registerTargetProblems } =
  await import("../../../src/editor/targets/target-problems.ts");
hooks.deregister();

const script = `sequence:
  - variables:
      before: "{{ states('light.old') }}"
      guessed: "{{ states('light.neew') }}"
      disabled: "{{ is_state('light.disabled', 'on') }}"
      missing: "{{ states('sensor.unknown') }}"
`;

async function fixture(
  t: TestContext,
  linked: boolean,
  body = script,
  states: unknown[] = [],
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let text = linked
    ? "first:\n  sequence: []\nsecond:\n" + body.replace(/^./gm, "  $&")
    : body;
  const uri = {
    scheme: linked ? "file" : "spook",
    path: "/home/scripts.yaml",
    toString: () => "/home/scripts.yaml",
  };
  const doc = {
    uri,
    version: 1,
    getText: () => text,
    positionAt: (i: number) => i,
  };
  const draft = { kind: "script" } as Draft;
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") {
          reads++;
          return [...states] as T;
        }
        assert.equal(type, "spook/editor/target_registry");
        return {
          entities: [
            { id: "light.new" },
            { id: "light.disabled", disabled: true },
          ],
          areas: [],
          devices: [],
          labels: [],
          floors: [],
          entity_renames: { "light.old": "light.new" },
        } as T;
      },
    },
    ["target.registry"],
  );
  window.visibleTextEditors = [{ document: doc }];
  workspace.textDocuments = [doc];
  let shown: Diagnostic[] = [];
  let external: unknown[] = [];
  let writes = 0;
  const emit = () => languages.changed({ uris: [uri] });
  languages.getDiagnostics = () => [...shown, ...external];
  languages.createDiagnosticCollection = () => ({
    set(_: unknown, items: Diagnostic[]) {
      shown = items;
      writes++;
      emit();
    },
    delete() {
      shown = [];
    },
  });
  const targets = registerTargetProblems(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => (linked ? undefined : draft),
    () => (linked ? undefined : data),
    (async () =>
      linked
        ? {
            data,
            current: () => true,
            sections: sections(text, "script"),
            domain: "script",
            dashboard: false,
          }
        : undefined) as Parameters<typeof registerTargetProblems>[3],
  );
  async function look() {
    targets.update();
    t.mock.timers.tick(450);
    await setImmediate();
  }
  await look();
  return {
    text,
    look,
    reads: () => reads,
    write(next: string) {
      text = next;
      doc.version++;
    },
    doc: doc as unknown as TextDocument,
    targets,
    shown: () => shown,
    writes: () => writes,
    check(...diagnostics: unknown[]) {
      external = diagnostics;
      emit();
    },
    close: () => workspace.close(doc),
  };
}

test("linked template-only references warn only for confirmed renames at document offsets", async (t) => {
  const h = await fixture(t, true);
  const items = h.shown();
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.code, "target.renamed");
  assert.equal(item.severity, 1);
  assert.match(item.message, /light\.new/);
  const start = h.text.indexOf("light.old");
  assert.deepEqual(item.range, new Range(start, start + "light.old".length));
});

test("a managed template rename supersedes only the matching occurrence until cleared", async (t) => {
  const h = await fixture(
    t,
    false,
    script +
      `      again: "{{ states('light.old') }}"
`,
  );
  const original = h.shown();
  assert.equal(original.length, 2);
  const start = h.text.indexOf("light.old");
  const check = {
    source: "Spook templates",
    code: "template.renamed",
    range: new Range(start - 1, start + "light.old".length + 1),
  };
  h.check({ ...check, source: "Other" }, { ...check, code: "other" });
  assert.deepEqual(h.shown(), original);
  h.check(check);
  assert.deepEqual(h.shown(), [original[1]]);
  h.check();
  assert.deepEqual(h.shown(), original);
  assert.equal(h.writes(), 3);
  h.check(check);
  h.close();
  h.check();
  assert.deepEqual(h.shown(), []);
});

test("only what is missing can be ignored, what is disabled the panel never has", async (t) => {
  const h = await fixture(
    t,
    false,
    `sequence:
  - action: light.turn_on
    target:
      entity_id: [light.gone, light.disabled]
`,
  );
  const said = h.shown().map((item) => [item.code, missingIn(item)]);
  assert.deepEqual(said, [
    ["target.missing", { finds: "entity", id: "light.gone" }],
    ["target.disabled", undefined],
  ]);
});

test("an entity that was made just now is not missing", async (t) => {
  const state = (entity_id: string) => ({ entity_id, state: "on" });
  const states = [state("light.hall")];
  const body = `sequence:
  - action: light.turn_on
    target:
      entity_id: light.hall
`;
  const h = await fixture(t, false, body, states);
  t.mock.timers.tick(10_000);
  await h.look();
  assert.equal(h.reads(), 1);

  // Without an entry in the registry, no event says that it is there.
  states.push(state("light.fresh"));
  h.write(body.replace("light.hall", "light.fresh"));
  await h.look();
  assert.deepEqual(h.shown(), []);
  assert.equal(h.reads(), 2);
});

for (const linked of [false, true])
  test(`what is ignored says so to who replaces it, in a ${linked ? "file" : "draft"}`, async (t) => {
    t.after(() => leaveIgnored());
    const body = `sequence:
  - action: light.turn_on
    target:
      entity_id: [light.gone, light.lost]
  - action: light.turn_off
    target:
      entity_id: light.gone
`;
    const h = await fixture(t, linked, body);
    const source = await h.targets.resolve(h.doc);
    const ignored = () =>
      ["light.gone", "light.lost"].filter((id) =>
        source?.ignored({ kind: "entity", id }),
      );
    assert.deepEqual(ignored(), []);

    // One of the two still has its warning.
    const last = h.text.lastIndexOf("light.gone");
    leaveIgnored((_, item) => (item.range.start as unknown) === last);
    weighProblems(h.doc.uri);
    assert.deepEqual(ignored(), []);

    leaveIgnored((_, item) => missingIn(item)?.id === "light.gone");
    weighProblems(h.doc.uri);
    assert.deepEqual(ignored(), ["light.gone"]);
    assert.equal(source?.ignored({ kind: "label", id: "light.gone" }), false);
  });

test("a lost connection leaves every line, and looks again when it is back", async (t) => {
  const h = await fixture(t, true);
  const before = h.shown();
  const writes = h.writes();
  assert.equal(before.length, 1);
  h.targets.hold();
  h.targets.refreshConfiguration();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.deepEqual(h.shown(), before);
  assert.equal(h.writes(), writes);

  h.targets.update();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(h.writes(), writes + 1);
});
