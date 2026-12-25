import assert from "node:assert/strict";
import test from "node:test";

import {
  editsBetween,
  planMerge,
} from "../../../src/editor/drafts/merge-plan.ts";

type Config = Record<string, unknown>;

const paths = (base: Config, local: Config, remote: Config) =>
  planMerge(base, local, remote).conflicts.map(({ path }) => path.join("."));

// Whoever saved first must not matter for what is a conflict.
function expectConflicts(
  base: Config,
  local: Config,
  remote: Config,
  expected: string[],
) {
  assert.deepEqual(paths(base, local, remote).sort(), expected.sort());
  assert.deepEqual(paths(base, remote, local).sort(), expected.sort());
}

test("independent changes to blueprint inputs merge one by one", () => {
  const instance = (input: object) => ({
    alias: "Room",
    use_blueprint: { path: "room.yaml", input },
  });
  const base = instance({ light: "light.one", level: 1, old: true });
  const local = {
    ...instance({ light: "light.two", level: 1, old: true }),
    mode: "single",
  };
  const remote = instance({ light: "light.one", level: 2, "a.b": null });
  const plan = planMerge(base, local, remote);
  assert.deepEqual(plan.conflicts, []);
  const result = plan.resolve([]);
  assert.deepEqual(result, {
    ...instance({ light: "light.two", level: 2, "a.b": null }),
    mode: "single",
  });
  const input = ["use_blueprint", "input"];
  assert.deepEqual(editsBetween(local, result), [
    { path: [...input, "level"], value: 2 },
    { path: [...input, "old"], value: undefined },
    { path: [...input, "a.b"], value: null },
  ]);
});

test("distinguish deletion from explicit null, scalar type changes and competing additions", () => {
  const plan = planMerge(
    { fields: { a: 1, b: false, c: 2 } },
    { fields: { a: null, b: 0, new: { x: 1 } } },
    { fields: { b: "0", c: 3, new: { y: 2 } } },
  );
  assert.deepEqual(plan.conflicts, [
    { path: ["fields", "a"], base: 1, local: null, remote: undefined },
    { path: ["fields", "b"], base: false, local: 0, remote: "0" },
    {
      path: ["fields", "new"],
      base: undefined,
      local: { x: 1 },
      remote: { y: 2 },
    },
    { path: ["fields", "c"], base: 2, local: undefined, remote: 3 },
  ]);
  assert.throws(() => plan.resolve([]));
  assert.throws(() => plan.resolve(Array(4)));
  assert.deepEqual(plan.resolve(["local", "remote", "local", "local"]), {
    fields: { a: null, b: "0", new: { x: 1 } },
  });
  assert.deepEqual(plan.resolve(["remote", "local", "remote", "remote"]), {
    fields: { b: 0, c: 3, new: { y: 2 } },
  });
});

test("lists are never combined, whatever the two sides did to them", () => {
  const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((name) => ({
    action: "light.turn_on",
    target: { entity_id: "light." + name },
  }));
  const base = [a, b, c];
  const edits: [string, object[], object[]][] = [
    ["add at the same spot", [a, b, c, d], [a, b, c, e]],
    ["add at different spots", [d, a, b, c], [a, b, c, e]],
    ["move and edit", [c, a, b], [a, { ...b, enabled: false }, c]],
    ["move and add", [c, a, b], [a, b, c, d]],
    ["delete and edit the same", [a, c], [a, { ...b, enabled: false }, c]],
    ["delete and edit another", [a, c], [a, b, { ...c, enabled: false }]],
    ["delete different ones", [b, c], [a, b]],
    ["move different ones", [b, a, c], [a, c, b]],
  ];
  for (const key of ["triggers", "conditions", "actions", "sequence", "views"])
    for (const [, left, right] of edits)
      expectConflicts({ [key]: base }, { [key]: left }, { [key]: right }, [
        key,
      ]);
});

test("one side that edits a list combines with an edit elsewhere", () => {
  const base = { alias: "Hall", conditions: [], actions: [{ delay: 1 }] };
  const local = { ...base, actions: [{ delay: 1 }, { delay: 2 }] };
  const remote = {
    ...base,
    alias: "Hallway",
    conditions: [{ condition: "sun", after: "sunset" }],
  };
  expectConflicts(base, local, remote, []);
  assert.deepEqual(planMerge(base, local, remote).resolve([]), {
    alias: "Hallway",
    conditions: remote.conditions,
    actions: local.actions,
  });
});

test("one action, trigger or strategy is not mixed from two edits", () => {
  for (const [key, base, left, right] of [
    [
      "actions",
      { action: "light.turn_on", target: { entity_id: "light.a" } },
      { action: "light.turn_off", target: { entity_id: "light.a" } },
      { action: "light.turn_on", target: { entity_id: "light.b" } },
    ],
    [
      "triggers",
      { trigger: "state", entity_id: "light.a", to: "on" },
      { trigger: "state", entity_id: "light.b", to: "on" },
      { trigger: "state", entity_id: "light.a", to: "off" },
    ],
    ["strategy", { type: "a", x: 1 }, { type: "b", x: 1 }, { type: "a", x: 2 }],
  ] as const)
    expectConflicts({ [key]: base }, { [key]: left }, { [key]: right }, [key]);
});

test("the old and the new spelling of a key are the same key", () => {
  const delays = (key: string, ...values: number[]) => ({
    [key]: values.map((delay) => ({ delay })),
  });
  for (const key of ["trigger", "condition", "action"]) {
    const base = delays(key, 1);
    const local = delays(key, 1, 2);
    const remote = delays(key + "s", 1, 3);
    assert.deepEqual(paths(base, local, remote), [key]);
    assert.deepEqual(paths(base, remote, local), [key + "s"]);
    assert.deepEqual(planMerge(base, local, remote).resolve(["remote"]), {
      [key]: remote[key + "s"],
    });

    const respelled = { ...delays(key + "s", 1), alias: "New" };
    assert.deepEqual(planMerge(base, local, respelled).resolve([]), {
      ...local,
      alias: "New",
    });
  }
});

