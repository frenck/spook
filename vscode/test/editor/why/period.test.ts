import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { mock } from "node:test";

import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," + encodeURIComponent("export const window = {};");
const { window } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { atText, choosePeriod, hoursText } =
  await import("../../../src/editor/why/period.ts");
hooks.deregister();

const remote = { timeZone: "Europe/Amsterdam" } as Remote;

test("hours and days are words, and a typed moment stays as it was typed", () => {
  assert.equal(hoursText(24), "Last 24 hours");
  assert.equal(hoursText(72), "Last 3 days");
  assert.equal(atText(remote, "2026-12-20T23:14:59.999"), "2026-12-20 23:14");
});

test("an automation looks back no further than the recorder keeps", async () => {
  const offered: string[][] = [];
  let pick = 0;
  window.showQuickPick = async (items: { label: string }[]) => {
    offered.push(items.map(({ label }) => label));
    return items.at(pick);
  };
  pick = -2;
  assert.deepEqual(await choosePeriod(remote, true, 10), { hours: 240 });
  pick = 0;
  assert.deepEqual(await choosePeriod(remote, true, 2), { hours: 24 });
  await choosePeriod(remote, true, undefined);
  assert.deepEqual(await choosePeriod(remote, false, 10), {});
  assert.deepEqual(offered, [
    [
      "Last 24 hours",
      "Last 3 days",
      "Last 7 days",
      "Last 10 days",
      "Around a Moment…",
    ],
    ["Last 24 hours", "Last 2 days", "Around a Moment…"],
    ["Last 24 hours", "Last 3 days", "Last 7 days", "Around a Moment…"],
    ["Now", "Around a Moment…"],
  ]);
});

test("a moment is typed in the time of the home, and checked while typing", async (context) => {
  mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-21T12:00:00Z"),
  });
  context.after(() => mock.timers.reset());
  window.showQuickPick = async (items: unknown[]) => items.at(-1);
  let typed: string | undefined = "8:05";
  window.showInputBox = async ({
    validateInput,
  }: {
    validateInput: (value: string) => string | undefined;
  }) => {
    assert.equal(validateInput(""), undefined);
    assert.match(validateInput("soon")!, /^Type a time that has been/);
    assert.match(validateInput("2026-12-24 10:00")!, /^Type a time/);
    assert.equal(validateInput("8:05"), undefined);
    return typed;
  };
  assert.deepEqual(await choosePeriod(remote, true, 10), {
    at: "2026-12-21T08:05:59.999",
  });
  typed = undefined;
  assert.equal(await choosePeriod(remote, true, 10), undefined);
  window.showQuickPick = async () => undefined;
  assert.equal(await choosePeriod(remote, true, 10), undefined);
});
