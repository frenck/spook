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
 export class Position {}
 export class Location {constructor(uri,range){Object.assign(this,{uri,range})}}
 export const Disposable={from(...items){return items}};
 export const languages={
   registerDefinitionProvider(_,provider){this.definition=provider.provideDefinition},
   registerReferenceProvider(_,provider){this.references=provider.provideReferences}
 };
 export const projectUri=(folder,file)=>folder+"/"+file;
`);
const { workspace, languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === "vscode" || name === "../configuration/workspace.ts")
      return { shortCircuit: true, url: stub };
    return next(name, ctx);
  },
});
const { registerDashboardLinks, registerDraftLinks } =
  await import("../../../src/editor/dashboards/route-references.ts");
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

test("draft references include only matching open dashboards on the same home", () => {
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
  registerDraftLinks(
    (uri) =>
      ({
        home: uri.path === "foreign" ? "two" : "one",
        kind: "dashboard",
        ref: { id: uri.path },
        isNew: uri.path === "new",
        accessIssue: uri.path === "gone" ? "inaccessible" : undefined,
      }) as Draft,
  );
  const found = languages.references(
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
    languages.references(
      to,
      target.indexOf("night"),
      { includeDeclaration: false },
      token,
    ),
    [],
  );
});
