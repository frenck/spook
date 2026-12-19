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
    accessIssue: undefined as string | undefined,
  };
  const draft = {
    home,
    kind: text.startsWith("sequence") ? "script" : "automation",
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
  const files = {
    lookup: (uri: string) => (uri === source.uri ? draft : destination),
    attach: async () => target.uri,
  };
  workspace.openTextDocument = async () => target;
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
  const pending = changed.definition();
  changed.source.version++;
  assert.equal(await pending, undefined);
  assert.equal(changed.requests.length, 0);
  const renamed = setup();
  workspace.openTextDocument = async () => {
    renamed.rows[0].entity_id = "script.other";
    return renamed.target;
  };
  assert.equal(await renamed.definition(), undefined);
});
