import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import {
  recordedRun,
  type RecordedVisit,
} from "../../../src/editor/runs/trace-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,handler){this[id]=handler}};
 export const window={};
`);
const { commands, window } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerEntityInvestigation } =
  await import("../../../src/editor/runs/entity-investigation.ts");
hooks.deregister();

const path = "action/0/repeat/sequence/0";
const first = { path, step_time: "2026-01-03T10:00:01.123456Z" };
const second = { path, step_time: "2026-01-03T10:00:01.123457Z" };

function fixture(
  visits?: (typeof first)[],
  choice: "second" | "cancel" | "switch" = "second",
) {
  const node = {};
  const requests: unknown[] = [];
  const opened: { id: string; visit?: RecordedVisit }[] = [];
  const picks: { label: string; description?: string }[][] = [];
  const remote = {
    home: "https://one.test/",
    address: "https://one.test/",
    client: {
      result: { capabilities: ["entity.runs"] },
      async request(type: string, fields: unknown) {
        requests.push([type, fields]);
        return {
          limited: false,
          runs: [
            {
              domain: "automation",
              item_id: "187",
              entity_id: "automation.hall",
              run_id: "run",
              timestamp: { start: "2026-01-03T10:00:00Z" },
              script_execution: "finished",
              evidence: "target",
              ...first,
              visits,
            },
          ],
        };
      },
    },
  } as unknown as Remote;
  let current = remote;
  window.showErrorMessage = (message: string) => assert.fail(message);
  window.showQuickPick = async (
    items: { label: string; description?: string; visit?: RecordedVisit }[],
  ) => {
    picks.push(items);
    if (picks.length === 1) return items[0];
    if (choice === "cancel") return;
    if (choice === "switch") current = { ...remote, home: "https://two.test/" };
    return items.find(
      (item) => item.visit?.time === Date.parse(second.step_time) + 0.457,
    );
  };
  registerEntityInvestigation(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    () => assert.fail("Tree actions must not fall back to the entity catalog"),
    () => assert.fail("The active draft is unrelated to tree selection"),
    async (home, match, visit) => {
      assert.equal(home, remote);
      opened.push({ id: match.id, visit });
    },
    (row) => (row === node ? "light.hall" : undefined),
  );
  return {
    requests,
    opened,
    picks,
    run: (row: unknown = node) => commands["spook.entityRuns"](row),
  };
}

test("open the selected repeat visit at its exact timestamp", async () => {
  const h = fixture([first, second]);
  await h.run();
  assert.deepEqual(h.requests, [
    ["spook/editor/entity_runs", { entity_id: "light.hall" }],
  ]);
  assert.deepEqual(
    h.picks.map((items) => items.length),
    [1, 2],
  );
  assert.deepEqual(h.opened, [
    {
      id: "automation.hall",
      visit: { path, time: Date.parse(second.step_time) + 0.457 },
    },
  ]);
});

test("cancel or switch homes during visit selection without opening a trace", async () => {
  for (const choice of ["cancel", "switch"] as const) {
    const h = fixture([first, second], choice);
    await h.run();
    assert.equal(h.picks.length, 2);
    assert.deepEqual(h.opened, []);
  }
});

test("ignore a stale tree row without guessing a replacement entity", async () => {
  const h = fixture();
  await h.run({});
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.picks, []);
  assert.deepEqual(h.opened, []);
});

test("legacy and single-visit matches jump straight from the run picker", async () => {
  for (const visits of [undefined, [first]]) {
    const h = fixture(visits);
    await h.run();
    assert.equal(h.picks.length, 1);
    assert.deepEqual(h.opened, [
      {
        id: "automation.hall",
        visit: { path, time: Date.parse(first.step_time) + 0.456 },
      },
    ]);
  }
});

test("distinguish visits a microsecond apart and count repeated paths separately", async () => {
  const other = { ...first, path: "action/1" };
  const h = fixture([first, other, second]);
  await h.run();
  const [a, b, c] = h.picks[1];
  const digits = new Intl.NumberFormat(undefined, { useGrouping: false });
  assert.ok(a.label.includes(digits.format(123456)));
  assert.ok(c.label.includes(digits.format(123457)));
  assert.deepEqual(
    [a.description, b.description, c.description],
    [path + " · Occurrence 1 of 2", "action/1", path + " · Occurrence 2 of 2"],
  );
  assert.match(c.label, /^Visit 3 · /);
  assert.deepEqual(h.opened[0].visit, {
    path,
    time: Date.parse(second.step_time) + 0.457,
  });
});

test("backend ISO offsets and zero-padded microseconds match the exact retained step", async () => {
  const h = fixture([
    { path, step_time: "2026-01-03T10:00:01.000001+00:00" },
    { path, step_time: "2026-01-03T11:00:01.123457+01:00" },
  ]);
  await h.run();
  const fraction = new Intl.NumberFormat(undefined, {
    minimumIntegerDigits: 6,
    useGrouping: false,
  });
  assert.ok(h.picks[1][0].label.includes(fraction.format(1)));
  assert.ok(h.picks[1][1].label.includes(fraction.format(123457)));
  const trace = recordedRun(
    {
      domain: "automation",
      item_id: "187",
      run_id: "run",
      config: {},
      trace: {
        [path]: [first, second].map(({ step_time }) => ({
          path,
          timestamp: step_time,
        })),
      },
    },
    "automation",
    "187",
    "run",
  );
  assert.ok(trace);
  const hits = trace.steps.filter(
    (step) =>
      step.path === h.opened[0].visit?.path &&
      step.time === h.opened[0].visit?.time,
  );
  assert.deepEqual(hits, [trace.steps[1]]);
});
