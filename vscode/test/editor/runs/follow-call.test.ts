import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";
import type { Step } from "../../../src/editor/runs/trace-data.ts";

const stub =
  "data:text/javascript,export const window={showInformationMessage(){}}";
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { chooseLinkedRun } =
  await import("../../../src/editor/runs/run-links.ts");
hooks.deregister();

test("follow uses the retained child without requiring the parent or searching callers", async () => {
  const start = "2026-01-02T00:00:00Z";
  const step: Step = {
    path: "action/0",
    time: Date.parse(start),
    failed: false,
    outcome: "Recorded",
    child: { domain: "script", key: "lamp", runId: "second" },
  };
  const source = {
    home: "demo",
    domain: "automation",
    key: "parent",
    run: { id: "expired" },
    steps: [step],
  } as Recording;
  const doc = {} as TextDocument;
  const child = {
    domain: "script",
    item_id: "lamp",
    run_id: "second",
    timestamp: { start },
    entity_id: "script.lamp",
  };
  const capabilities = ["linked.runs", "linked.run_summary"];
  const requests: unknown[] = [];
  let response: unknown[] = [child];
  let disconnect = false;
  const remote = {
    home: "demo",
    address: "demo",
    client: {
      result: { capabilities },
      async request(command: string, fields: unknown) {
        assert.equal(command, "spook/editor/linked_runs");
        requests.push(fields);
        if (disconnect) current = undefined;
        return { runs: response, limited: false };
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined = remote;
  const follow = (selected = step) =>
    chooseLinkedRun(remote, doc, source, selected, () => current, true);
  assert.equal(await follow({ ...step }), undefined);
  assert.equal((await follow())?.run.id, "second");
  assert.deepEqual(requests, [
    { domain: "script", item_id: "lamp", run_id: "second", summary_only: true },
  ]);
  for (const rows of [
    [],
    [child, child],
    [{ ...child, run_id: "first" }],
    [{ ...child, item_id: "other" }],
  ]) {
    response = rows;
    assert.equal(await follow(), undefined);
  }
  response = [child];
  disconnect = true;
  assert.equal(await follow(), undefined);
  current = remote;
  disconnect = false;
  capabilities.pop();
  response = [
    { ...child, relation: "child", path: step.path, step_time: start },
  ];
  assert.equal((await follow())?.run.id, "second");
  assert.deepEqual(requests.at(-1), {
    domain: "automation",
    item_id: "parent",
    run_id: "expired",
  });
});
