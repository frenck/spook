import assert from "node:assert/strict";
import test from "node:test";

import { checkCall } from "../../../../src/editor/templates/calls/check.ts";
import { scanCalls } from "../../../../src/editor/templates/calls/scan.ts";
import type { Callable } from "../../../../src/editor/templates/template-functions.ts";

type Parameter = NonNullable<Callable["parameters"]>[number];

function param(
  name: string,
  kind: Parameter["kind"] = "both",
  required = true,
): Parameter {
  return { name, kind, required };
}

function check(
  parameters: Callable["parameters"],
  args: (string | undefined)[],
  kind: Callable["kind"] = "function",
) {
  const helper = { name: "example", kind };
  return checkCall(
    {
      ...helper,
      start: 5,
      end: 12,
      args: args.map((name, i) => ({
        name,
        start: 13 + 10 * i,
        end: 13 + 10 * i + (name?.length ?? 4),
      })),
    },
    { ...helper, parameters },
  );
}

test("only check known signatures and highlight the first excess argument", () => {
  assert.deepEqual(check(null, [undefined, "extra"]), []);
  const problems = check([], [undefined, undefined]);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].code, "template.call.excess");
  assert.equal(problems[0].start, 13);
  assert.equal(problems[0].end, 17);
});

test("collect missing required parameters on the call name", () => {
  const params = [
    param("entity_id"),
    param("optional", "both", false),
    param("flag", "keyword"),
  ];
  const problems = check(params, []);
  assert.equal(problems.length, 1);
  const [{ start, end, code, message }] = problems;
  assert.deepEqual([start, end, code], [5, 12, "template.call.missing"]);
  assert.match(message, /entity_id.*flag/);
  assert.doesNotMatch(message, /optional/);
  assert.deepEqual(check(params, [undefined, "flag"]), []);
  assert.deepEqual(check(params, ["flag", "entity_id"]), []);
  assert.equal(
    check(params, [undefined, undefined, undefined])[0].code,
    "template.call.excess",
  );
});

test("detect repeated names, including parameters supplied positionally", () => {
  for (const first of [undefined, "value"]) {
    const problems = check([param("value"), param("other")], [first, "value"]);
    assert.equal(problems.length, 1);
    const [{ code, start, end }] = problems;
    assert.deepEqual([code, start, end], ["template.call.duplicate", 23, 28]);
  }
  assert.equal(
    check([param("kwargs", "kwargs", false)], ["x", "x"])[0].code,
    "template.call.duplicate",
  );
});

test("handle positional-only arguments independently from variadic keywords", () => {
  const value = param("value", "positional");
  const extra = param("kwargs", "kwargs", false);
  assert.equal(check([value], ["value"])[0].code, "template.call.positional");
  assert.equal(
    check([value, extra], ["value"])[0].code,
    "template.call.missing",
  );
  assert.deepEqual(check([value, extra], [undefined, "value", "other"]), []);
  assert.equal(
    check([param("value"), extra], [undefined, "value"])[0].code,
    "template.call.duplicate",
  );
  assert.equal(check([extra], [undefined])[0].code, "template.call.excess");
});

test("variadic positional arguments leave required keyword arguments unbound", () => {
  const params = [param("args", "args", false), param("flag", "keyword")];
  assert.deepEqual(check(params, [undefined, undefined, "flag"]), []);
  assert.equal(
    check(params, [undefined, undefined])[0].code,
    "template.call.missing",
  );
  assert.equal(
    check(params, ["flag", undefined])[0].code,
    "template.call.positional",
  );
});

test("the first remaining parameter for filters and tests is explicit", () => {
  for (const kind of ["filter", "test"] as const) {
    assert.deepEqual(check([param("name")], [undefined], kind), []);
    assert.equal(
      check([param("name")], [], kind)[0].code,
      "template.call.missing",
    );
    assert.equal(check([], [undefined], kind)[0].code, "template.call.excess");
  }
});

test("offer only a unique available keyword and suppress cascading missing arguments", () => {
  const params = [param("entity_id"), param("rounded", "keyword")];
  const problems = check(params, [undefined, "roudned"]);
  assert.equal(problems.length, 1);
  const [{ code, replacement, start, end }] = problems;
  assert.deepEqual(
    [code, replacement, start, end],
    ["template.call.keyword", "rounded", 23, 30],
  );
  for (const issues of [
    check(params, ["roudned", "rounded"]),
    check(params, [undefined, "entiy_id"]),
    check(params, ["rounde", "roudned"]),
    check(params, ["rounde", "rounde"]),
    check([param("start"), param("stars")], ["star"]),
    check([param("value", "positional")], ["valeu"]),
    check([param("settings", "args", false)], ["setting"]),
  ]) {
    assert.ok(issues.length);
    assert.ok(issues.every((issue) => !issue.replacement));
  }
});

test("apply a correction only to the scanned keyword", () => {
  const source = `{{ states('sensor.roundde', roundde = true) }}`;
  const [call] = scanCalls(source);
  const [problem] = checkCall(call, {
    name: "states",
    kind: "function",
    parameters: [param("entity_id"), param("rounded", "both", false)],
  });
  assert.equal(
    source.slice(0, problem.start) +
      problem.replacement +
      source.slice(problem.end),
    `{{ states('sensor.roundde', rounded = true) }}`,
  );
});
