import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const FileType={},FileSystemError={},Uri={joinPath:(_,path)=>path},workspace={};
 export const SymbolKind={Function:1,Event:2};
 export class Range {constructor(...args){this.args=args}}
 export class CallHierarchyItem {constructor(_,name){this.name=name}}
 export class CallHierarchyIncomingCall {constructor(from){this.from=from}}
 export class CallHierarchyOutgoingCall {constructor(to){this.to=to}}
 export const languages={registerCallHierarchyProvider(_,provider){this.provider=provider}};
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerCallHierarchy } =
  await import("../../../src/editor/navigation/call-hierarchy.ts");
hooks.deregister();

const text = `script:
  wake:
    alias: Wake
    sequence: []
  morning:
    alias: Morning
    sequence: []
automation:
  - alias: Dawn
    actions:
      - action: script.turn_on
        target: {entity_id: script.morning}`;
const row = {
  entity_id: "script.morning",
  script_key: "wake",
  ownership: "file",
};

async function host() {
  const data = await project({
    read: async () => text,
    list: async () => [{ name: configuration, directory: false }],
  });
  const state = {
    current: true,
    ids: scriptIdentities([row]),
    afterRead: () => {},
  };
  const source = {
    data,
    path: configuration,
    folder: { uri: configuration },
    current: () => state.current,
  };
  const home = {
    supportsScriptIdentities: true,
    scripts: async () => {
      state.afterRead();
      return state.ids;
    },
  };
  let live: typeof home | undefined = home;
  const args = [
    { source: async () => source },
    async () => live,
  ] as unknown as Parameters<typeof registerCallHierarchy>;
  registerCallHierarchy(...args);
  const doc = { version: 1, offsetAt: (offset: number) => offset };
  const token = { isCancellationRequested: false };
  const provider = languages.provider;
  return {
    state,
    doc,
    token,
    disconnect() {
      live = undefined;
    },
    switchHome() {
      live = { ...home };
    },
    prepare: () =>
      provider.prepareCallHierarchy(doc, text.indexOf("Dawn"), token),
    outgoing: (root: unknown, cancel = { isCancellationRequested: false }) =>
      provider.provideCallHierarchyOutgoingCalls(root, cancel),
    incoming: (root: unknown) =>
      provider.provideCallHierarchyIncomingCalls(root, {}),
  };
}

test("expand a renamed launch with independent cancellation tokens and refreshed identical ownership", async () => {
  const h = await host();
  const root = await h.prepare();
  h.token.isCancellationRequested = true;
  h.state.ids = scriptIdentities([row]);
  const [call] = await h.outgoing(root);
  assert.equal(call.to.name, "Wake");
  const [incoming] = await h.incoming(call.to);
  assert.equal(incoming.from.name, "Dawn");
  h.state.ids = scriptIdentities([{ ...row, script_key: "morning" }]);
  assert.deepEqual(await h.outgoing(root), []);
  assert.deepEqual(await h.incoming(call.to), []);
});
test("offline hierarchy keeps literal calls only until a home is linked", async () => {
  const h = await host();
  h.disconnect();
  const root = await h.prepare();
  assert.equal((await h.outgoing(root))[0].to.name, "Morning");
  h.switchHome();
  assert.deepEqual(await h.outgoing(root), []);
});
test("discard late hierarchy reads on cancellation, project changes and home switches", async () => {
  for (const change of ["source", "version", "home", "disconnect", "cancel"]) {
    const h = await host();
    const root = await h.prepare();
    const token = { isCancellationRequested: false };
    h.state.afterRead = () => {
      if (change === "source") h.state.current = false;
      if (change === "version") h.doc.version++;
      if (change === "home") h.switchHome();
      if (change === "disconnect") h.disconnect();
      if (change === "cancel") token.isCancellationRequested = true;
    };
    assert.deepEqual(await h.outgoing(root, token), [], change);
  }
});
