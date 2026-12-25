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

test("script launches format whole input expressions in nested automation and script actions", async () => {
  for (const [section, key] of [
    ["actions", "action"],
    ["sequence", "service"],
  ]) {
    const yaml = `# 🌙
${section}:
  - choose:
      - conditions: []
        sequence:
          - ${key}: script.turn_on
            target: {entity_id: script.welcome}
            data:
              variables:
                message: '{{x}}' # keep
                extra: >-
                  {{x}}
                nested: {message: '{{other}}'}
                prose: 'Example: {{x}}'
                mixed: '{{x}} sent {{y}}'
`.replaceAll("\n", "\r\n");
    const calls: string[] = [];
    const result = await formatTemplates(yaml, async (value) => {
      calls.push(value);
      return tidy(value);
    });
    assert.deepEqual(calls, ["{{x}}"]);
    assert.equal(
      result,
      yaml
        .replace("message: '{{x}}'", "message: '{{ x }}'")
        .replace("  {{x}}\r\n", "  {{ x }}\r\n"),
    );
    assert.equal(await formatTemplates(result, tidy), result);
  }
});

test("launch inputs require a literal action and complete selected scalar", async () => {
  const yaml = `actions:
  - action: script.turn_on
    data: {variables: {message: "{{x}}", answer: "{{x}}"}}`;
  const start = yaml.indexOf('"');
  const end = start + 7;
  assert.equal(
    await formatTemplates(yaml, tidy, { start, end }),
    yaml.replace("{{x}}", "{{ x }}"),
  );
  const sent: string[] = [];
  const format = async (value: string) => {
    sent.push(value);
    return tidy(value);
  };
  assert.equal(
    await formatTemplates(yaml, format, { start: start + 1, end }),
    yaml,
  );
  for (const sample of [
    yaml.replace("script.turn_on", "notify.send_message"),
    yaml.replace("script.turn_on", "script.welcome"),
    yaml.replace("script.turn_on", "'{{ action_name }}'"),
    yaml.replace(
      "script.turn_on",
      "script.turn_on\n    service: script.turn_on",
    ),
    yaml.replace("script.turn_on", "script.turn_on\n    data_template: {}"),
    yaml.replace("variables:", "variables: &inputs"),
    yaml.replace("actions:", "triggers:"),
    "actions:\n  - action: demo.test\n    data:\n      payload:\n        " +
      yaml.replaceAll("\n", "\n        "),
  ])
    assert.equal(await formatTemplates(sample, format), sample);
  assert.deepEqual(sent, []);
});

test("managed dashboards send only complete Markdown expressions", async () => {
  const yaml = `views:
  - cards:
      - type: markdown
        content: '{{x}}'
      - type: markdown
        content: '{{x}} is the value'
      - type: markdown
        content: '{{price} private note {{unit}}'
      - type: custom:example
        content: '{{secret}}'
variables:
  ignored: '{{secret}}'
`;
  const sent: string[] = [];
  const format = async (value: string) => {
    sent.push(value);
    return tidy(value);
  };
  assert.equal(await formatTemplates(yaml, format), yaml);
  assert.equal(
    await formatTemplates(yaml, format, undefined, true),
    yaml.replace("{{x}}", "{{ x }}"),
  );
  assert.deepEqual(sent, ["{{x}}"]);
});

test("skip oversized folded blocks before examining indentation", async () => {
  const text = "variables:\n  value: >-\n" + " ".repeat(16000) + "{{x}}\n";
  let calls = 0;
  assert.equal(
    await formatTemplates(text, async (value) => {
      calls++;
      return tidy(value);
    }),
    text,
  );
  assert.equal(calls, 0);
});
