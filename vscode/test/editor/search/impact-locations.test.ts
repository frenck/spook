import { useDutch } from "../../dutch.ts";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, Uri } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const window={},workspace={
  onDidChangeConfiguration(fn){this.changed=fn},
  registerTextDocumentContentProvider(scheme,provider){this.provider=provider}
},languages={
  registerCodeLensProvider(filter,provider){this.provider=provider}
},commands={registerCommand(id,fn){this[id]=fn}};
export class EventEmitter {
  event=[];
  dispose(){}
  fire(value){this.event.push(value)}
}
export class Range {
  constructor(a,b,c,d){this.start={line:a,character:b};this.end={line:c,character:d}}
}
export class Location {constructor(uri,range){this.uri=uri;this.range=range}}
export class CodeLens {constructor(range,command){this.range=range;this.command=command}}
export const Uri={from:parts=>({...parts,toString:()=>JSON.stringify(parts)})};
`);
const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "vscode" ? { url: api, shortCircuit: true } : next(id, ctx);
  },
});
const { workspace, window, languages, commands } = await import(api);
const { impactLocations } =
  await import("../../../src/editor/search/impact-locations.ts");
hooks.deregister();

const entity = {
  name: "Welcome\nlights",
  kind: "entity",
  id: "automation.welcome",
  role: "Trigger",
  possible: false,
} as const;
const board = {
  name: "Hallway",
  kind: "dashboard",
  id: "private-board",
  role: "Display",
  possible: false,
} as const;
const target = "light.porch";

function host() {
  const remote = {
    home: "https://private.example/",
    name: "Cottage",
  } as Remote;
  const state: { current?: Remote } = { current: remote };
  const inspected: string[] = [];
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  workspace.isTrusted = true;
  workspace.textDocuments = [];
  window.activeTextEditor = undefined;
  const { locations, clear } = impactLocations(
    context,
    () => state.current,
    async (home, id, kind) => {
      assert.equal(home, remote);
      inspected.push(kind + " " + id);
    },
  );
  const read = (uri: Uri): string =>
    workspace.provider.provideTextDocumentContent(uri);
  const lenses = (uri: Uri) => languages.provider.provideCodeLenses({ uri });
  const focus = (uri: Uri) => {
    window.activeTextEditor = { document: { uri } };
  };
  const report = (id = target, linked = false) =>
    locations(remote, id, [entity], linked);
  const dispose = () =>
    context.subscriptions.forEach((item) => item?.dispose());
  return {
    state,
    remote,
    inspected,
    locations,
    clear,
    read,
    lenses,
    focus,
    report,
    dispose,
  };
}

test("opaque saved snapshots group direct, indirect and possible references and select each evidence line", () => {
  const h = host();
  const hits = [
    entity,
    { ...entity, role: "Action", via: "area Kitchen" },
    board,
    { ...entity, role: "Condition", possible: true, via: "label Night" },
  ];
  const result = h.locations(h.remote, target, hits, false);
  assert.equal(result.length, 4);
  const [first, second, third, fourth] = result;
  assert.equal(first.uri.toString(), second.uri.toString());
  assert.equal(new Set(result.map((item) => item.uri.toString())).size, 3);
  assert.deepEqual(
    result.map(({ uri, range }) => {
      assert.equal(uri.scheme, "spook-impact");
      assert.doesNotMatch(
        uri.toString(),
        /private|Cottage|porch|welcome|Kitchen|Night|Hallway/i,
      );
      const lines = h.read(uri).split("\n");
      assert.equal(range.start.character, 0);
      assert.equal(range.start.line, range.end.line);
      const line = lines[range.start.line];
      assert.equal(range.end.character, line.length);
      return line;
    }),
    [
      "Trigger · automation.welcome · Welcome lights",
      "Display · private-board · Hallway",
      "Action · automation.welcome · Welcome lights · Via area Kitchen",
      "Condition · automation.welcome · Welcome lights · Via label Night",
    ],
  );
  for (const [uri, group] of [
    [first.uri, "Direct"],
    [third.uri, "Indirect"],
    [fourth.uri, "Possible"],
  ] as const) {
    assert.equal(
      h.read(uri).split("\n")[0],
      "Saved X-ray snapshot · " + target + " · " + group,
    );
  }
  assert.deepEqual(
    h.locations(h.remote, target, hits, false).map((r) => r.uri.toString()),
    result.map((r) => r.uri.toString()),
  );
  assert.deepEqual(h.inspected, []);
});

test("lenses open the selected consumer only from the active report with a valid index", async () => {
  const h = host();
  const [{ uri }] = h.locations(h.remote, target, [entity, board], false);
  const [first, second] = h.lenses(uri);
  assert.equal(first.command.title, "Inspect Entity");
  assert.equal(second.command.title, "Open Dashboard");
  assert.equal(second.range.start.line, 3);
  const { command: action } = second;
  assert.deepEqual(action.arguments, [uri.toString(), 1]);
  const run = commands[action.command];
  await run(...action.arguments);
  h.focus(h.report("light.other")[0].uri);
  await run(...action.arguments);
  h.focus(uri);
  for (const index of [-1, 0.5, 2, "1"]) await run(uri.toString(), index);
  assert.deepEqual(h.inspected, []);
  await run(...action.arguments);
  await run(...first.command.arguments);
  assert.deepEqual(h.inspected, [
    "dashboard private-board",
    "entity automation.welcome",
  ]);
});

test("old snapshots and commands expire on loss of trust, session replacement, clear and disposal", async () => {
  for (const reason of ["trust", "session", "clear", "dispose"]) {
    const h = host();
    const [{ uri }] = h.report();
    const [{ command }] = h.lenses(uri);
    h.focus(uri);
    if (reason === "trust") workspace.isTrusted = false;
    if (reason === "session") h.state.current = { ...h.remote };
    if (reason === "clear") h.clear();
    if (reason === "dispose") h.dispose();
    assert.equal(h.read(uri), "");
    assert.deepEqual(h.lenses(uri), []);
    await commands[command.command](...command.arguments);
    assert.deepEqual(h.inspected, []);
    if (reason === "trust" || reason === "session")
      assert.deepEqual(h.report(), []);
    else {
      assert.deepEqual(workspace.provider.onDidChange, [uri]);
      assert.equal(languages.provider.onDidChangeCodeLenses.length, 1);
    }
  }
});

test("revoking linked references removes only linked reports even for identical evidence", async () => {
  const h = host();
  const [{ uri: managed }] = h.report();
  const [{ uri: linked }] = h.report(target, true);
  assert.notEqual(managed.toString(), linked.toString());
  const [{ command }] = h.lenses(linked);
  h.focus(linked);
  workspace.changed({ affectsConfiguration: () => false });
  assert.equal(h.read(linked), h.read(managed));
  workspace.changed({
    affectsConfiguration: (setting: string) =>
      setting === "spook.references.includeManaged",
  });
  assert.equal(h.read(linked), "");
  assert.deepEqual(h.lenses(linked), []);
  assert.deepEqual(workspace.provider.onDidChange, [linked]);
  assert.match(h.read(managed), /automation.welcome/);
  assert.equal(h.lenses(managed).length, 1);
  await commands[command.command](...command.arguments);
  assert.deepEqual(h.inspected, []);
});

test("the 32-report limit preserves open snapshots and reuses an existing report at capacity", () => {
  const h = host();
  const reports = Array.from(
    { length: 32 },
    (_, i) => h.report("light.test_" + i)[0],
  );
  workspace.textDocuments = reports.map(({ uri }) => ({ uri }));
  assert.deepEqual(h.report("light.extra"), []);
  assert.equal(
    h.report("light.test_0")[0].uri.toString(),
    reports[0].uri.toString(),
  );
  workspace.textDocuments.splice(2, 1);
  const [{ uri }] = h.report("light.extra");
  assert.match(h.read(uri), /light.extra/);
  assert.equal(h.read(reports[2].uri), "");
  for (const { uri } of workspace.textDocuments) assert.ok(h.read(uri));
});

test("Dutch snapshot filenames and captions preserve the evidence ranges", (context) => {
  useDutch(context);
  const h = host();
  const [hit] = h.locations(
    h.remote,
    target,
    [{ ...entity, possible: true, via: "apparaat" }],
    false,
  );
  assert.equal(hit.uri.path, "/X-ray · Mogelijk.txt");
  const lines = h.read(hit.uri).split("\n");
  assert.equal(
    lines[0],
    "Opgeslagen X-ray-momentopname · light.porch · Mogelijk",
  );
  assert.equal(lines[hit.range.start.line].length, hit.range.end.character);
  assert.match(
    lines[hit.range.start.line],
    /automation.welcome .*Via apparaat/,
  );
});
