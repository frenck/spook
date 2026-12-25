import assert from "node:assert/strict";
import test from "node:test";

import { watchResult } from "../../../src/editor/watch/result.ts";

test("scalar labels stay compact and tooltips distinguish values that look alike", () => {
  for (const [result, description, type] of [
    ["on", "on", "Text"],
    ["  ", "(empty)", "Text"],
    [false, "false", "Boolean"],
    [0, "0", "Number"],
    [null, "null", "Null"],
    ["null", "null", "Text"],
    ["a\n$(warning)\u202eb", "a ＄(warning)b", "Text"],
  ] as const) {
    const item = watchResult({ result });
    assert.equal(item.description, description);
    assert.ok(item.tooltip.startsWith(type));
  }
  assert.equal(
    watchResult({ result: "Kitchen ".repeat(10000) }).description.length,
    100,
  );
});

test("show a short collection preview without expanding nested values", () => {
  const list = watchResult({
    result: ["kitchen", false, null, [1], { secret: "private" }, "omitted"],
  });
  assert.equal(list.description, "6 items");
  assert.deepEqual(list.tooltip.split("\n"), [
    "List · 6 items",
    "1. kitchen",
    "2. false",
    "3. null",
    "4. 1 item",
    "5. 1 field",
    "… 1 more",
  ]);
  const fields = watchResult({ result: { lights: 2, temperature: 18.5 } });
  assert.equal(fields.description, "2 fields");
  assert.deepEqual(fields.tooltip.split("\n"), [
    "Mapping · 2 fields",
    "lights · 2",
    "temperature · 18.5",
  ]);
  assert.equal(watchResult({ result: [] }).description, "0 items");
  assert.equal(watchResult({ result: {} }).description, "0 fields");
  const long = watchResult({
    result: Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        "field" + i,
        "Kitchen ".repeat(5000),
      ]),
    ),
  });
  assert.ok(long.tooltip.length < 600);
  assert.match(long.tooltip, /95 more/);
});

test("credentials remain hidden in scalar, list and mapping previews", () => {
  for (const key of [
    "password",
    "API Key",
    "access_token",
    "private-key",
    "authorization",
    "webhook_id",
    "pin",
    "clientSecret",
    "accessCode",
  ]) {
    const item = watchResult({ result: { [key]: "private-value" } });
    assert.doesNotMatch(item.tooltip, /private-value/);
    assert.match(item.tooltip, /\[redacted\]/);
  }
  for (const secret of [
    "Bearer private-value",
    "password=private-value",
    "https://user:private-value@home.test",
    "/camera?auth=private-value",
    "data:text/plain,private-value",
  ]) {
    for (const result of [secret, [secret], { image: secret }])
      assert.doesNotMatch(
        JSON.stringify(watchResult({ result })),
        /private-value/,
      );
  }
});

test("errors and missing results never echo their payload", () => {
  for (const event of [
    null,
    {},
    [],
    { result: NaN },
    { error: "private", result: "private" },
    { template_errors: ["private"], result: { private: "private" } },
  ])
    assert.deepEqual(watchResult(event), {
      description: "Unavailable",
      tooltip: "Unavailable",
    });
});
