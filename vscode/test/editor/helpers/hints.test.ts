import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

import type { Diagnostic, ExtensionContext, TextDocument, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // Hints about helpers of Spook.
  export const languages = {}, window = {}, workspace = {};
  export const DiagnosticSeverity = {Error: 0, Warning: 1, Information: 2, Hint: 3};
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class Diagnostic {
    constructor(range, message, severity) {Object.assign(this, {range, message, severity})}
  }
  export const Uri = {parse: (value) => value};
`);
const { DiagnosticSeverity, languages, Range, window, workspace } =
  await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerHelperHints } =
  await import("../../../src/editor/helpers/hints.ts");
hooks.deregister();

const home = "https://home.example.test/";
const draftText = `alias: Hall
actions:
  - if: "{{ (now() - states.light.desk.last_changed).seconds > 60 }}"
    then: []
`;
const fileText = `automation:
  - alias: Hall
    triggers: []
    actions:
      - delay: "{{ 5 }}"
template:
  - sensor:
      - name: Desk
        state: "{{ states('sensor.desk') | float + 1 }}"
  - sensor:
      - name: Token
        state: "{{ 1 }}"
        attributes:
          api_key: abcdef
light: "{{ outside }}"
`;

type Asked = { kind: string; text: string };

function setup(t: TestContext, { text = draftText, file = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = new Map<string, ((event?: unknown) => void)[]>();
  const listen = (name: string) => (run: (event?: unknown) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), run]);
    return { dispose() {} };
  };
  const fire = (name: string, event?: unknown) =>
    listeners.get(name)?.forEach((run) => run(event));

  const settings: Record<string, boolean> = {};
  const others: Partial<Diagnostic>[] = [];
  let shown: readonly Diagnostic[] = [];
  const uri = {
    scheme: file ? "file" : "spook",
    path: "/config/configuration.yaml",
    toString: () => "one",
  } as Uri;
  const state = { text, hints: [] as unknown[], asked: [] as Asked[] };
  const doc = {
    uri,
    version: 1,
    isClosed: false,
    getText: () => state.text,
    positionAt(offset: number) {
      const lines = state.text.slice(0, offset).split("\n");
      return { line: lines.length - 1, character: lines.at(-1)!.length };
    },
  };
  const editor = { document: doc, selections: [{ active: { line: 0 } }] };
  Object.assign(languages, {
    createDiagnosticCollection: () => ({
      set: (_: Uri, items: Diagnostic[]) => (shown = items),
      delete: () => (shown = []),
      clear: () => (shown = []),
      dispose() {},
    }),
    getDiagnostics: () => [...others, ...shown],
    onDidChangeDiagnostics: listen("diagnostics"),
  });
  Object.assign(window, {
    activeTextEditor: editor,
    visibleTextEditors: [editor],
    onDidChangeTextEditorSelection: listen("select"),
    onDidChangeActiveTextEditor: listen("activate"),
    onDidChangeVisibleTextEditors: listen("visible"),
  });
  Object.assign(workspace, {
    isTrusted: true,
    textDocuments: [doc],
    getConfiguration: () => ({
      get: (key: string, value: unknown) => settings[key] ?? value,
    }),
    onDidChangeTextDocument: listen("edit"),
    onDidSaveTextDocument: listen("save"),
    onDidCloseTextDocument: listen("close"),
    onDidChangeConfiguration: listen("settings"),
    onDidGrantWorkspaceTrust: listen("trust"),
  });
  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities: ["editor.helper_hints"] },
      async request(_: string, asked: Asked) {
        state.asked.push(asked);
        return { hints: state.hints };
      },
    },
  } as unknown as Remote;
  const draft = { kind: "automation", home } as Draft;
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const hints = registerHelperHints(
    context,
    () => (file ? undefined : draft),
    (async (page: TextDocument) => ({
      sections: documentSections(page, undefined),
      authoringArea: "root",
      current: () => true,
    })) as unknown as Parameters<typeof registerHelperHints>[2],
  );
  t.after(() => context.subscriptions.forEach((item) => item?.dispose()));

  async function wait() {
    t.mock.timers.tick(750);
    await turn();
  }
  return {
    state,
    doc,
    remote,
    settings,
    others,
    editor,
    hints,
    fire,
    wait,
    shown: () => shown,
    hint(part: string, helper = "spook_time_in_state") {
      const from = state.text.indexOf(part);
      return {
        from,
        to: from + part.length,
        helper,
        sources: ["light.desk"],
      };
    },
    cursor(line: number) {
      editor.selections = [{ active: { line } }];
      fire("select");
    },
  };
}

test("a template that a helper of Spook does gets a hint with its page", async (t) => {
  const h = setup(t);
  h.state.hints = [h.hint("{{ (now()"), h.hint("{{ (", "something_else")];
  h.hints.changeHome(h.remote, home);
  await h.wait();
  assert.deepEqual(h.state.asked, [{ kind: "automation", text: draftText }]);
  const [item, ...more] = h.shown();
  assert.deepEqual(more, []);
  assert.equal(item.severity, DiagnosticSeverity.Hint);
  assert.equal(item.range.start.line, 2);
  assert.match(item.message, /helper for this: Time in state.*light\.desk/);
  const code = item.code as { target: unknown };
  assert.match(String(code.target), /^https:\/\/spook\.boo\/time-in-state/);

  // Another look at the same text asks nothing.
  h.fire("visible");
  h.hints.refresh();
  await h.wait();
  assert.equal(h.state.asked.length, 1);
});

test("a hint is never beside a problem, and comes back once that is solved", async (t) => {
  const h = setup(t);
  h.state.hints = [h.hint("{{ (now()", "spook_calibration")];
  const at = (line: number) => new Range({ line }, { line });
  h.others.push({ severity: 1, range: at(2) });
  h.hints.changeHome(h.remote, home);
  await h.wait();
  assert.equal(h.shown().length, 0);

  h.others[0].range = at(1);
  h.fire("diagnostics", { uris: [h.doc.uri] });
  assert.match(h.shown()[0].message, /Calibration/);

  h.others[0].range = at(2);
  h.fire("diagnostics", { uris: [h.doc.uri] });
  assert.equal(h.shown().length, 0);
});

test("a hint waits until somebody leaves the line, however long that takes", async (t) => {
  const h = setup(t);
  h.hints.changeHome(h.remote, home);
  await h.wait();

  h.state.hints = [h.hint("{{ (now()")];
  h.cursor(2);
  h.doc.version++;
  const place = { line: 2, character: 20 };
  h.fire("edit", {
    document: h.doc,
    contentChanges: [{ range: new Range(place, place), text: "x" }],
  });
  await h.wait();
  t.mock.timers.tick(60_000);
  assert.equal(h.state.asked.length, 2);
  assert.equal(h.shown().length, 0);

  h.cursor(3);
  assert.equal(h.shown().length, 1);
});

test("off, untrusted, an older Spook and another home ask nothing", async (t) => {
  const h = setup(t);
  h.state.hints = [h.hint("{{ (now()")];
  h.settings.spookHelpers = false;
  h.hints.changeHome(h.remote, home);
  await h.wait();
  h.settings.spookHelpers = true;
  h.settings.askHome = false;
  h.fire("settings", { affectsConfiguration: () => true });
  await h.wait();
  h.settings.askHome = true;
  workspace.isTrusted = false;
  h.hints.refresh();
  await h.wait();
  workspace.isTrusted = true;
  h.hints.changeHome({ ...h.remote, home: "https://other.test/" }, "other");
  await h.wait();
  const { capabilities } = h.remote.client.result;
  capabilities.length = 0;
  h.hints.changeHome(h.remote, home);
  await h.wait();
  assert.deepEqual(h.state.asked, []);

  capabilities.push("editor.helper_hints");
  h.hints.changeHome({ ...h.remote }, home);
  await h.wait();
  assert.equal(h.shown().length, 1);
  h.settings.spookHelpers = false;
  h.fire("settings", { affectsConfiguration: () => true });
  assert.equal(h.shown().length, 0);
});

test("a lost connection keeps the hints, signing out takes them away", async (t) => {
  const h = setup(t);
  h.state.hints = [h.hint("{{ (now()")];
  h.hints.changeHome(h.remote, home);
  await h.wait();
  h.hints.changeHome(undefined, home);
  await h.wait();
  assert.equal(h.shown().length, 1);
  h.hints.changeHome(undefined, undefined);
  assert.equal(h.shown().length, 0);
});

test("a credential in a draft stays here", async (t) => {
  const h = setup(t, { text: draftText + "variables:\n  api_key: abc\n" });
  h.hints.changeHome(h.remote, home);
  await h.wait();
  assert.deepEqual(h.state.asked, []);
});

test("of a file, only automations, scripts and template entities go along", async (t) => {
  const h = setup(t, { text: fileText, file: true });
  h.hints.changeHome(h.remote, home);
  await h.wait();
  await turn();
  assert.deepEqual(
    h.state.asked.map(({ kind, text }) => [kind, text.trim().split("\n")[0]]),
    [
      ["automation", "alias: Hall"],
      ["template", "sensor:"],
    ],
  );
  assert.ok(!JSON.stringify(h.state.asked).includes("abcdef"));
  assert.ok(!JSON.stringify(h.state.asked).includes("outside"));

  // What it finds is about the right place in the whole file.
  const block = h.state.asked[1].text;
  h.state.hints = [
    {
      from: block.indexOf("{{ states"),
      to: block.indexOf(" }}") + 3,
      helper: "spook_calibration",
      sources: ["sensor.desk"],
    },
  ];
  h.state.text = fileText.replace('      - delay: "{{ 5 }}"\n', "");
  h.doc.version++;
  h.hints.refresh();
  await h.wait();
  await turn();
  const [item] = h.shown();
  assert.equal(item.range.start.line, 7);
});
