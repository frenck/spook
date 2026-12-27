import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../../src/editor/configuration/sections.ts";
import { callProblems } from "../../../../src/editor/templates/calls/problems.ts";
import { functionCatalog } from "../../../../src/editor/templates/template-functions.ts";

const states = {
  name: "states",
  kind: "function",
  parameters: [
    { name: "entity_id", kind: "both", required: true },
    { name: "rounded", kind: "both", required: false },
  ],
};
const data = { functions: async () => functionCatalog([states]) };

for (const scalar of [
  `'{{ states(''sensor.roundde'', roundde = true) }}'`,
  String.raw`"{{ states(\"sensor.roundde\", roundde = true) }}"`,
]) {
  test(`correct only the keyword in a linked script with escaped quotes: ${scalar}`, async () => {
    const source = `# Scripts
report:
  sequence:
    - variables:
        reading: ${scalar}
`;
    const problems = await callProblems(
      sections(source, "script"),
      data,
      () => false,
    );
    assert.equal(problems.length, 1);
    const [{ code, start, end, replacement }] = problems;
    assert.equal(code, "template.call.keyword");
    assert.equal(replacement, "rounded");
    assert.equal(
      source.slice(0, start) + replacement + source.slice(end),
      source.replace("roundde =", "rounded ="),
    );
  });
}

test("locate a missing argument after folded CRLF lines and emoji", async () => {
  const source = [
    "- alias: Report",
    "  actions:",
    "    - variables:",
    "        reading: >-",
    "          👻",
    "          {{ states() }}",
    "",
  ].join("\r\n");
  const problems = await callProblems(
    sections(source, "automation"),
    data,
    () => false,
  );
  assert.equal(problems.length, 1);
  const [{ code, start, end, message }] = problems;
  assert.equal(code, "template.call.missing");
  assert.match(message, /entity_id/);
  assert.equal(source.slice(start, end), "states");
});

test("a local variable shadows the function only after its declaration", async () => {
  const source = `sequence:
  - variables:
      before: "{{ states() }}"
  - variables:
      states: local
  - variables:
      after: "{{ states() }}"
`;
  const problems = await callProblems(
    sections(source, "script"),
    data,
    () => false,
  );
  assert.equal(problems.length, 1);
  assert.equal(problems[0].start, source.indexOf("states"));
});

const script = sections(
  'sequence:\n  - variables:\n      reading: "{{ states() }}"\n',
  "script",
);

test("discard results when the document becomes stale during lookup", async () => {
  let stale = false;
  const problems = await callProblems(
    script,
    {
      async functions() {
        stale = true;
        return data.functions();
      },
    },
    () => stale,
  );
  assert.equal(stale, true);
  assert.deepEqual(problems, []);
});

test("skip unavailable catalogs and signatures with missing fields", async () => {
  for (const functions of [
    async () => Promise.reject(new Error("offline")),
    async () => functionCatalog([{ name: "states", kind: "function" }]),
    async () =>
      functionCatalog([{ ...states, parameters: [{ name: "entity_id" }] }]),
  ]) {
    assert.deepEqual(
      await callProblems(script, { functions }, () => false),
      [],
    );
  }
});

test("a valid call before a problem does not hide branch-local shadowing", async () => {
  const source = `sequence:
  - if: "{{ true }}"
    then:
      - variables:
          states: local
      - variables:
          hidden: "{{ states('light.test') }} {{ states() }}"
    else:
      - variables:
          visible: "{{ states('light.test') }} {{ states() }}"
  - variables:
      final: "{{ states() }} {{ states() }}"
`;
  const problems = await callProblems(
    sections(source, "script"),
    data,
    () => false,
  );
  assert.deepEqual(
    problems.map(({ start }) => start),
    [...source.matchAll(/states\(\)/g)].slice(1).map((match) => match.index),
  );
});
