import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const workspace={};/* stage */");
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { stage } = await import("../../../src/editor/drafts/stage.ts");
hooks.deregister();

type Listener = (doc: TextDocument) => void;

function listeners() {
  const all = new Set<Listener>();
  const listen = (listener: Listener) => {
    all.add(listener);
    return { dispose: () => all.delete(listener) };
  };
  return { all, listen };
}

function fixture(result: boolean) {
  const saved = listeners();
  const closed = listeners();
  workspace.onDidSaveTextDocument = saved.listen;
  workspace.onDidCloseTextDocument = closed.listen;
  const state = {
    isDirty: true,
    isClosed: false,
    async save() {
      if (result) state.isDirty = false;
      return result;
    },
  };
  const doc = state as unknown as TextDocument;
  const tell = ({ all }: typeof saved, changed = doc) => {
    for (const listener of [...all]) listener(changed);
  };
  const waiting = () => saved.all.size + closed.all.size;
  return { closed, doc, saved, state, tell, waiting };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a save that worked does not wait", async () => {
  const { doc, waiting } = fixture(true);

  assert.equal(await stage(doc), true);
  assert.equal(waiting(), 0);
});

test("a save that VS Code ignored during an Auto Save waits for that one", async () => {
  const { doc, saved, state, tell, waiting } = fixture(false);
  let result: boolean | undefined;
  const staging = stage(doc).then((value) => (result = value));

  await settled();
  tell(saved, {} as TextDocument);
  await settled();
  assert.equal(result, undefined, "another document does not count");

  state.isDirty = false;
  tell(saved);
  assert.equal(await staging, true);
  assert.equal(waiting(), 0);
});

test("a save that never lands is not reported as done", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, waiting } = fixture(false);
  const staging = stage(doc);

  await settled();
  context.mock.timers.tick(5000);
  assert.equal(await staging, false);
  assert.equal(waiting(), 0);
});

test("closing the editor ends the wait", async () => {
  const { closed, doc, state, tell, waiting } = fixture(false);
  const staging = stage(doc);

  await settled();
  state.isClosed = true;
  tell(closed);
  assert.equal(await staging, false);
  assert.equal(waiting(), 0);
});
