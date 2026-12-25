import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { assistant } from "../web/home/assistant.mjs";
import { managed } from "./managed.mjs";
import { connect } from "./socket.mjs";

const script = { domain: "script", item_id: "debug_fixture" };
function install(config) {
  appendFileSync(
    join(config, "scripts.yaml"),
    `
debug_managed:
  mode: single
  sequence:
    - variables:
        level: "{{ count + 1 }}"
    - variables:
        done: true
    - sequence:
        - repeat:
            count: 2
            sequence:
              - variables:
                  level: "{{ count + repeat.index }}"
    - if:
        - condition: template
          value_template: "{{ done }}"
      then:
        - variables:
            ready: true
debug_fixture:
  mode: parallel
  sequence:
    - variables:
        lux: 27
        secret_code: 72345
        first: "{{ seed + 1 }}"
    - variables:
        second: "{{ first + 1 }}"
    - parallel:
        - sequence:
            - repeat:
                for_each: [true]
                sequence:
                  - variables:
                      left: 1
        - sequence:
            - repeat:
                for_each: [false]
                sequence:
                  - variables:
                      right: 2
    - variables:
        done: true
`,
  );
}

async function exercise(a, b) {
  const breakpoint = "trace/debug/breakpoint/";
  const point = { ...script, node: "sequence/1" };
  const list = () => b.request(breakpoint + "list");
  const get = (run) => b.request("trace/get", run);
  const launch = (seed) =>
    b.request("call_service", {
      domain: "script",
      service: "turn_on",
      target: { entity_id: "script.debug_fixture" },
      service_data: { variables: { seed } },
    });
  async function sharedHit(node) {
    const hit = await a.hit();
    assert.equal(hit.node, node);
    assert.ok(hit.run_id);
    const run = { ...script, run_id: hit.run_id };
    assert.deepEqual(hit, { ...run, node });
    assert.deepEqual(await b.hit(), hit);
    return run;
  }
  async function stopped(run, expected) {
    const deadline = Date.now() + 10000;
    do {
      const trace = await get(run);
      if (trace.state === "stopped") {
        assert.equal(trace.script_execution, expected);
        return trace;
      }
      await delay(50);
    } while (Date.now() < deadline);
    throw Error("Test script did not stop");
  }

  await a.subscribe();
  await b.subscribe();
  assert.deepEqual(await list(), []);
  await a.request(breakpoint + "set", point);
  assert.deepEqual(await list(), [{ ...point, run_id: "*" }]);
  await launch(10);
  const first = await sharedHit(point.node);
  const paused = await get(first);
  assert.equal(paused.state, "running");
  assert.equal(paused.last_step, point.node);
  // Core records assignments on the completed action. The newly entered
  // action can have no changed_variables at all while it is suspended.
  const variables = paused.trace["sequence/0"][0].changed_variables;
  assert.equal(variables.seed, 10);
  assert.equal(
    paused.trace[point.node][0].changed_variables?.second,
    undefined,
  );
  assert.equal(variables.first, 11);
  assert.ok(!Object.hasOwn(variables, "second"));
  await launch(20);
  const second = await sharedHit(point.node);
  assert.notEqual(first.run_id, second.run_id);
  assert.equal(
    (await get(second)).trace["sequence/0"][0].changed_variables.first,
    21,
  );

  await b.request("trace/debug/step", first);
  assert.deepEqual(await sharedHit("sequence/2"), first);
  // Step installs a wildcard scoped to the run, visible to both clients.
  assert.deepEqual(await list(), [
    { ...point, run_id: "*" },
    { ...first, node: "*" },
  ]);
  const stepped = await get(first);
  assert.equal(stepped.trace[point.node][0].changed_variables.second, 12);
  assert.equal((await get(second)).last_step, point.node);
  await a.request("trace/debug/stop", second);
  const cancelled = await stopped(second, "cancelled");
  assert.equal(cancelled.last_step, point.node);
  assert.equal(
    cancelled.trace[point.node][0].changed_variables?.second,
    undefined,
  );
  await a.request("trace/debug/continue", first);
  assert.equal((await stopped(first, "finished")).last_step, "sequence/3");
  assert.deepEqual(await list(), [{ ...point, run_id: "*" }]);
  await a.request(breakpoint + "clear", point);
  assert.deepEqual(await list(), []);
  console.log(
    "Two debugger clients shared hits, inspected variables, stepped and controlled separate runs",
  );

  const branches = [0, 1].map(
    (i) => "sequence/2/parallel/" + i + "/sequence/0",
  );
  for (const node of branches)
    await a.request(breakpoint + "set", { ...script, node });
  await launch(30);
  const events = [await a.hit(), await a.hit()];
  assert.deepEqual([await b.hit(), await b.hit()], events);
  assert.deepEqual(events.map((hit) => hit.node).sort(), branches);
  const parallel = { ...script, run_id: events[0].run_id };
  assert.equal(events[1].run_id, parallel.run_id);
  const trace = await get(parallel);
  for (const node of branches) assert.equal(trace.trace[node].length, 1);
  assert.ok(!trace.trace["sequence/3"]);
  await b.request("trace/debug/continue", parallel);
  assert.equal((await stopped(parallel, "finished")).last_step, "sequence/3");
  for (const node of branches)
    await a.request(breakpoint + "clear", { ...script, node });
  console.log("One run-level continue resumed both paused parallel branches");

  await a.request(breakpoint + "set", point);
  await launch(40);
  const last = await sharedHit(point.node);
  await b.unsubscribe();
  assert.deepEqual(await list(), [{ ...point, run_id: "*" }]);
  assert.equal((await get(last)).state, "running");
  a.close();
  assert.equal((await stopped(last, "finished")).last_step, "sequence/3");
  assert.deepEqual(await list(), []);
  console.log(
    "Losing the last debugger cleared breakpoints and resumed the paused run",
  );
}

const root = mkdtempSync(join(tmpdir(), "spook-debug-"));
let home, a, b;
try {
  home = await assistant(root, install);
  a = await connect(home);
  b = await connect(home);
  await exercise(a, b);
  await managed(home, b);
} finally {
  a?.close();
  b?.close();
  try {
    await home?.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