test("an edit of a blueprint input does not follow to another blueprint", () => {
  const instance = (path: string, light: string) => ({
    use_blueprint: { path, input: { light, level: 1 } },
  });
  expectConflicts(
    instance("one.yaml", "light.a"),
    instance("two.yaml", "light.a"),
    instance("one.yaml", "light.b"),
    ["use_blueprint.path", "use_blueprint.input.light"],
  );
});

test("the run mode and its limit belong together", () => {
  const base = { mode: "queued", max: 5 };
  expectConflicts(base, { mode: "single", max: 5 }, { ...base, max: 9 }, [
    "mode",
    "max",
  ]);
});

test("entities of a scene combine one by one, with what is stored about them", () => {
  const base = {
    entities: { "light.a": { state: "on" }, "light.b": { state: "on" } },
    metadata: { "light.a": { entity_only: true }, "light.b": {} },
  };
  const local = {
    ...base,
    entities: { ...base.entities, "light.a": { state: "off" } },
  };
  const other = {
    ...base,
    entities: { ...base.entities, "light.b": { state: "off" } },
  };
  assert.deepEqual(planMerge(base, local, other).resolve([]), {
    entities: { "light.a": { state: "off" }, "light.b": { state: "off" } },
    metadata: base.metadata,
  });

  const gone = {
    entities: { "light.b": { state: "on" } },
    metadata: { "light.b": {} },
  };
  expectConflicts(base, local, gone, ["entities.light.a", "metadata.light.a"]);
  expectConflicts(
    base,
    local,
    { ...base, metadata: { ...base.metadata, "light.a": {} } },
    ["entities.light.a", "metadata.light.a"],
  );
  // One light, two settings. Together they are a light nobody asked for.
  expectConflicts(
    { entities: { "light.a": { state: "on", brightness: 10 } } },
    { entities: { "light.a": { state: "on", brightness: 20 } } },
    { entities: { "light.a": { state: "on", brightness: 10, effect: "x" } } },
    ["entities.light.a"],
  );
});

test("a changed trigger conflicts with an edit that uses what triggered", () => {
  const base = {
    triggers: [{ trigger: "state", entity_id: "light.a", id: "a" }],
    conditions: [],
    actions: [{ delay: 1 }],
  };
  const local = {
    ...base,
    triggers: [{ trigger: "state", entity_id: "light.b", id: "b" }],
  };
  for (const [key, value] of [
    ["conditions", [{ condition: "trigger", id: "a" }]],
    ["actions", [{ event: "{{ trigger.entity_id }}" }]],
    ["actions", [{ if: ["{%if trigger.id == 'a'%}{%endif%}"], then: [] }]],
  ] as const)
    expectConflicts(base, local, { ...base, [key]: value }, ["triggers", key]);
  expectConflicts(
    base,
    local,
    { ...base, actions: [{ action: "automation.trigger" }] },
    [],
  );

  const named = {
    ...base,
    triggers: [{ trigger: "sun", event: "sunset", variables: { room: "a" } }],
  };
  expectConflicts(base, named, { ...base, actions: [{ x: "{{ room }}" }] }, [
    "triggers",
    "actions",
  ]);
});

test("a changed variable or field conflicts with an edit that uses it", () => {
  for (const key of ["variables", "trigger_variables", "fields"]) {
    const base = {
      [key]: { lamp: "a", other: "b" },
      sequence: [{ delay: 1 }],
    };
    const local = { ...base, [key]: { lamp: "c", other: "b" } };
    const using = (text: string) => ({ ...base, sequence: [{ x: text }] });
    expectConflicts(base, local, using("{{ lamp }}"), [
      key + ".lamp",
      "sequence",
    ]);
    for (const text of ["{{ other }}", "{{ lamp_two }}", "a lamp"])
      expectConflicts(base, local, using(text), []);

    // Adding a variable changes the order, but not what the others are.
    const added = { ...base, [key]: { ...(base[key] as object), extra: 1 } };
    expectConflicts(base, added, using("{{ lamp }}"), []);
    const removed = { ...base, [key]: { other: "b" } };
    expectConflicts(base, removed, using("{{ lamp }}"), [
      key === "fields" ? "fields.lamp" : key,
      "sequence",
    ]);
  }
});

test("a variable that uses a variable from the other side is a conflict", () => {
  expectConflicts(
    { variables: { a: 1, b: 2, c: 3 } },
    { variables: { a: 10, b: 2, c: 3 } },
    { variables: { a: 1, b: "{{ a * 2 }}", c: 3 } },
    ["variables.a", "variables.b"],
  );
});

test("a choice also covers the edits that came with it", () => {
  const base = {
    variables: { room: "a", light: "b" },
    actions: [{ x: "{{ room }}" }],
  };
  const local = { ...base, actions: [{ x: "{{ room }}" }, { delay: 1 }] };
  const remote = {
    variables: { place: "a", light: "b" },
    actions: [{ x: "{{ place }}" }],
  };
  expectConflicts(base, local, remote, ["variables", "actions"]);
  const chain = {
    variables: { room: "a", light: "c" },
    actions: [{ x: "{{ light }}" }],
  };
  expectConflicts(base, { ...base, actions: [{ delay: 1 }] }, chain, [
    "variables.light",
    "actions",
  ]);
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
