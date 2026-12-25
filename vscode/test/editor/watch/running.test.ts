import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import {
  type Running,
  templateRunner,
} from "../../../src/editor/watch/running.ts";

function fixture(t: TestContext, refusal: { code: string }, after = 0) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let asked = 0;
  const client = {
    async subscribe() {
      asked++;
      if (after) await new Promise((resolve) => setTimeout(resolve, after));
      throw refusal;
    },
  };
  const row: Running = { template: "{{ 1 }}" };
  const runner = templateRunner(() => {});
  return {
    row,
    runner,
    asked: () => asked,
    start: () => runner.start(row, client),
  };
}

test("a template Home Assistant stopped runs again after a minute", async (t) => {
  const f = fixture(t, { code: "template_error" }, 2000);
  f.start();
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(f.row.heavy, "slow");
  assert.equal(f.row.result?.description, "Unavailable");
  t.mock.timers.tick(59_999);
  assert.equal(f.asked(), 1);
  t.mock.timers.tick(1);
  assert.equal(f.asked(), 2);
  f.runner.forget(f.row);
  t.mock.timers.tick(120_000);
  assert.equal(f.asked(), 2);
});

test("a template with a mistake is not tried again and again", async (t) => {
  const f = fixture(t, { code: "template_error" });
  f.start();
  await setImmediate();
  assert.equal(f.row.result?.description, "Unavailable");
  t.mock.timers.tick(120_000);
  assert.equal(f.asked(), 1);
});

test("a connection that drops says nothing about the template", async (t) => {
  const f = fixture(t, { code: "disconnected" });
  f.start();
  await setImmediate();
  assert.equal(f.row.result, undefined);
});
