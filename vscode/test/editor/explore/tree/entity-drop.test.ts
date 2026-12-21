import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type {
  DataTransfer,
  DocumentDropEditProvider,
  TextDocument,
  Position,
  CancellationToken,
} from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {};
  export class DataTransferItem {
    constructor(value){ this.value = value }
    async asString() {return this.value}
  }
  export class DocumentDropEdit {
    constructor(insertText){this.insertText=insertText}
  }
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { entityDrag, registerEntityDrop } =
  await import("../../../../src/editor/explore/tree/entity-drop.ts");
hooks.deregister();

function host() {
  let remote = { home: "https://house.test/" } as Remote;
  let provider: DocumentDropEditProvider;
  languages.registerDocumentDropEditProvider = (
    _: unknown,
    edits: DocumentDropEditProvider,
  ) => {
    provider = edits;
  };
  const controller = entityDrag(
    () => remote,
    (node) => (typeof node === "string" ? node : undefined),
  );
  const state = { linked: true, active: true, isCancellationRequested: false };
  registerEntityDrop(
    () => remote,
    async () => ({
      text: "",
      start: 0,
      current: () => state.active,
      data: state.linked ? ({} as HomeData) : undefined,
    }),
  );
  function drag(...ids: unknown[]) {
    const transfer = new Map();
    controller.handleDrag!(
      ids,
      transfer as unknown as DataTransfer,
      state as unknown as CancellationToken,
    );
    return transfer;
  }
  async function drop(transfer: Map<string, unknown>, text: string) {
    const doc = {
      version: 1,
      getText: () => text,
      offsetAt: () => text.length,
    } as unknown as TextDocument;
    const edit = await provider.provideDocumentDropEdits(
      doc,
      {} as Position,
      transfer as unknown as DataTransfer,
      state as unknown as CancellationToken,
    );
    if (!Array.isArray(edit)) return edit?.insertText;
  }
  return {
    state,
    drag,
    drop,
    reconnect() {
      remote = { ...remote };
    },
  };
}

test("single IDs travel by one-use handles scoped to this home session", async () => {
  const h = host();
  const transfer = h.drag("light.hall");
  assert.equal(transfer.size, 1);
  assert.ok(!transfer.has("text/plain"));
  assert.ok(!JSON.stringify([...transfer]).includes("light.hall"));
  assert.equal(await h.drop(transfer, "entity_id: "), "light.hall");
  assert.equal(await h.drop(transfer, "entity_id: "), undefined);
  const stale = h.drag("light.hall");
  h.reconnect();
  assert.equal(await h.drop(stale, "entity_id: "), undefined);
  assert.equal(h.drag("bad id").size, 0);
  assert.equal(h.drag("light.hall", null).size, 0);
});

test("cancelled, superseded or unlinked drops stay inert", async () => {
  const h = host();
  const stale = h.drag("light.hall");
  const latest = h.drag("light.bedroom");
  assert.equal(await h.drop(stale, ""), undefined);
  h.state.linked = false;
  assert.equal(await h.drop(latest, ""), undefined);
  h.state.linked = true;
  const pending = h.drop(latest, "");
  h.state.active = false;
  assert.equal(await pending, undefined);
  h.state.active = true;
  h.state.isCancellationRequested = true;
  assert.equal(await h.drop(latest, ""), undefined);
});

test("multiple IDs respect indentation and only extend YAML entity lists", async () => {
  const h = host();
  const insert = (text: string) =>
    h.drop(h.drag("light.one", "light.two", "light.one"), text);
  assert.equal(
    await insert("target:\r\n  entity_id: "),
    "\r\n    - light.one\r\n    - light.two",
  );
  assert.equal(await insert("entities:\n  - "), "light.one\n  - light.two");
  assert.equal(
    await insert("- entity_id:"),
    "\n    - light.one\n    - light.two",
  );
  assert.equal(await insert("message: |\n  entity_id: "), undefined);
  assert.equal(await insert("name: "), undefined);
  assert.equal(await insert("other:\n  - "), undefined);
});

test("location drops are single-use, internal, cancellable and bound to the same home", async () => {
  let active = {} as Remote;
  const moves: unknown[] = [];
  const controller = entityDrag(
    () => active,
    () => undefined,
    async (from, to) => {
      moves.push([from, to]);
    },
  );
  const transfer = new Map() as unknown as DataTransfer;
  const token = { isCancellationRequested: false } as CancellationToken;
  const drag = () => controller.handleDrag!(["device"], transfer, token);
  const drop = (cancel = token) =>
    controller.handleDrop!("hall", transfer, cancel);
  await drag();
  await drop();
  await drop();
  await drag();
  active = {} as Remote;
  await drop();
  await drag();
  await drop({ ...token, isCancellationRequested: true });
  assert.deepEqual(moves, [["device", "hall"]]);
});
