import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { Diagnostic, ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";
import { actionIssues } from "../../../src/editor/validation/action-issues.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={registerCommand(id,callback){this[id]=callback}};
export const window={onDidChangeTextEditorSelection(){},onDidChangeActiveTextEditor(){},onDidChangeVisibleTextEditors(){},setStatusBarMessage(){}, showErrorMessage(message){throw new Error(message)}};
export const languages={onDidChangeDiagnostics(fn){this.changed=fn},registerCodeActionsProvider(selector,provider){this.provider=provider}};
export const workspace={
  isTrusted:true,getConfiguration:()=>({get:(_,fallback)=>fallback}),
  onDidOpenTextDocument(){},onDidCloseTextDocument(){},onDidChangeTextDocument(){},
  onDidSaveTextDocument(){},onDidChangeConfiguration(){},onDidGrantWorkspaceTrust(){}
};
export const CodeActionKind={QuickFix:"quickfix"},CodeActionTriggerKind={Automatic:2};
export class CodeAction {constructor(title,kind){Object.assign(this,{title,kind})}}
export class WorkspaceEdit {
  changes=[];
  replace(uri,range,text,metadata){this.changes.push({uri,range,text,metadata})}
}
export const DiagnosticSeverity={Error:0,Warning:1,Information:2};
export class Diagnostic {constructor(range,message,severity){Object.assign(this,{range,message,severity})}}
export class Range {
  constructor(start,end){Object.assign(this,{start,end})}
  isEqual(other){return this.start===other.start && this.end===other.end}
  contains(other){return typeof other==="number"? this.start<=other && other<=this.end : this.start<=other.start && this.end>=other.end}
  intersection(other){
    const start=Math.max(this.start,other.start),end=Math.min(this.end,other.end);
    if(start<=end)return new Range(start,end);
  }
}
`);
const { commands, window, languages, workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "vscode" ? { url: api, shortCircuit: true } : next(id, ctx);
  },
});
const { missingIn } =
  await import("../../../src/editor/targets/ignore/missing.ts");
const { registerTemplateChecks } =
  await import("../../../src/editor/templates/template-problems.ts");
hooks.deregister();

const text = `alias: 👻 On
sequence:
  - wait_template: "{{ is_state('input_boolean.ghost', 'On') }}"
`.replaceAll("\n", "\r\n");
const from = text.lastIndexOf("On");
const to = from + 2;
const finding = {
  from,
  to,
  severity: "warning",
  kind: "unknown_state",
  key: "unknown_state_suggestion",
  placeholders: {
    entity_id: "input_boolean.ghost",
    state: "On",
    suggestion: "on",
  },
};

function fixture(
  issue: unknown = finding,
  yaml = text,
  scheme = "spook",
  auto = false,
) {
  const text = yaml;
  const uri = {
    scheme,
    path: "/ghost.yaml",
    toString: () => scheme + ":/ghost.yaml",
  };
  let linked = true;
  const sent: string[] = [];
  const doc = {
    uri,
    version: 1,
    isClosed: false,
    getText: (range?: { start: number; end: number }) =>
      range ? text.slice(range.start, range.end) : text,
    offsetAt: (i: number) => i,
    positionAt: (i: number) => i,
  };
  const draft = { home: "https://one.test", kind: "script" } as Draft;
  const remote = {
    home: draft.home,
    address: draft.home,
    client: {
      result: { capabilities: ["template.check"] },
      async request(type: string, payload: unknown) {
        assert.equal(type, "spook/template/check");
        if (scheme !== "spook") {
          const { text } = payload as { text: string };
          sent.push(text);
          const start = text.lastIndexOf("On");
          return { findings: [{ ...finding, from: start, to: start + 2 }] };
        }
        sent.push((payload as { text: string }).text);
        assert.deepEqual(payload, {
          mode: "yaml",
          text,
          context: { kind: "script" },
        });
        return { findings: Array.isArray(issue) ? issue : [issue] };
      },
    },
  } as unknown as Remote;
  let published: Diagnostic[] = [];
  let local: unknown[] = [];
  languages.getDiagnostics = () => [...published, ...local];
  languages.createDiagnosticCollection = () => ({
    set(target: unknown, items: Diagnostic[]) {
      assert.equal(target, uri);
      published = items;
      languages.changed({ uris: [uri] });
    },
    get: () => published,
    delete() {
      published = [];
    },
    clear() {
      published = [];
    },
  });
  window.activeTextEditor = { document: doc };
  workspace.textDocuments = [doc];
  workspace.getConfiguration = () => ({ get: () => auto });
  window.visibleTextEditors = [window.activeTextEditor];
  const changeHome = registerTemplateChecks(
    { subscriptions: [] } as unknown as ExtensionContext,
    (id) => (id === uri && scheme === "spook" ? draft : undefined),
    async (document) =>
      linked
        ? {
            sections: documentSections(document, "script"),
            current: () => linked,
          }
        : undefined,
  );
  changeHome(remote);
  return {
    doc,
    sent,
    unlink: () => {
      linked = false;
      changeHome.refreshFiles();
    },
    reconnect: () => changeHome({ ...remote }),
    published: () => published,
    reply(next: unknown) {
      issue = next;
    },
    local(items: unknown[]) {
      local = items;
      languages.changed({ uris: [uri] });
    },
    check: () => commands["spook.checkTemplates"](),
    async fixes(diagnostics = published, cursor = from) {
      return (
        (await languages.provider.provideCodeActions(
          doc,
          new Range(cursor, cursor),
          { diagnostics, triggerKind: 1 },
          { isCancellationRequested: false },
        )) ?? []
      );
    },
  };
}

test("direct and reviewed state fixes share the diagnostic and edit only inside the quotes", async () => {
  const h = fixture();
  await h.check();
  const [diagnostic] = h.published();
  assert.equal(diagnostic.source, "Spook templates");
  assert.equal(diagnostic.code, "template.state");
  assert.equal(missingIn(diagnostic)?.id, "input_boolean.ghost:On");
  assert.deepEqual(diagnostic.range, new Range(from, to));
  const actions = await h.fixes();
  assert.equal(actions.length, 2);
  assert.equal(actions[0].title, "Change “On” to “on”");
  assert.equal(actions[1].title, "Review “On” → “on”…");
  for (const action of actions) {
    assert.equal(action.kind, "quickfix");
    assert.deepEqual(action.diagnostics, [diagnostic]);
  }
  const change = { uri: h.doc.uri, range: new Range(from, to), text: "on" };
  assert.deepEqual(actions[0].edit.changes, [
    { ...change, metadata: undefined },
  ]);
  assert.deepEqual(actions[1].edit.changes, [
    { ...change, metadata: { label: "On → on", needsConfirmation: true } },
  ]);
});

test("foreign diagnostics and mismatched ranges cannot borrow the state correction", async () => {
  const h = fixture();
  await h.check();
  const [diagnostic] = h.published();
  for (const change of [
    { source: "Other" },
    { code: "template.other" },
    { range: new Range(from - 1, to + 1) },
  ]) {
    assert.deepEqual(await h.fixes([{ ...diagnostic, ...change }]), []);
  }
});

test("same-home reconnection and document edits invalidate published state fixes and pending checks", async () => {
  for (const action of ["reconnect", "edit"]) {
    for (const pending of [false, true]) {
      const h = fixture();
      const request = h.check();
      if (!pending) await request;
      const diagnostics = h.published();
      if (action === "edit") h.doc.version++;
      else h.reconnect();
      await request;
      if (pending) assert.deepEqual(h.published(), []);
      assert.deepEqual(await h.fixes(diagnostics), []);
    }
  }
});

test("server offsets for another occurrence of the same word never edit an alias", async () => {
  const start = text.indexOf("On");
  const h = fixture({ ...finding, from: start, to: start + 2 });
  await h.check();
  assert.equal(h.published().length, 1);
  assert.deepEqual(await h.fixes(h.published(), start), []);
});

test("managed YAML keeps local action and target fixes regardless of provider order and restores cleared warnings", async () => {
  const yaml =
    text +
    "  - action: 'light.turn_onn'\r\n    target:\r\n      entity_id: \"light.gone\"\r\n";
  const [action] = actionIssues(
    [{ kind: "script", text: yaml, start: 0, end: yaml.length }],
    new Set(["light.turn_on"]),
  );
  const [target] = targetReferences(yaml, "script");
  const a = yaml.indexOf("'light.turn_onn'");
  const t = yaml.indexOf("light.gone");
  const issues = [
    finding,
    {
      key: "unknown_action",
      from: a,
      to: a + "'light.turn_onn'".length,
      severity: "warning",
      placeholders: { action: "light.turn_onn" },
    },
    {
      key: "unknown_entity",
      from: t,
      to: t + "light.gone".length,
      severity: "warning",
      placeholders: { entity_id: "light.gone" },
    },
  ];
  const local = [
    {
      source: "Spook",
      code: action.code,
      range: new Range(action.start, action.end),
    },
    {
      source: "Spook",
      code: "target.missing",
      range: new Range(target.start, target.end),
    },
  ];
  for (const first of [true, false]) {
    const h = fixture(issues, yaml);
    if (first) h.local(local);
    await h.check();
    if (!first) {
      assert.equal(h.published().length, 3);
      h.local(local);
    }
    assert.deepEqual(
      h.published().map((item) => item.code),
      ["template.state"],
    );
    assert.equal((await h.fixes()).length, 2);
    h.local([local[0]]);
    assert.equal(h.published().length, 2);
    h.local([
      { ...local[0], source: "Other" },
      { ...local[1], code: "target.disabled" },
      { ...local[0], range: new Range(a, a + 1) },
    ]);
    assert.equal(h.published().length, 3);
    h.local(local);
    h.reconnect();
    h.local([]);
    assert.deepEqual(h.published(), []);
  }
});

test("failed rechecks keep same-version fixes and reconcile local warnings until the next successful reply", async () => {
  const yaml = text + "  - action: light.gone\r\n";
  const start = yaml.indexOf("light.gone");
  const end = start + "light.gone".length;
  const h = fixture(
    [
      finding,
      {
        key: "unknown_action",
        from: start,
        to: end,
        severity: "warning",
        placeholders: { action: "light.gone" },
      },
    ],
    yaml,
  );
  await h.check();
  const previous = h.published();
  assert.equal(previous.length, 2);
  h.reply(null);
  const retry = h.check();
  h.local([
    { source: "Spook", code: "action.unknown", range: new Range(start, end) },
  ]);
  await assert.rejects(retry, /invalid template check result/);
  assert.deepEqual(h.published(), [previous[0]]);
  assert.equal((await h.fixes()).length, 2);
  h.local([]);
  assert.deepEqual(h.published(), previous);
  h.reply([]);
  await h.check();
  h.local([]);
  assert.deepEqual(h.published(), []);
  assert.deepEqual(await h.fixes(previous), []);
});

const linkedYaml = `private:
  sequence:
    - delay: !secret delay
ghost:
  alias: 👻
  sequence:
    - wait_template: "{{ is_state('input_boolean.ghost', 'On') }}"
`.replaceAll("\n", "\r\n");

test("file template checks isolate a script and map fixes back to the original UTF-16 range", async () => {
  for (const scheme of ["file", "spook-config"]) {
    const h = fixture(finding, linkedYaml, scheme);
    await h.check();
    assert.equal(h.sent.length, 1);
    assert.doesNotMatch(h.sent[0], /private|!secret/);
    const at = linkedYaml.lastIndexOf("On");
    const range = new Range(at, at + 2);
    assert.deepEqual(h.published()[0].range, range);
    const actions = await h.fixes(h.published(), at);
    assert.equal(actions.length, 2);
    assert.deepEqual(actions[0].edit.changes, [
      { uri: h.doc.uri, range, text: "on", metadata: undefined },
    ]);
    h.unlink();
    assert.deepEqual(h.published(), []);
    assert.deepEqual(await h.fixes(), []);
  }
});

test("automatic file checks respect the debounce and drop pending work after unlink", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture(finding, linkedYaml, "spook-config", true);
  t.mock.timers.tick(749);
  await tick();
  assert.equal(h.sent.length, 0);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.published().length, 1);
  h.reconnect();
  t.mock.timers.tick(750);
  h.unlink();
  await tick();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.published(), []);
});

test("automatic template checks skip managed drafts containing apparent credentials", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const blocked = fixture(
    finding,
    text + "# password: private\n",
    "spook",
    true,
  );
  t.mock.timers.tick(750);
  await tick();
  assert.deepEqual(blocked.sent, []);
  const safe = fixture(finding, text, "spook", true);
  t.mock.timers.tick(750);
  await tick();
  assert.equal(safe.sent.length, 1);
});
