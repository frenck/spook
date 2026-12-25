import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const window = {
  onDidChangeActiveTextEditor(handle) { this.activate = handle; }
};
export const workspace = {
  registerTextDocumentContentProvider(scheme, provider) { this.provider = provider; }
};
export const languages = {
  registerCodeLensProvider(filter, provider) { this.provider = provider; }
};
export const commands = {
  registerCommand(id, run) { this[id] = run; }
};
export class EventEmitter {
  events = [];
  event = this.events;
  fire(value) { this.events.push(value); }
}
export class Location { constructor(uri) { this.uri = uri; } }
export class CodeLens { constructor(range, command) { this.command = command; } }
export class Range {}
export const Uri = {
  from(parts) { return {...parts, toString: () => JSON.stringify(parts)}; }
};
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { workspace, window, languages, commands } = await import(api);
const { registerEntitySummary } =
  await import("../../../../src/editor/navigation/entities/summary.ts");
hooks.deregister();

const entity = {
  id: "sensor.porch",
  name: "Porch\nTemperature",
  state: "12",
  unit: "°C",
  deviceClass: "temperature",
  attributeNames: ["private"],
};

function host(fail = false) {
  const inspected: string[] = [];
  const remote = { name: "House" } as Remote;
  const session = { current: remote };
  workspace.isTrusted = true;
  workspace.textDocuments = [];
  window.activeTextEditor = undefined;
  const { location, clear } = registerEntitySummary(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => session.current,
    async (home, id) => {
      assert.equal(home, remote);
      inspected.push(id);
      if (fail) throw new Error("Inspection unavailable");
    },
  );
  const uri = location(remote, entity)!.uri;
  const content = () => workspace.provider.provideTextDocumentContent(uri);
  const lenses = () => languages.provider.provideCodeLenses({ uri });
  return { remote, session, location, clear, uri, content, lenses, inspected };
}

test("definition provides an opaque snapshot and a guarded Inspect Entity action", async () => {
  const { remote, location, uri, content, lenses, inspected } = host();
  assert.doesNotMatch(uri.toString(), /House|porch/i);
  assert.match(content(), /Porch Temperature\nsensor.porch/);
  assert.match(content(), /12 °C/);
  assert.match(content(), /Device class · temperature/);
  assert.doesNotMatch(content(), /private/);
  assert.equal(location(remote, { ...entity, state: "14" })!.uri, uri);
  assert.match(content(), /14 °C/);
  assert.deepEqual(workspace.provider.onDidChange, [uri]);
  const { command } = lenses()[0];
  const run = () => commands[command.command](...command.arguments);
  await run();
  assert.equal(inspected.length, 0);
  window.activeTextEditor = { document: { uri } };
  await run();
  assert.deepEqual(inspected, [entity.id]);
});

test("only first activation inspects, even after speculative reads, splits and repeated lookups", async () => {
  const { remote, location, uri, content, lenses, inspected } = host();
  const document = { uri };
  workspace.textDocuments = [document];
  content();
  lenses();
  await window.activate({ document });
  assert.deepEqual(inspected, []);

  window.activeTextEditor = { document };
  await window.activate(window.activeTextEditor);
  assert.deepEqual(inspected, [entity.id]);
  window.activeTextEditor = undefined;
  await window.activate(undefined);
  assert.equal(location(remote, { ...entity, state: "15" })!.uri, uri);
  window.activeTextEditor = { document };
  await window.activate(window.activeTextEditor);
  assert.deepEqual(inspected, [entity.id]);

  workspace.textDocuments = [];
  assert.match(content(), /15 °C/);
  await window.activate(window.activeTextEditor);
  assert.deepEqual(inspected, [entity.id]);
  const next = location(remote, entity)!.uri;
  assert.notEqual(next.toString(), uri.toString());
  window.activeTextEditor = { document: { uri: next } };
  await window.activate(window.activeTextEditor);
  assert.deepEqual(inspected, [entity.id, entity.id]);
});

test("inspector failure leaves a readable snapshot without automatic retries", async () => {
  const { uri, content, lenses, inspected } = host(true);
  window.activeTextEditor = { document: { uri } };
  await window.activate(window.activeTextEditor);
  await window.activate(window.activeTextEditor);
  assert.deepEqual(inspected, [entity.id]);
  assert.match(content(), /sensor.porch/);
  assert.equal(lenses()[0].command.title, "Inspect Entity");
});

test("old lenses and content expire with trust, session or clear", async () => {
  const { remote, session, location, clear, uri, content, lenses, inspected } =
    host();
  const { command } = lenses()[0];
  window.activeTextEditor = { document: { uri } };
  async function expired() {
    assert.equal(content(), "");
    assert.deepEqual(lenses(), []);
    await window.activate(window.activeTextEditor);
    await commands[command.command](...command.arguments);
    assert.deepEqual(inspected, []);
  }
  workspace.isTrusted = false;
  assert.equal(location(remote, entity), undefined);
  await expired();
  workspace.isTrusted = true;
  session.current = { ...remote };
  assert.equal(location(remote, entity), undefined);
  await expired();
  session.current = remote;
  clear();
  assert.deepEqual(workspace.provider.onDidChange, [uri]);
  assert.equal(languages.provider.onDidChangeCodeLenses.length, 1);
  assert.notEqual(location(remote, entity)!.uri.toString(), uri.toString());
  await expired();
});

test("speculative definitions are bounded and preserve open summaries", () => {
  const { remote, location, uri, content } = host();
  workspace.textDocuments = [{ uri }];
  const other = location(remote, { ...entity, id: "sensor.other" })!.uri;
  for (let i = 0; i < 100; i++)
    location(remote, { ...entity, id: "sensor.test_" + i });
  assert.equal(workspace.provider.provideTextDocumentContent(other), "");
  assert.match(content(), /sensor.porch/);
});
