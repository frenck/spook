import assert from "node:assert/strict";
import test from "node:test";
import {
  editsBetween,
  planMerge,
} from "../../../src/editor/drafts/merge-plan.ts";

test("independent changes to nested settings merge at the field level", () => {
  const base = {
    alias: "Room",
    settings: { light: "on", level: 1, old: true },
  };
  const local = {
    ...base,
    settings: { light: "off", level: 1, old: true },
    mode: "single",
  };
  const remote = { ...base, settings: { light: "on", level: 2, "a.b": null } };
  const plan = planMerge(base, local, remote);
  assert.deepEqual(plan.conflicts, []);
  const result = plan.resolve([]);
  assert.deepEqual(result, {
    alias: "Room",
    settings: { light: "off", level: 2, "a.b": null },
    mode: "single",
  });
  assert.deepEqual(editsBetween(local, result), [
    { path: ["settings", "level"], value: 2 },
    { path: ["settings", "old"], value: undefined },
    { path: ["settings", "a.b"], value: null },
  ]);
});

test("distinguish deletion from explicit null, scalar type changes and competing additions", () => {
  const plan = planMerge(
    { values: { a: 1, b: false, c: 2 } },
    { values: { a: null, b: 0, new: { x: 1 } } },
    { values: { b: "0", c: 3, new: { y: 2 } } },
  );
  assert.deepEqual(plan.conflicts, [
    { path: ["values", "a"], base: 1, local: null, remote: undefined },
    { path: ["values", "b"], base: false, local: 0, remote: "0" },
    {
      path: ["values", "new"],
      base: undefined,
      local: { x: 1 },
      remote: { y: 2 },
    },
    { path: ["values", "c"], base: 2, local: undefined, remote: 3 },
  ]);
  assert.throws(() => plan.resolve([]));
  assert.throws(() => plan.resolve(Array(4)));
  assert.deepEqual(plan.resolve(["local", "remote", "local", "local"]), {
    values: { a: null, b: "0", new: { x: 1 } },
  });
  assert.deepEqual(plan.resolve(["remote", "local", "remote", "remote"]), {
    values: { b: 0, c: 3, new: { y: 2 } },
  });
});

test("ordered actions are indivisible and a resolved copy is independent of its inputs", () => {
  const base = { actions: [{ delay: 1 }, { delay: 2 }] };
  const local = { actions: [{ delay: 3 }, { delay: 2 }] };
  const remote = { actions: [{ delay: 1 }, { delay: 4 }] };
  const plan = planMerge(base, local, remote);
  assert.deepEqual(
    plan.conflicts.map((c) => c.path),
    [["actions"]],
  );
  const resolved = plan.resolve(["remote"]);
  assert.deepEqual(editsBetween(local, resolved), [
    { path: ["actions"], value: remote.actions },
  ]);
  (resolved.actions as { delay: number }[])[0].delay = 7;
  assert.equal(remote.actions[0].delay, 1);
  assert.deepEqual(plan.resolve(["local"]), local);
});

test("identical changes, including reordered mapping keys, need no choice", () => {
  const left = { actions: [{ a: 1, b: "hi" }] };
  const right = { actions: [{ b: "hi", a: 1 }] };
  assert.deepEqual(planMerge({ old: true }, left, right).resolve([]), left);
  assert.deepEqual(editsBetween(left, right), []);
});

test("prototype names are ordinary own keys and never traverse inherited properties", () => {
  const source = JSON.parse(
    '{"__proto__":{"custom":true},"constructor":"name","toString":"label"}',
  );
  const result = planMerge({}, {}, source).resolve([]);
  assert.deepEqual(result, source);
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  assert.deepEqual(
    editsBetween({}, result).map((edit) => edit.path),
    [["__proto__"], ["constructor"], ["toString"]],
  );
});

