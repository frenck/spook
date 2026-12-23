import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export class Diagnostic {constructor(range,message){this.range=range;this.message=message}}
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class Location {}
 export class Position {}
 export class Uri {}
 export class FileSystemError {}
 export class WorkspaceEdit {}
 export class CodeAction {}
 export const CodeActionTriggerKind = {Invoke:1,Automatic:2};
 export const CodeActionKind = {QuickFix:"quickfix"}, FileType={}, DiagnosticSeverity={Warning:1};
 export const issues=Object.assign(new Map(),{dispose(){}});
 const disposable={dispose(){}};
 export const languages={
   createDiagnosticCollection:()=>issues,
   registerCodeActionsProvider:()=>disposable
 };
 export const workspace={
   isTrusted:true,
   getWorkspaceFolder:()=>({uri:{scheme:"file"}}),
   onDidChangeTextDocument(fn){this.change=fn;return disposable},
   onDidOpenTextDocument(fn){this.open=fn;return disposable},
   onDidSaveTextDocument:()=>disposable,
   onDidCloseTextDocument(fn){this.close=fn;return disposable}
 };
 export const window={
   onDidChangeTextEditorSelection:()=>disposable,
   onDidChangeActiveTextEditor:()=>disposable,
   onDidChangeVisibleTextEditors(fn){this.visible=fn;return disposable}
 };
`);
const { workspace, window, issues } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerNavigationChecks } =
  await import("../../../src/editor/dashboards/navigation-checks.ts");
hooks.deregister();

const entry =
  "views: [{cards: [{type: area, area: hall, navigation_path: /rooms/hal}]}]";
function document(id: string, text: string, scheme = "spook") {
  return {
    uri: {
      scheme,
      path: "/" + id + ".yaml",
      toString: () => scheme + ":/" + id + ".yaml",
    },
    version: 1,
    text,
    getText() {
      return this.text;
    },
    positionAt: (offset: number) => offset,
  };
}
type Args = Parameters<typeof registerNavigationChecks>;

function register(
  t: TestContext,
  doc: ReturnType<typeof document>,
  get: () => Promise<unknown>,
  drafts: Map<unknown, unknown> = new Map(),
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  workspace.textDocuments = [doc];
  window.visibleTextEditors = [{ document: doc }];
  const subscriptions: { dispose(): void }[] = [];
  t.after(() => {
    for (const item of subscriptions) item.dispose?.();
    issues.clear();
  });
  return registerNavigationChecks(
    { subscriptions } as Args[0],
    { get } as unknown as Args[1],
    (uri) => drafts.get(uri) as ReturnType<Args[2]>,
  );
}

test("a hidden managed dashboard can change, become unavailable or close without leaving a stale warning", (t) => {
  const doc = document("entry", entry);
  const other = document("rooms", "views: [{path: hall}]");
  const target = {
    home: "a",
    kind: "dashboard",
    ref: { id: "rooms" },
    accessIssue: undefined as string | undefined,
  };
  const drafts = new Map([
    [doc.uri, { ...target, ref: { id: "entry" } }],
    [other.uri, target],
  ]);
  const refresh = register(t, doc, async () => assert.fail("managed"), drafts);
  workspace.textDocuments.push(other);
  t.mock.timers.tick(500);
  assert.equal(issues.get(doc.uri)[0].replacement, "/rooms/hall");
  other.text = "views: [{path: hal}]";
  other.version++;
  workspace.change({ document: other, contentChanges: [{}] });
  // The warning only goes once the new answer is there.
  assert.equal(issues.get(doc.uri).length, 1);
  t.mock.timers.tick(500);
  assert.deepEqual(issues.get(doc.uri), []);
  other.text = "views: [{path: hall}]";
  other.version++;
  workspace.change({ document: other, contentChanges: [{}] });
  t.mock.timers.tick(500);
  assert.equal(issues.get(doc.uri).length, 1);
  target.accessIssue = "inaccessible";
  refresh();
  t.mock.timers.tick(500);
  assert.deepEqual(issues.get(doc.uri), []);
  target.accessIssue = undefined;
  refresh();
  t.mock.timers.tick(500);
  assert.equal(issues.get(doc.uri).length, 1);
  workspace.textDocuments = [doc];
  workspace.close(other);
  t.mock.timers.tick(500);
  assert.deepEqual(issues.get(doc.uri), []);
});

test("a superseded linked project read cannot overwrite current diagnostics or restore warnings after hiding", async (t) => {
  const doc = document("entry", entry, "file");
  const source = (path: string) => ({
    current: () => true,
    path: "entry.yaml",
    data: {
      area: () => "dashboard",
      dashboardRoutes: () => [
        { file: "entry.yaml", path: "/entry", start: 0, end: 0 },
      ],
      dashboardViews: () => new Map([[path, [{ start: 0, end: 1 }]]]),
    },
  });
  function deferred() {
    let resolve!: (value: unknown) => void;
    const promise = new Promise<unknown>((done) => {
      resolve = done;
    });
    return { resolve, promise };
  }
  const pending = deferred();
  const hidden = deferred();
  const reads = [
    Promise.resolve(source("hall")),
    pending.promise,
    Promise.resolve(source("hal")),
    hidden.promise,
  ];
  const refresh = register(t, doc, () => reads.shift()!);
  t.mock.timers.tick(500);
  await Promise.resolve();
  assert.equal(issues.get(doc.uri)[0].replacement, "/rooms/hall");
  refresh();
  assert.equal(issues.get(doc.uri).length, 1);
  t.mock.timers.tick(500);
  refresh();
  t.mock.timers.tick(500);
  await Promise.resolve();
  assert.deepEqual(issues.get(doc.uri), []);
  pending.resolve(source("hall"));
  await Promise.resolve();
  assert.deepEqual(issues.get(doc.uri), []);
  refresh();
  t.mock.timers.tick(500);
  window.visibleTextEditors = [];
  window.visible([]);
  t.mock.timers.tick(500);
  hidden.resolve(source("hall"));
  await Promise.resolve();
  assert.equal(issues.size, 0);
});

test("check gestures even while a new dashboard has no saved route", async (t) => {
  const doc = document(
    "new",
    "views: [{cards: [{type: button, tap_action: {action: navigat}}]}]",
  );
  register(
    t,
    doc,
    async () => undefined,
    new Map([
      [
        doc.uri,
        { kind: "dashboard", isNew: true, ref: { id: "new" }, home: "test" },
      ],
    ]),
  );
  t.mock.timers.tick(500);
  const [issue] = issues.get(doc.uri)! as {
    code: string;
    replacement?: string;
  }[];
  assert.equal(issue.code, "dashboard.unknown_action");
  assert.equal(issue.replacement, "navigate");
});
