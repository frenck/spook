import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { expandBlueprint } from "../../../../src/editor/blueprints/preview/expand.ts";

const instance = "use_blueprint: {path: example.yaml}";
const header = "blueprint: {domain: script}\n";

test("substitute typed inputs and defaults, then replace top-level fields", () => {
  const result = expandBlueprint(
    "automation",
    `blueprint:
  domain: automation
  input:
    lamp:
    options:
      input:
        delay: {default: 0}
        run: {default: true}
        extra: {default: null}
        hidden: {visible: false, default: safe}
variables: {old: true}
actions:
  - target: !input lamp
    delay: !input delay
    enabled: !input run
    data: [!input extra, !input hidden, "!input lamp", "{{ 1 + 1 }}"]
`,
    `alias: Bedroom
variables: {new: true}
use_blueprint:
  path: example.yaml
  input:
    lamp: {entity_id: [light.one, light.two]}
    run: false
    hidden: ignored
`,
  );
  assert.ok("text" in result);
  assert.deepEqual(parse(result.text), {
    alias: "Bedroom",
    variables: { new: true },
    actions: [
      {
        target: { entity_id: ["light.one", "light.two"] },
        delay: 0,
        enabled: false,
        data: [null, "safe", "!input lamp", "{{ 1 + 1 }}"],
      },
    ],
  });
});

test("repeat script sequences without emitting anchors", () => {
  const result = expandBlueprint(
    "script",
    `blueprint: {domain: script, input: {steps: {default: [{delay: 1}]}}}
sequence:
  - sequence: !input steps
  - sequence: !input steps`,
    instance,
  );
  assert.ok("text" in result);
  assert.doesNotMatch(result.text, /[&*!]/);
  assert.deepEqual(parse(result.text).sequence, [
    { sequence: [{ delay: 1 }] },
    { sequence: [{ delay: 1 }] },
  ]);
});

test("reject unsafe YAML in either document without quoting its contents", () => {
  for (const fragment of [
    "key: !secret private",
    "key: !include private",
    "key: !env_var private",
    "key: !!str private",
    "key: !custom [private]",
    "key: &private 1",
    "key: *private",
    "<<: {key: private}",
    "key: private\nkey: private",
    "__proto__: private",
    "key: [private",
    "key: .inf",
    "key: 9007199254740992",
    "---\nprivate",
  ]) {
    for (const result of [
      expandBlueprint("script", header + fragment, instance),
      expandBlueprint("script", header, instance + "\n" + fragment),
    ]) {
      assert.ok("problem" in result, fragment);
      assert.doesNotMatch(result.problem, /private/);
    }
  }
});

test("reject misplaced references, mismatched domains and missing inputs", () => {
  const overridden = expandBlueprint(
    "script",
    header + "alias: !input missing",
    instance + "\nalias: Replacement",
  );
  assert.ok("problem" in overridden);
  for (const definition of [
    "blueprint: {domain: automation}",
    "blueprint: {domain: script, input: {required: null}}",
    "blueprint: {domain: script, input: {a: {default: !input b}}}",
    header + "sequence: !input unknown",
    header + "!input key: value",
  ])
    assert.ok("problem" in expandBlueprint("script", definition, instance));
  assert.ok(
    "problem" in expandBlueprint("script", header, instance + "\nx: !input a"),
  );
});

test("bound repeated input expansion and YAML nesting", () => {
  const result = expandBlueprint(
    "script",
    "blueprint: {domain: script, input: {a: null}}\nsequence:\n" +
      "  - !input a\n".repeat(100),
    "use_blueprint: {path: example.yaml, input: {a: " +
      "x".repeat(10000) +
      "}}",
  );
  assert.ok("problem" in result);
  assert.match(result.problem, /too large/);
  const deep = header + "key: " + "[".repeat(80) + "]".repeat(80);
  assert.ok("problem" in expandBlueprint("script", deep, instance));
});

test("preserve quoted state strings and distinguish file and draft scalars", () => {
  const definition = `blueprint:
  domain: automation
  input:
    lamp:
    enabled: {default: yes}
triggers: {from: "off", to: "on"}
variables:
  supplied: !input lamp
  enabled: !input enabled
  values: [y, n, 012, 08, 1e3, 12:34]
`;
  const use = "use_blueprint: {path: example.yaml, input: {lamp: off}}";
  for (const local of [false, true]) {
    const result = expandBlueprint("automation", definition, use, local);
    assert.ok("text" in result);
    assert.deepEqual(parse(result.text, { version: "1.1" }), {
      triggers: { from: "off", to: "on" },
      variables: {
        supplied: local ? false : "off",
        enabled: true,
        values: ["y", "n", 10, "08", "1e3", 754],
      },
    });
  }
});

test("blank required placeholders fail while optional null overrides survive", () => {
  const definition = `blueprint:
  domain: script
  input:
    required:
    optional: {default: fallback}
sequence: [!input required, !input optional]`;
  const use = `use_blueprint:
  path: example.yaml
  input:
    optional: null
    required:`;
  const missing = expandBlueprint("script", definition, use);
  assert.ok("problem" in missing);
  assert.match(missing.problem, /required/);
  const filled = expandBlueprint("script", definition, use + " false");
  assert.ok("text" in filled);
  assert.deepEqual(parse(filled.text), { sequence: [false, null] });
});

test("text of only spaces and line breaks survives the expansion", () => {
  const result = expandBlueprint(
    "script",
    header + 'sequence: []\ndescription: " \\n  \\n"',
    instance,
  );
  assert.ok("text" in result);
  assert.equal(parse(result.text).description, " \n  \n");
});

test("a time without quotes is what Home Assistant makes of it", () => {
  // Only one that starts with a zero stays text. The others count in seconds.
  const result = expandBlueprint(
    "script",
    header + "times: [00:05:00, 05:00, 12:30:00, 1:05]\n",
    instance,
    true,
  );
  assert.ok("text" in result);
  assert.deepEqual(parse(result.text, { version: "1.2" }), {
    times: ["00:05:00", "05:00", 45000, 65],
  });
});
