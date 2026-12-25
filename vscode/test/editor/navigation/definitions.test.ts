import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const languages = {registerDefinitionProvider(selector,provider) {return provider}};
 export const workspace = {};
 export class Position {}
 export class Range { constructor(start,end){this.start=start;this.end=end} }
 export class Location { constructor(uri,range){this.uri=uri;this.range=range} }
 export function registerVariableTools(){return ()=>undefined;}
`);
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name.endsWith("/variables/variable-tools.ts")
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerDefinitions } =
  await import("../../../src/editor/navigation/definitions.ts");
hooks.deregister();

const direct = 'actions: [{action: script.greet, data: {"person": Ada}}]';
const background = `sequence:
  - action: script.turn_on
    target: {entity_id: script.renamed}
    data:
      variables:
        person: Ada`;
const targetText = `alias: 👋
fields:
  other: {}
  'person':
    name: Name
sequence: []`.replaceAll("\n", "\r\n");

function setup(text = direct) {
  const home = "https://home.test";
  const remote = { home };
  const source = {
    uri: "source",
    version: 1,
    getText: () => text,
    offsetAt: (n: number) => n,
  };
  const target = {
    uri: "target",
    getText: () => targetText,
    positionAt: (n: number) => n,
  };
  const destination = {
    home,
    key: "greet",
    ref: { id: "script.renamed" },
    kind: "script",
    isNew: false,
    accessIssue: undefined as string | undefined,
  };
  const draft = {
    home,
    kind: text.startsWith("sequence") ? "script" : "automation",
    ref: { id: "script.caller" },
    key: "caller",
  };
  const rows = [
    { entity_id: "script.renamed", ownership: "managed", script_key: "greet" },
  ];
  const requests: unknown[] = [];
  const token = { isCancellationRequested: false };
  const api = {
    async open(requested: string, ref: unknown) {
      requests.push([requested, ref]);
      return { key: "greet" };
    },
  };
  const targets = new Map([[target.uri, destination]]);
  const files = {
    lookup: (uri: string) => (uri === source.uri ? draft : targets.get(uri)),
    attach: async () => target.uri,
  };
  workspace.textDocuments = [source];
  workspace.openTextDocument = async () => {
    workspace.textDocuments.push(target);
    return target;
  };
  const data = { scripts: async () => scriptIdentities(rows) };
  const args = [
    {},
    api,
    files,
    () => remote,
    () => data,
  ] as unknown as Parameters<typeof registerDefinitions>;
  const provider = registerDefinitions(...args) as unknown as {
    provideDefinition(
      doc: typeof source,
      position: number,
      cancellation: typeof token,
    ): Promise<
      { uri: string; range: { start: number; end: number } } | undefined
    >;
  };
  return {
    rows,
    source,
    target,
    token,
    api,
    requests,
    destination,
    targets,
    definition: (at = "person") =>
      provider.provideDefinition(source, text.indexOf(at) + 1, token),
  };
}

test("F12 follows direct and background input keys to the current script buffer after an entity rename", async () => {
  for (const text of [direct, background]) {
    const h = setup(text);
    const result = await h.definition();
    assert.deepEqual(h.requests, [
      ["https://home.test", { kind: "script", id: "script.renamed" }],
    ]);
    assert.equal(result?.uri, h.target.uri);
    assert.equal(result?.range.start, targetText.indexOf("person"));
    assert.equal(result?.range.end, targetText.indexOf("person") + 6);
  }
});

test("unsafe targets, ambiguous ownership and input values cannot open a script field", async () => {
  const multi = setup(
    background.replace("script.renamed", "[script.a, script.b]"),
  );
  assert.equal(await multi.definition(), undefined);
  assert.equal(multi.requests.length, 0);
  for (const text of [direct, background]) {
    const h = setup(text);
    assert.equal(await h.definition("Ada"), undefined);
    h.rows.push({ ...h.rows[0], entity_id: "script.other" });
    assert.equal(await h.definition(), undefined);
    assert.equal(h.requests.length, 0);
  }
});

test("stale scripts and missing fields never fall back to the start of the script", async () => {
  const missing = setup();
  missing.target.getText = () => "sequence: []";
  assert.equal(await missing.definition(), undefined);
  const replaced = setup();
  replaced.api.open = async () => ({ key: "different" });
  assert.equal(await replaced.definition(), undefined);
  const cancelled = setup();
  cancelled.token.isCancellationRequested = true;
  assert.equal(await cancelled.definition(), undefined);
  assert.equal(cancelled.requests.length, 0);
  const blocked = setup();
  blocked.destination.accessIssue = "inaccessible";
  assert.equal(await blocked.definition(), undefined);
  const changed = setup();
  workspace.textDocuments.push(changed.target);
  const pending = changed.definition();
  changed.source.version++;
  assert.equal(await pending, undefined);
  assert.equal(changed.requests.length, 0);
  const renamed = setup();
  workspace.openTextDocument = async () => {
    renamed.rows[0].entity_id = "script.other";
    workspace.textDocuments.push(renamed.target);
    return renamed.target;
  };
  assert.equal(await renamed.definition(), undefined);
});

test("F12 uses both unsaved buffers without opening the stored script", async () => {
  for (const text of [direct, background]) {
    const h = setup(text.replace("person", "guest"));
    const local = targetText
      .replace("person", "guest")
      .replace("sequence: []", "sequence: {delay: 1}");
    h.target.getText = () => local;
    h.targets.set("other", { ...h.destination, home: "https://other.test" });
    workspace.textDocuments.push({ uri: "other" }, h.target);
    const result = await h.definition("guest");
    assert.equal(result?.uri, h.target.uri);
    assert.equal(result?.range.start, local.indexOf("guest"));
    assert.equal(result?.range.end, local.indexOf("guest") + 5);
    assert.deepEqual(h.requests, []);
    h.target.getText = () => targetText;
    assert.equal(await h.definition("guest"), undefined);
    assert.deepEqual(h.requests, []);
  }
});

test("F12 never bypasses a conflicting open identity or uses an unpublished script", async () => {
  for (const change of [
    { key: "replaced" },
    { ref: { id: "script.other" } },
    { isNew: true },
    { accessIssue: "inaccessible" },
    { accessIssue: "replaced" },
  ]) {
    const h = setup();
    Object.assign(h.destination, change);
    workspace.textDocuments.push(h.target);
    assert.equal(await h.definition(), undefined);
    assert.deepEqual(h.requests, []);
  }
  const h = setup();
  workspace.textDocuments.push(h.target, { ...h.target, uri: "duplicate" });
  h.targets.set("duplicate", { ...h.destination });
  assert.equal(await h.definition(), undefined);
  assert.deepEqual(h.requests, []);
});
