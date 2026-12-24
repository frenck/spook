import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { project } from "../../../src/editor/configuration/project.ts";
import type { ConfigurationFile } from "../../../src/editor/configuration/file-providers.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const workspace={textDocuments:[]};
 export class Range {constructor(...points){this.points=points}}
 export class Position {constructor(line,character){Object.assign(this,{line,character})}}
 export const window={warnings:[],showWarningMessage(value){this.warnings.push(value)}};
 export class Location {constructor(uri,range){Object.assign(this,{uri,range})}}
 export const Disposable={from(...items){return items}};
 export const languages={
   registerDefinitionProvider(_,provider){this.definition=provider.provideDefinition},
   registerReferenceProvider(_,provider){this.references=provider.provideReferences}
 };
 export const projectUri=(folder,file)=>folder+"/"+file;
`);
const { workspace, languages, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === "vscode" || name === "../configuration/workspace.ts")
      return { shortCircuit: true, url: stub };
    return next(name, ctx);
  },
});
const { registerDashboardLinks, registerDraftLinks } =
  await import("../../../src/editor/dashboards/route-references.ts");
const { draftRoutes } =
  await import("../../../src/editor/dashboards/dashboard-navigation.ts");
hooks.deregister();

const target =
  'views:\r\n  - {title: "🌙", path: "night"}\r\n  - cards: []\r\n';
const link = "'/my-home/night?test=1#more'";
const source = `views:
  - subview: true
    back_path: ${link}
    cards:
      - type: button
        tap_action: {action: navigate, navigation_path: /my-home/night}
      - type: custom:opaque
        tap_action: {action: navigate, navigation_path: /my-home/night}
      - type: area
        navigation_path: /my-home
