import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const extensions={}, languages={}, workspace={};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class Location {constructor(uri,range){this.uri=uri;this.range=range}}
 export class DocumentHighlight {constructor(range,kind){this.range=range;this.kind=kind}}
 export const DocumentHighlightKind={Read:1,Write:2};
 export class WorkspaceEdit {edits=[]; replace(uri,range,text){this.edits.push({uri,range,text})}}
 export class Hover {constructor(body,range){this.body=body;this.range=range}}
 export class MarkdownString {
   constructor(value){this.value=value}
   appendText(text){this.value+=text;return this}
   appendMarkdown(text){this.value+=text;return this}
   appendCodeblock(text){this.value+="\\n"+text;return this}
 }
 export class Disposable {static from(...items){return {dispose(){for(const item of items)item.dispose()}}}}
`);
const { extensions, languages, workspace } = await import(api);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode"
      ? { url: api, shortCircuit: true }
      : next(id, context);
  },
});
const { registerAnchorNavigation } =
  await import("../../../../src/editor/yaml/anchors/navigation.ts");
hooks.deregister();

const text =
  "# 👻\r\nshared: &base {name: private_value}\r\na: *base\r\nb: *base\r\nc: '*base'\r\nother: &other example\r\n";
const token = { isCancellationRequested: false };
function host() {
  const state = {
    installed: false,
    hover: true,
    hoverAnchor: true,
    current: true,
  };
  const doc = {
    version: 1,
    languageId: "yaml",
    uri: { scheme: "file" },
    getText: () => text,
    positionAt: (offset: number) => ({
      offset,
      line: text.slice(0, offset).split("\n").length - 1,
    }),
    offsetAt: (position: { offset: number }) => position.offset,
    lineAt: (position: { line: number }) => ({
      text: text.split("\n")[position.line],
    }),
  };
  const selector = { scheme: "file" };
  const providers = new Map<string, object>();
  for (const kind of [
    "Definition",
    "Reference",
    "DocumentHighlight",
    "Rename",
    "Hover",
  ])
    languages["register" + kind + "Provider"] = (
      target: unknown,
      provider: object,
    ) => {
      assert.equal(target, selector);
      providers.set(kind, provider);
      return {
        dispose() {
          providers.delete(kind);
        },
      };
    };
  extensions.getExtension = (name: string) =>
    name === "redhat.vscode-yaml" && state.installed;
  workspace.getConfiguration = (section: string) => ({
    get: (key: "hover" | "hoverAnchor") => section === "yaml" && state[key],
  });
  const registration = registerAnchorNavigation({
    selector,
    doc,
    source: async () => ({ current: () => state.current }),
  } as unknown as ConfigurationFile);
  return {
    doc,
    state,
    registration,
    providers,
    api: Object.assign({}, ...providers.values()),
    def: doc.positionAt(text.indexOf("&base")),
    use: doc.positionAt(text.indexOf("*base") + 2),
  };
}

type Range = { start: { offset: number }; end: { offset: number } };
function name({ range }: { range: Range }) {
  return text.slice(range.start.offset, range.end.offset);
}

test("navigate between a declaration and only its actual aliases", async () => {
  const { api, doc, def, use, registration, providers } = host();
  const target = await api.provideDefinition(doc, use, token);
  assert.equal(target.uri, doc.uri);
  assert.equal(target.range.start.offset, def.offset + 1);
  assert.equal(name(target), "base");
  assert.equal(await api.provideDefinition(doc, def, token), undefined);
  const references = await api.provideReferences(
    doc,
    def,
    { includeDeclaration: false },
    token,
  );
  assert.deepEqual(references.map(name), ["base", "base"]);
  const all = await api.provideReferences(
    doc,
    use,
    { includeDeclaration: true },
    token,
  );
  assert.deepEqual(all, [target, ...references]);
  const highlights = await api.provideDocumentHighlights(doc, use, token);
  assert.deepEqual(
    highlights.map(({ kind }: { kind: number }) => kind),
    [2, 1, 1],
  );
  assert.equal(
    await api.provideDefinition(
      doc,
      doc.positionAt(text.lastIndexOf("*base")),
      token,
    ),
    undefined,
  );
  registration.dispose();
  assert.equal(providers.size, 0);
});

test("rename only names, rejecting collisions and stale requests", async () => {
  const { api, doc, def, use, state } = host();
  const prepared = await api.prepareRename(doc, use, token);
  assert.equal(prepared.placeholder, "base");
  assert.equal(name(prepared), "base");
  const result = await api.provideRenameEdits(doc, use, "base-2", token);
  assert.deepEqual(result.edits.map(name), ["base", "base", "base"]);
  for (const edit of result.edits) {
    assert.equal(edit.uri, doc.uri);
    assert.equal(edit.text, "base-2");
  }
  await assert.rejects(
    api.provideRenameEdits(doc, def, "other", token),
    /unused/,
  );
  assert.equal(
    await api.provideRenameEdits(doc, def, "base", token),
    undefined,
  );
  const pending = api.provideRenameEdits(doc, use, "new", token);
  doc.version++;
  assert.equal(await pending, undefined);
  assert.equal(
    await api.prepareRename(doc, use, { isCancellationRequested: true }),
    undefined,
  );
  state.current = false;
  assert.equal(await api.prepareRename(doc, def, token), undefined);
});

test("show the count and content, and yield to enabled Red Hat YAML anchor hovers", async () => {
  const { api, doc, use, state } = host();
  const hover = () => api.provideHover(doc, use, token);
  const shown = await hover();
  assert.match(shown.body.value, /base.*\n\nDefined on line 2 · 2 aliases/);
  assert.match(shown.body.value, /\n\{name: private_value\}$/);
  assert.equal(name(shown), "*base");
  state.installed = true;
  assert.equal(await hover(), undefined);
  state.hoverAnchor = false;
  assert.ok(await hover());
  state.hoverAnchor = true;
  doc.languageId = "spook-yaml";
  assert.ok(await hover());
});
