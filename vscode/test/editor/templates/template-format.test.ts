import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { formatTemplates } from "../../../src/editor/templates/template-format.ts";

const tidy = async (value: string) => value.replaceAll("{{x}}", "{{ x }}");

test("format only decoded templates and preserve surrounding syntax", async () => {
  const yaml = `# 🌙
actions:
  - choose:
      - conditions:
          - condition: template
            value_template: '{{x}}'
        sequence:
          - action: light.turn_on
            data:
              brightness_pct: "{{x}}" # keep
              transition: >- # label
                {{x}}
              example: "unchanged"
`.replaceAll("\n", "\r\n");
  const calls: string[] = [];
  const result = await formatTemplates(yaml, async (value) => {
    calls.push(value);
    return tidy(value);
  });
  assert.deepEqual(calls, ["{{x}}"]);
  assert.equal(result, yaml.replaceAll("{{x}}", "{{ x }}"));
  assert.equal(await formatTemplates(result, tidy), result);
});

test("re-escape embedded quotes and preserve literal trailing newlines", async () => {
  const yaml = `sequence:
  - wait_template: '{{x}}'
  - wait_template: "{{x}}"
  - wait_template: |
      {{x}}
`;
  const formatted = "{{ 'quoted' ~ \"value\" }}";
  const output = await formatTemplates(yaml, async (value) =>
    value.replace("{{x}}", formatted),
  );
  assert.deepEqual(
    parse(output).sequence.map(
      (step: { wait_template: string }) => step.wait_template,
    ),
    [formatted, formatted, formatted + "\n"],
  );
  assert.ok(output.includes("''quoted''"));
});

test("range formatting edits only whole selected values", async () => {
  const yaml = "variables:\n  a: '{{x}}'\n  b: '{{x}}'\n";
  const start = yaml.indexOf("'");
  const end = start + 7;
  assert.equal(
    await formatTemplates(yaml, tidy, { start, end }),
    yaml.replace("{{x}}", "{{ x }}"),
  );
  assert.equal(
    await formatTemplates(yaml, tidy, { start: start + 1, end }),
    yaml,
  );
});

test("never send invalid YAML, comments, examples, dashboard code or ambiguous folds", async () => {
  const sent: string[] = [];
  for (const yaml of [
    "description: '{{x}}' # {{x}}",
    "views:\n  - cards:\n      - type: custom:example\n        value_template: '{{x}}'",
    "sequence:\n  - variables:\n      x: &x '{{x}}'\n      y: *x",
    "variables:\n  a: '{{x}}'\n  a: '{{x}}'",
    "variables:\n  a: >-\n    {{x}}\n    {{y}}",
    "variables:\n  a: !secret abc",
    "actions:\n  - alias: '{{x}}'",
  ])
    assert.equal(
      await formatTemplates(yaml, async (value) => {
        sent.push(value);
        return value;
      }),
      yaml,
    );
  assert.deepEqual(sent, []);
});

test("leave edits alone on errors or failed embedding checks", async () => {
  const yaml = "variables:\n  x: >-\n    {{x}}\n";
  assert.equal(
    await formatTemplates(yaml, async () => {
      throw Error("offline");
    }),
    yaml,
  );
  assert.equal(await formatTemplates(yaml, async () => "{{ x }}\n"), yaml);
});

test("bound the number of unique requests", async () => {
  const yaml =
    "variables:\n" +
    Array.from({ length: 50 }, (_, i) => `  x${i}: '{{${i}}}'`).join("\n");
  let calls = 0;
  await formatTemplates(yaml, async () => {
    calls++;
    return undefined;
  });
  assert.equal(calls, 12);
});