`;
function document(path: string, text: string) {
  return {
    uri: { path, scheme: "spook" },
    version: 1,
    isClosed: false,
    getText: () => text,
    offsetAt: (n: number) => n,
    positionAt: (n: number) => n,
  };
}
const token = { isCancellationRequested: false };

test("F12 and references use the same local snapshot and preserve UTF-16 ranges", async () => {
  const files: Record<string, string> = {
    "configuration.yaml":
      "lovelace:\n  dashboards:\n    my-home: {mode: yaml, filename: home.yaml}\n    other-home: {mode: yaml, filename: other.yaml}",
    "home.yaml": target,
    "other.yaml": source,
  };
  const data = await project({
    async list() {
      return Object.keys(files).map((name) => ({ name, directory: false }));
    },
    async read(path) {
      return files[path];
    },
  });
  let current = true;
  registerDashboardLinks({
    async source(doc: { uri: { path: string } }) {
      return {
        path: doc.uri.path,
        data,
        folder: "one",
        current: () => current,
      };
    },
  } as unknown as ConfigurationFile);
  const from = document("other.yaml", source);
  const to = document("home.yaml", target);
  const offset = source.indexOf(link) + 3;
  const [destination] = await languages.definition(from, offset, token);
  assert.equal(destination.uri, "one/home.yaml");
  const col = target.split("\r\n")[1].indexOf('"night"');
  assert.deepEqual(destination.range.points, [1, col, 1, col + 7]);
  const refs = await languages.references(
    to,
    target.indexOf("night"),
    { includeDeclaration: false },
    token,
  );
  assert.equal(refs.length, 2);
  assert.equal(refs[0].uri, "one/other.yaml");
  assert.deepEqual(refs[0].range.points, [2, 15, 2, 15 + link.length]);
  assert.equal(
    (
      await languages.references(
        from,
        offset,
        { includeDeclaration: true },
        token,
      )
    ).length,
    3,
  );
  assert.deepEqual(
    await languages.references(to, target.indexOf("cards"), {}, token),
    [],
  );
  assert.deepEqual(
    (await languages.definition(from, source.lastIndexOf("/my-home"), token))[0]
      .range.points,
    [0, 0, 0, 0],
  );
  assert.equal(
    await languages.definition(from, offset, { isCancellationRequested: true }),
    undefined,
  );
  const stale = languages.definition(from, offset, token);
  from.version++;
  assert.equal(await stale, undefined);
  current = false;
  assert.equal(await languages.references(to, 0, {}, token), undefined);
});

test("draft references include only matching open dashboards on the same home", async () => {
  const to = document("my-home", target);
  const from = document("other-home", source);
  const docs = [
    to,
    from,
    document("foreign", source),
    document("new", source),
    document("gone", source),
  ];
  workspace.textDocuments = docs;
  const drafts = new Map(
    docs.map(({ uri }) => [
      uri.path,
      {
        home: uri.path === "foreign" ? "two" : "one",
        kind: "dashboard",
        ref: { id: uri.path },
        isNew: uri.path === "new",
        accessIssue: uri.path === "gone" ? "inaccessible" : undefined,
      } as Draft,
    ]),
  );
  registerDraftLinks(
    {
      dashboardCopies: async () => new Map(),
      referenceUri: async () => assert.fail(),
      lookup: (uri) => drafts.get(uri.path),
    },
    () => undefined,
    { open: async () => assert.fail() },
  );
  const found = await languages.references(
    to,
    target.indexOf("night"),
    { includeDeclaration: true },
    token,
  );
  assert.equal(found.length, 3);
  assert.equal(found[0].uri, to.uri);
  assert.equal(found[1].uri, from.uri);
  assert.equal(found[2].uri, from.uri);
  from.version++;
  from.getText = () => source.replaceAll("/my-home/night", "/my-home/day");
  assert.deepEqual(
    await languages.references(
      to,
      target.indexOf("night"),
      { includeDeclaration: false },
      token,
    ),
    [],
  );
});

test("managed references overlay closed and open edits without opening tabs", async () => {
  const to = document("my-home", target);
  const from = document(
    "changed",
    source.replaceAll("/my-home/night", "/other/day"),
  );
  workspace.textDocuments = [to, from];
  const home = "https://test.example/";
  const draft = { home, kind: "dashboard", ref: { id: "my-home" } } as Draft;
  const other = { ...draft, ref: { id: "changed" } } as Draft;
  let connected = true;
  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities: ["editor.search"] },
      async request(type: string, args: unknown) {
        assert.equal(type, "spook/editor/search");
        assert.deepEqual(args, { query: "/my-home/" });
        return {
          truncated: false,
          files: ["saved", "changed", "deleted", "broken"].map((id) => ({
            kind: "dashboard",
            key: id,
            id,
            revision: "1",
            config: { views: [{ subview: true, back_path: "/my-home/night" }] },
          })),
        };
      },
    },
  } as unknown as import("../../../src/connection/session.ts").Remote;
  const copies = new Map<string, string | undefined>([
    ["deleted", "views: []"],
    ["broken", undefined],
    ["local", source.replaceAll("\n", "\r\n")],
  ]);
  registerDraftLinks(
    {
      lookup: (uri) => (uri.path === "my-home" ? draft : other),
      async referenceUri(address, ref, key) {
        assert.equal(address, home);
        assert.equal(ref.id, key);
        return { path: key } as import("vscode").Uri;
      },
      async dashboardCopies(address, skip) {
        assert.equal(address, home);
        assert.deepEqual([...skip], ["my-home", "changed"]);
        return copies;
      },
    },
    () => (connected ? remote : undefined),
    { open: async () => assert.fail() },
  );
  const find = () =>
    languages.references(
      to,
      target.indexOf("night"),
      { includeDeclaration: false },
      token,
    );
  const results = await find();
  assert.deepEqual(
    results.map((result: { uri: { path: string } }) => result.uri.path),
    ["saved", "local", "local"],
  );
  assert.deepEqual(
    { ...results[1].range.points[0] },
    { line: 2, character: 15 },
  );
  assert.equal(window.warnings.length, 1);
  const pending = find();
  connected = false;
  assert.equal(await pending, undefined);
  connected = true;
  const edited = find();
  from.version++;
  assert.equal(await edited, undefined);
});

test("a link can find its closed destination without opening an editor", async () => {
  const from = document("entry", source);
  workspace.textDocuments = [from];
  const home = "https://test.example/";
  const draft = { home, kind: "dashboard", ref: { id: "entry" } } as Draft;
  const remote = {
    home,
    address: home,
    client: { result: { capabilities: [] } },
  } as unknown as import("../../../src/connection/session.ts").Remote;
  const reads: string[] = [];
  registerDraftLinks(
    {
      lookup: () => draft,
      dashboardCopies: async () => new Map(),
      referenceUri: async (_, ref) =>
        ({ path: ref.id }) as import("vscode").Uri,
    },
    () => remote,
    {
      async open(address, ref) {
        assert.equal(address, home);
        reads.push(ref.id);
        return {
          key: ref.id,
          revision: "1",
          ownership: "managed",
          config: { views: [{ path: "night" }] },
        };
      },
    },
  );
  const find = (includeDeclaration: boolean) =>
    languages.references(
      from,
      source.indexOf(link) + 3,
      { includeDeclaration },
      token,
    );
  assert.equal((await find(false)).length, 2);
  assert.deepEqual(reads, []);
  const result = await find(true);
  assert.equal(result.length, 3);
  assert.deepEqual(reads, ["my-home"]);
  assert.equal(result[0].uri.path, "my-home");
  assert.deepEqual(
    { ...result[0].range.points[0] },
    { line: 1, character: 10 },
  );
});

test("completion caches only closed view labels, with live overrides and invalidation", async () => {
  const to = document("my-home", target);
  workspace.textDocuments = [to];
  const draft = {
    home: "one",
    kind: "dashboard",
    ref: { id: "my-home" },
  } as Draft;
  let refresh = () => {};
  let reads = 0;
  const model = draftRoutes({
    lookup: () => draft,
    async dashboardCopies(home, skip, current) {
      assert.ok(current());
      reads++;
      if (home !== "one") {
        assert.equal(skip.size, 0);
        return new Map();
      }
      assert.deepEqual([...skip], ["my-home"]);
      return new Map([
        ["empty", "views: []"],
        ["broken", undefined],
        ["closed", "views: [{path: saved}]"],
      ]);
    },
    onDraftChange(callback) {
      refresh = () => callback(to.uri as import("vscode").Uri);
      return { dispose() {} };
    },
  });
  const [one, two] = await Promise.all([
    model.views("one"),
    model.views("one"),
  ]);
  assert.deepEqual(one, two);
  assert.deepEqual(
    one?.routes.map((item) => item.path),
    ["/my-home/night", "/my-home/1", "/closed/saved"],
  );
  assert.deepEqual(
    [...one!.overrides],
    ["/my-home", "/empty", "/broken", "/closed"],
  );
  to.getText = () => "views: []";
  assert.deepEqual(
    (await model.views("one"))?.routes.map((item) => item.path),
    ["/closed/saved"],
  );
  assert.equal(reads, 1);
  refresh();
  await model.views("one");
  assert.equal(reads, 2);
  assert.deepEqual((await model.views("two"))?.routes, []);
  assert.equal(reads, 3);
  const stale = model.views("one");
  refresh();
  assert.equal(await stale, undefined);
  model.dispose();
});
