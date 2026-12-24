import assert from "node:assert/strict";
import test from "node:test";
import { editor } from "./window.ts";

const unknown = {
  from: 11,
  to: 23,
  severity: "warning",
  key: "unknown_entity",
  placeholders: { entity_id: "light.nobody" },
};

test("a scratch has the checks of a template, and knows its sample values", async (t) => {
  const h = editor(t);
  h.replies["spook/template/check"] = { findings: [unknown] };
  await h.run("openScratchpad");
  await h.send({ action: "samples", text: "trigger: 1" });
  await h.write(h.active, "{{ states('light.nobody') }}");
  await h.pass(750);
  assert.deepEqual(h.requests.at(-1), [
    "spook/template/check",
    {
      mode: "jinja2",
      text: "{{ states('light.nobody') }}",
      context: { kind: "tools", variables: ["trigger"] },
    },
  ]);
  const [problem] = h.problems.get(String(h.active.uri))!;
  assert.equal(problem.message, "light.nobody does not exist.");
  assert.deepEqual({ ...problem.range }, { start: 11, end: 23 });

  // What one home does not have, the other one may.
  h.replies["spook/template/check"] = { findings: [] };
  await h.connect(h.makeRemote("Cabin"));
  assert.equal(h.problems.size, 0);
});

test("formatting a scratch is formatting one template", async (t) => {
  const h = editor(t);
  h.replies["spook/template/format"] = {
    formatted: "{{ 1 }}",
    changed: true,
    error: null,
  };
  await h.run("openScratchpad");
  await h.write(h.active, "{{1}}");
  assert.equal(await h.format(h.active), "{{ 1 }}");
  await h.connect(undefined);
  assert.equal(await h.format(h.active), undefined);
});
