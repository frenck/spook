import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Diagnostic, ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={registerCommand(id,callback){this[id]=callback}};
export const window={setStatusBarMessage(){}, showErrorMessage(message){throw new Error(message)}};
export const languages={registerCodeActionsProvider(selector,provider){this.provider=provider}};
export const workspace={
  isTrusted:true,getConfiguration:()=>({get:(_,fallback)=>fallback}),
  onDidOpenTextDocument(){},onDidCloseTextDocument(){},onDidChangeTextDocument(){},
  onDidChangeConfiguration(){},onDidGrantWorkspaceTrust(){}
};
export const CodeActionKind={QuickFix:"quickfix"},CodeActionTriggerKind={Automatic:2};
export class CodeAction {constructor(title,kind){Object.assign(this,{title,kind})}}
export class WorkspaceEdit {
  changes=[];
  replace(uri,range,text){this.changes.push({uri,range,text})}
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

function fixture(issue = finding) {
  const uri = { scheme: "spook", toString: () => "spook:/ghost.yaml" };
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
    client: {
      result: { capabilities: ["template.check"] },
      async request(type: string, payload: unknown) {
        assert.equal(type, "spook/template/check");
        assert.deepEqual(payload, {
          mode: "yaml",
          text,
          context: { kind: "script" },
        });
        return { findings: [issue] };
      },
    },
  } as unknown as Remote;
  let published: Diagnostic[] = [];
  languages.createDiagnosticCollection = () => ({
    set(target: unknown, items: Diagnostic[]) {
      assert.equal(target, uri);
      published = items;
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
  const changeHome = registerTemplateChecks(
    { subscriptions: [] } as unknown as ExtensionContext,
    (id) => (id === uri ? draft : undefined),
  );
  changeHome(remote);
  return {
    doc,
    reconnect: () => changeHome({ ...remote }),
    published: () => published,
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

test("explicit managed template checks offer the confirmed state correction only inside the quotes", async () => {
  const h = fixture();
  await h.check();
  const [diagnostic] = h.published();
  assert.equal(diagnostic.source, "Spook templates");
  assert.equal(diagnostic.code, "template.state");
  assert.deepEqual(diagnostic.range, new Range(from, to));
  const actions = await h.fixes();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].title, "Change “On” to “on”");
  assert.deepEqual(actions[0].edit.changes, [
    { uri: h.doc.uri, range: new Range(from, to), text: "on" },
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
