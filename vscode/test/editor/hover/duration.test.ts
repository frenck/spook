import assert from "node:assert/strict";
import test from "node:test";

import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { durationHover } from "../../../src/editor/hover/duration.ts";

async function hover(source: string, data?: HomeData) {
  const text = source.replace("⌖", "");
  const result = await durationHover(
    text,
    source.indexOf("⌖"),
    text.startsWith("sequence:") ? "script" : "automation",
    data,
  );
  if (!result) return;
  const { start, end, ...info } = result;
  return { ...info, key: text.slice(start, end) };
}

test("only total the hovered duration, preserving UTF-16 key positions", async () => {
  const source = `sequence:
  - alias: 🌙
    delay:
      days: 1
      hours: 2
      mi⌖nutes: 61 # extra
      seconds: 1.25
      milliseconds: 5
  - delay:
      seconds: 4`.replaceAll("\n", "\r\n");
  assert.deepEqual(await hover(source), {
    key: "minutes",
    title: "Duration · minutes",
    description:
      "One minute is 60 seconds. The total duration is 1 day, 3 hours, 1 minute, 1 second, 255 milliseconds.",
  });
});

test("explain waits, state trigger and condition durations offline", async () => {
  for (const prefix of [
    "actions:\n  - wait_template: '{{ ready }}'\n    timeout:",
    "triggers:\n  - trigger: state\n    for:",
    "conditions:\n  - condition: state\n    for:",
  ]) {
    const result = await hover(prefix + "\n      seco⌖nds: 0");
    assert.match(result!.description, /total duration is 0 seconds/);
  }
});

test("dynamic or invalid sibling units never produce a partial total", async () => {
  for (const sibling of [
    "seconds: '{{ value }}'",
    "seconds: !secret duration",
    "seconds:",
    "seconds: .inf",
    "seconds: -2",
    "seconds: 012",
    "ticks: 3",
    "seconds: 0.0001",
    "days: 99999999999",
  ]) {
    const result = await hover(
      "sequence:\n  - delay:\n      ho⌖urs: 1\n      " + sibling,
    );
    assert.equal(result?.description, "One hour is 60 minutes.", sibling);
  }
});

test("service duration keys require a matching selector", async () => {
  const yaml =
    "actions:\n  - action: timer.start\n    data:\n      duration:\n        mi⌖nutes: 90";
  function home(selector: unknown) {
    return {
      actions: async () => ({
        services: { timer: { start: { fields: { duration: { selector } } } } },
      }),
    } as unknown as HomeData;
  }
  assert.equal(await hover(yaml), undefined);
  assert.equal(
    await hover(yaml, home({ number: { unit_of_measurement: "seconds" } })),
    undefined,
  );
  assert.match(
    (await hover(yaml, home({ duration: {} })))!.description,
    /1 hour, 30 minutes/,
  );
  assert.equal(
    await hover(yaml.replace("mi⌖nutes", "d⌖ays"), home({ duration: {} })),
    undefined,
  );
});

test("skip unrelated keys, values, comments, incomplete and duplicate units", async () => {
  for (const source of [
    "sequence:\n  - variables:\n      mi⌖nutes: 1",
    "sequence:\n  - delay:\n      hours: 1⌖",
    "sequence:\n  - delay:\n      hours: 1 # ho⌖urs",
    "sequence:\n  - delay:\n      ho⌖u",
    "sequence:\n  - delay:\n      ho⌖urs: 1\n      hours: 2",
  ])
    assert.equal(await hover(source), undefined, source);
});

test("only show totals with exact millisecond precision", async () => {
  const result = await hover("actions:\n  - delay:\n      sec⌖onds: 1.001");
  assert.match(result!.description, /1 second, 1 millisecond/);
});
