import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CancellationToken, DataTransfer } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import type {
  ExplorerCategory,
  ExplorerFile,
  ExplorerFolder,
} from "../../../../src/editor/workspace/explorer-model.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(
    "export class DataTransferItem {constructor(value){this.value=value}}",
  );
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { categoryDrag } =
  await import("../../../../src/editor/workspace/categories/drag.ts");
hooks.deregister();

type Node = ExplorerFile | ExplorerFolder | ExplorerCategory;
function fixture(
  kind: "script" | "automation" | "dashboard" = "automation",
  enabled?: () => boolean,
) {
  const remote = {
    home: "https://private.test",
    address: "https://private.test",
    client: { result: { capabilities: ["editor.change_category"] } },
  } as unknown as Remote;
  const file = (id: string): ExplorerFile => ({
    remote,
    ref: { kind, id: kind + "." + id },
    label: id,
    filename: id + ".yaml",
    icon: "",
    fallback: "file",
  });
  const a = file("a"),
    b = file("b");
  const source: ExplorerCategory = {
    kind: "category",
    remote,
    scope: kind,
    id: "one",
    label: "One",
    children: [a],
  };
  const destination: ExplorerCategory = {
    kind: "category",
    remote,
    scope: kind,
    id: "two",
    label: "Two",
    children: [],
  };
  const root: ExplorerFolder = {
    remote,
    kind,
    label: kind,
    unavailable: false,
    count: 2,
    inFiles: 0,
    categories: [source, destination],
    children: [b],
  };
  const roots = [root];
  const moves: unknown[] = [];
  const controller = categoryDrag(
    () => roots,
    async (file, target) => {
      moves.push([file, target]);
    },
    enabled,
  );
  const state = { isCancellationRequested: false };
  const token = state as CancellationToken;
  function drag(...nodes: Node[]) {
    const transfer = new Map() as unknown as DataTransfer;
    controller.handleDrag!(nodes, transfer, token);
    return transfer;
  }
  function drop(target: Node | undefined, transfer: DataTransfer) {
    return controller.handleDrop!(target, transfer, token);
  }
  return { a, b, root, source, destination, roots, moves, drag, drop, state };
}

test("move one file between categories or back to its own root", async () => {
  for (const scope of ["automation", "script"] as const) {
    const { a, b, root, destination, drag, drop, moves } = fixture(scope);
    await drop(destination, drag(a));
    await drop(destination, drag(b));
    await drop(root, drag(a));
    const selected = { id: "two", name: "Two" };
    assert.deepEqual(moves, [
      [a, selected],
      [b, selected],
      [a, null],
    ]);
  }
});

test("only the latest one-use handle from this controller can move a file", async () => {
  const { a, destination, drag, drop, moves } = fixture();
  const old = drag(a);
  const transfer = drag(a);
  const [[type, item]] = Array.from(transfer);
  assert.equal(type, "application/vnd.code.tree.spook.home");
  assert.match(item.value, /^[a-f0-9-]{36}$/);
  const other = fixture();
  await other.drop(other.destination, transfer);
  assert.deepEqual(other.moves, []);
  await drop(destination, old);
  await drop(destination, transfer);
  await drop(destination, transfer);
  assert.equal(moves.length, 1);
});

test("ignore non-files, multiple files, mismatched scopes and unchanged destinations", async () => {
  const { a, b, root, source, destination, drag, drop, moves } = fixture();
  for (const nodes of [[], [a, b], [root], [source], [{ ...a }]])
    await drop(destination, drag(...nodes));
  for (const target of [
    undefined,
    a,
    b,
    source,
    { ...destination },
    fixture("script").destination,
  ])
    await drop(target, drag(a));
  await drop(root, drag(b));
  destination.scope = "script";
  await drop(destination, drag(a));
  destination.scope = "automation";
  destination.remote = { ...root.remote };
  await drop(destination, drag(a));
  root.remote.client.result.capabilities.length = 0;
  await drop(root, drag(a));
  assert.deepEqual(moves, []);
  const dashboard = fixture("dashboard");
  await dashboard.drop(dashboard.root, dashboard.drag(dashboard.a));
  assert.deepEqual(dashboard.moves, []);
});

test("cancelled and stale drags cannot be reused after a refresh", async () => {
  const { a, root, source, destination, roots, state, drag, drop, moves } =
    fixture();
  const cancelled = drag(a);
  state.isCancellationRequested = true;
  const aborted = drag(a);
  state.isCancellationRequested = false;
  await drop(destination, aborted);
  await drop(destination, cancelled);
  const active = drag(a);
  state.isCancellationRequested = true;
  await drop(destination, active);
  state.isCancellationRequested = false;
  await drop(destination, active);
  const stale = drag(a);
  roots[0] = { ...root };
  await drop(destination, stale);
  const removed = drag(a);
  source.children.length = 0;
  await drop(destination, removed);
  assert.deepEqual(moves, []);
});

test("label grouping blocks drags and consumes pending category drops", async () => {
  let enabled = true;
  const { a, destination, moves, drag, drop } = fixture(
    "automation",
    () => enabled,
  );
  const pending = drag(a);
  enabled = false;
  await drop(destination, pending);
  enabled = true;
  await drop(destination, pending);
  enabled = false;
  const blocked = drag(a);
  assert.deepEqual([...blocked], []);
  enabled = true;
  await drop(destination, blocked);
  assert.deepEqual(moves, []);
  await drop(destination, drag(a));
  assert.equal(moves.length, 1);
});

test("switching back to categories cannot revive a handle for replaced source rows", async () => {
  let enabled = true;
  const { a, root, source, destination, moves, drag, drop } = fixture(
    "script",
    () => enabled,
  );
  const pending = drag(a);
  enabled = false;
  root.categories[0] = { ...source, children: [a] };
  enabled = true;
  await drop(destination, pending);
  assert.deepEqual(moves, []);
  const another = drag(a);
  root.categories[0].children = [{ ...a }];
  await drop(destination, another);
  assert.deepEqual(moves, []);
});
