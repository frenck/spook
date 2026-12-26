import assert from "node:assert/strict";
import test from "node:test";

import { safeActionExample } from "../../../src/editor/completion/action-example.ts";

test("preserve primitive values and never infer an example from defaults or limits", () => {
  for (const example of [
    0,
    false,
    1.5,
    "off",
    "The garage door has been open for 10 minutes.",
  ])
    assert.equal(safeActionExample("value", { example }), example);
  assert.equal(
    safeActionExample("profile", {
      example: "relax",
      selector: { text: null },
    }),
    "relax",
  );
  assert.equal(
    safeActionExample("enabled", { example: false, selector: { boolean: {} } }),
    false,
  );
  assert.equal(
    safeActionExample("brightness", {
      default: 120,
      selector: { number: { min: 0, max: 255 } },
    }),
    undefined,
  );
});

test("reject sensitive fields and unsafe examples", () => {
  for (const id of [
    "password",
    "code",
    "alarm_code",
    "access_token",
    "PIN",
    "api_key",
    "secret",
    "webhook_id",
    "private_key",
    "auth",
    "otp",
    "session_id",
    "pwd",
  ])
    assert.equal(safeActionExample(id, { example: 1234 }), undefined, id);
  for (const metadata of [
    { sensitive: true },
    { secret: true },
    { name: "API token" },
    { selector: { text: { type: "password" } } },
    { selector: { text: { type: "url" } } },
  ])
    assert.equal(
      safeActionExample("value", { ...metadata, example: "private" }),
      undefined,
    );
  for (const example of [
    undefined,
    null,
    [],
    {},
    NaN,
    Infinity,
    -Infinity,
    2 ** 53,
    "",
    " ",
    "a".repeat(121),
    "a\nb",
    "a\tb",
    "\u202epreview",
    "\u2028text",
    "{{ user }}",
    "{% raw %}",
    "[[[foo]]]",
    "${1:bad}",
    "$(check)",
    "!secret value",
    "!include private.yaml",
    "Bearer abc",
    "https://example.org",
    "//example.org",
    "mailto:user@example.org",
    "Bearer exampletoken",
    "token=private",
    "[255, 100, 100]",
  ])
    assert.equal(
      safeActionExample("value", { example }),
      undefined,
      String(example),
    );
});

test("honor numeric bounds, integer schemas and fractional steps", () => {
  const number = (example: unknown, max: number) => ({
    example,
    selector: { number: { min: 0, max } },
  });
  assert.equal(safeActionExample("brightness", number(255, 255)), 255);
  assert.equal(
    safeActionExample("brightness_pct", number(255, 100)),
    undefined,
  );
  assert.equal(safeActionExample("brightness_pct", number(0, 100)), 0);
  assert.equal(safeActionExample("brightness", number("80", 255)), undefined);
  assert.equal(
    safeActionExample("brightness", number(3.5, 255), {
      type: "integer",
      required: false,
    }),
    undefined,
  );
  assert.equal(
    safeActionExample("brightness", number(10, 255), {
      minimum: 20,
      required: false,
    }),
    undefined,
  );
  const selector = { number: { min: 0.1, step: 0.2 } };
  assert.equal(
    safeActionExample("transition", { selector, example: 0.3 }),
    0.3,
  );
  assert.equal(
    safeActionExample("transition", { selector, example: 0.4 }),
    undefined,
  );
});

test("match actual selector values, schema enums and compatible types only", () => {
  const selector = {
    select: { options: ["auto", { value: "eco", label: "Economy" }] },
  };
  assert.equal(safeActionExample("mode", { selector, example: "eco" }), "eco");
  assert.equal(
    safeActionExample("mode", { selector, example: "Economy" }),
    undefined,
  );
  assert.equal(
    safeActionExample(
      "mode",
      { selector, example: "auto" },
      { required: false, enum: ["eco"] },
    ),
    undefined,
  );
  assert.equal(
    safeActionExample(
      "mode",
      { example: "auto" },
      { required: false, type: "array" },
    ),
    undefined,
  );
  for (const selector of [
    { duration: {} },
    { object: {} },
    { entity: {} },
    { number: {} },
    { boolean: {} },
    { text: { multiple: true } },
    { select: { multiple: true, options: ["auto"] } },
    { constant: { value: false } },
  ])
    assert.equal(
      safeActionExample("mode", { selector, example: "auto" }),
      undefined,
    );
});