test("merge one-sided variable reorders with unrelated edits in either direction", () => {
  for (const key of ["variables", "trigger_variables"]) {
    const base = { alias: "Old", [key]: { second: "{{ first }}", first: 1 } };
    const reordered = { ...base, [key]: { first: 1, second: "{{ first }}" } };
    const renamed = { ...base, alias: "New" };
    for (const [left, right] of [
      [renamed, reordered],
      [reordered, renamed],
      [reordered, { ...reordered, alias: "New" }],
    ]) {
      const result = planMerge(base, left, right).resolve([]);
      assert.equal(result.alias, "New");
      assert.deepEqual(Object.keys(result[key] as object), ["first", "second"]);
    }
  }
});

test("choose competing variable orders as a unit, including additions", () => {
  const base = { variables: { a: 1, b: 2, c: 3 } };
  const local = { variables: { b: 2, a: 1, c: 3 } };
  for (const remote of [
    { variables: { c: 3, b: 2, a: 1 } },
    { variables: { a: 1, d: 4, b: 2, c: 3 } },
  ]) {
    const plan = planMerge(base, local, remote);
    assert.deepEqual(
      plan.conflicts.map((c) => c.path),
      [["variables"]],
    );
    for (const side of ["local", "remote"] as const) {
      assert.deepEqual(
        Object.keys(plan.resolve([side]).variables as object),
        Object.keys((side === "local" ? local : remote).variables),
      );
    }
  }
  assert.deepEqual(
    planMerge(
      base,
      { variables: { ...base.variables, a: 10 } },
      { variables: { ...base.variables, b: 20 } },
    ).resolve([]),
    { variables: { a: 10, b: 20, c: 3 } },
  );
});

test("notice order changes in nested variable actions inside atomic sequences", () => {
  const config = (variables: object) => ({
    sequence: [{ if: [], then: [{ variables }] }],
  });
  const base = config({ b: "{{ a }}", a: 1 });
  const remote = config({ a: 1, b: "{{ a }}" });
  const result = planMerge(base, { ...base, mode: "single" }, remote).resolve(
    [],
  );
  assert.deepEqual(
    editsBetween(base, result).map((e) => e.path),
    [["sequence"], ["mode"]],
  );
  assert.deepEqual(editsBetween(result, { ...remote, mode: "single" }), []);
  assert.deepEqual(
    planMerge(base, { sequence: [] }, remote).conflicts.map((c) => c.path),
    [["sequence"]],
  );
});

test("conflicting orders of a variable's mapping change which key a template sees first", () => {
  for (const key of ["variables", "trigger_variables"]) {
    const config = (rooms: object) => ({
      [key]: { rooms, first: "{{ rooms | first }}" },
    });
    const base = config({ a: 1, b: 2, c: 3 });
    const local = config({ b: 2, a: 1, c: 3 });
    const remote = config({ c: 3, a: 1, b: 2 });
    const plan = planMerge(base, local, remote);
    const path = [key, "rooms"];
    assert.deepEqual(
      plan.conflicts.map((item) => item.path),
      [path],
    );
    assert.deepEqual(editsBetween(local, plan.resolve(["local"])), []);
    assert.deepEqual(editsBetween(local, plan.resolve(["remote"])), [
      { path, order: ["c", "a", "b"] },
    ]);
    const result = planMerge(base, { ...base, alias: "New" }, remote).resolve(
      [],
    );
    assert.equal(result.alias, "New");
    assert.deepEqual(editsBetween(remote, result), [
      { path: ["alias"], value: "New" },
    ]);
  }
});

test("notice competing variable value orders inside lists and nested branches", () => {
  const branch = (rooms: object) => ({
    sequence: [
      {
        choose: [
          {
            conditions: [],
            sequence: [
              {
                variables: {
                  floors: [rooms],
                  first: "{{ floors[0] | first }}",
                },
              },
            ],
          },
        ],
      },
    ],
  });
  const base = branch({ a: 1, b: 2, c: 3 });
  const local = branch({ c: 3, b: 2, a: 1 });
  const remote = branch({ b: 2, a: 1, c: 3 });
  const plan = planMerge(base, local, remote);
  assert.deepEqual(
    plan.conflicts.map((item) => item.path),
    [["sequence"]],
  );
  assert.deepEqual(editsBetween(local, plan.resolve(["remote"])), [
    { path: ["sequence"], value: remote.sequence },
  ]);
  assert.deepEqual(planMerge(base, remote, remote).conflicts, []);
});
