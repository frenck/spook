import assert from "node:assert/strict";
import test from "node:test";

import {
  checkTemplates,
  MAX_TEMPLATE_TEXT_LENGTH,
} from "../../../src/editor/templates/template-check.ts";

const text = "alias: 👻\r\nmessage: >-\r\n  {{ states('sensor.room') }}";
const from = text.indexOf("sensor.room");
const issue = {
  from,
  to: from + "sensor.room".length,
  severity: "warning",
  kind: "unknown_entity",
  key: "unknown_entity_renamed",
  placeholders: { entity_id: "sensor.room", did_you_mean: "sensor.room_2" },
};

function reply(result: unknown) {
  return {
    async request<T>() {
      return result as T;
    },
  };
}

test("send the exact YAML and use Spook's UTF-16 offsets and English message", async () => {
  for (const kind of ["automation", "script", "dashboard"] as const) {
    const findings = await checkTemplates(
      {
        async request<T>(type: string, fields?: Record<string, unknown>) {
          assert.equal(type, "spook/template/check");
          assert.deepEqual(fields, { text, mode: "yaml", context: { kind } });
          return { findings: [issue] } as T;
        },
      },
      text,
      kind,
    );
    assert.deepEqual(findings, [
      {
        start: from,
        end: issue.to,
        severity: "warning",
        message: "sensor.room does not exist. Did you mean sensor.room_2?",
        missing: { finds: "entity", id: "sensor.room" },
      },
    ]);
    assert.equal(text.slice(findings[0].start, findings[0].end), "sensor.room");
  }
});

test("unavailable or invalid checks cannot be mistaken for clean results", async () => {
  for (const result of [
    null,
    {},
    { findings: {} },
    ...[
      null,
      { ...issue, from: -1 },
      { ...issue, to: from - 1 },
      { ...issue, to: text.length + 1 },
      { ...issue, from: 1.5 },
      { ...issue, key: "constructor" },
      { ...issue, severity: "unknown" },
      { ...issue, placeholders: { entity_id: "test" } },
    ].map((item) => ({ findings: [item] })),
  ])
    await assert.rejects(
      checkTemplates(reply(result), text, "script"),
      /invalid/,
    );
  const offline = {
    async request(): Promise<never> {
      throw new Error("offline");
    },
  };
  await assert.rejects(checkTemplates(offline, text, "script"), /offline/);
  assert.deepEqual(await checkTemplates(offline, "alias: none", "script"), []);
  assert.deepEqual(
    await checkTemplates(reply({ findings: [] }), text, "script"),
    [],
  );
});

test("the input limit counts Python characters, including non-BMP text", async () => {
  const yaml = "{% if true %}" + "👻".repeat(MAX_TEMPLATE_TEXT_LENGTH - 13);
  const client = reply({ findings: [] });
  assert.deepEqual(await checkTemplates(client, yaml, "script"), []);
  await assert.rejects(checkTemplates(client, yaml + "a", "script"), /100,000/);
});

test("a confirmed rename is marked renamed and keeps UTF-16 offsets", async () => {
  const yaml = "alias: 👻\nmessage: \"{{ states('sensor.old') }}\"";
  const start = yaml.indexOf("sensor.old");
  const end = start + "sensor.old".length;
  const renamed = {
    from: start,
    to: end,
    severity: "warning",
    kind: "unknown_entity",
    key: "unknown_entity_renamed_to",
    placeholders: {
      entity_id: "sensor.old",
      renamed_to: "sensor.new",
      renamed_on: "2026-12-01",
    },
  };

  const findings = await checkTemplates(
    reply({ findings: [renamed] }),
    yaml,
    "script",
  );
  assert.deepEqual(findings, [
    {
      renamed: true,
      start,
      end,
      severity: "warning",
      message:
        "sensor.old does not exist anymore. It was renamed to sensor.new on 2026-12-01.",
      missing: { finds: "entity", id: "sensor.old" },
    },
  ]);
  assert.equal(yaml.slice(findings[0].start, findings[0].end), "sensor.old");
});

test("a did you mean suggestion is never a confirmed rename", async () => {
  const findings = await checkTemplates(
    reply({ findings: [issue] }),
    text,
    "script",
  );

  assert.equal(findings.length, 1);
  assert.equal(findings[0].renamed, undefined);
  assert.equal(
    findings[0].message,
    "sensor.room does not exist. Did you mean sensor.room_2?",
  );
});

test("only valid state suggestions retain structured replacement evidence", async () => {
  const yaml =
    "alias: 👻\nmessage: \"{{ is_state('input_boolean.ghost', 'On') }}\"";
  const start = yaml.indexOf("On");
  const placeholders = {
    entity_id: "input_boolean.ghost",
    state: "On",
    suggestion: "on",
  };
  const problem = {
    from: start,
    to: start + 2,
    severity: "warning",
    kind: "unknown_state",
    key: "unknown_state_suggestion",
    placeholders,
  };
  const [finding, ...others] = await checkTemplates(
    reply({
      findings: [
        problem,
        { ...problem, key: "unknown_state" },
        { ...problem, key: "unknown_state_always_a_number" },
        ...[
          { entity_id: "ghost" },
          { entity_id: "{{ lamp }}" },
          { state: "" },
          { suggestion: "On" },
          { suggestion: "off\non" },
          { suggestion: "   " },
        ].map((values) => ({
          ...problem,
          placeholders: { ...placeholders, ...values },
        })),
      ],
    }),
    yaml,
    "automation",
  );
  assert.deepEqual(finding, {
    start,
    end: start + 2,
    severity: "warning",
    message: "input_boolean.ghost is never On. Did you mean on?",
    stateFix: { entity: "input_boolean.ghost", state: "On", suggestion: "on" },
    missing: {
      finds: "state",
      id: "input_boolean.ghost:On",
      written: ["input_boolean.ghost", "On"],
    },
  });
  for (const other of others) assert.ok(!("stateFix" in other));
  await assert.rejects(
    checkTemplates(
      reply({
        findings: [
          { ...problem, placeholders: { ...placeholders, suggestion: 1 } },
        ],
      }),
      yaml,
      "automation",
    ),
    /invalid/,
  );
});

// The words of a finding live in the integration. A new one there has to be
// weighed here: is it in Spook's panel too, and does it mean the same?
test("only a finding that Spook's panel has too says what is missing", async () => {
  const named = async (key: string, placeholders: object) => {
    const [found] = await checkTemplates(
      reply({ findings: [{ ...issue, key, placeholders }] }),
      text,
      "automation",
    );
    return found.missing;
  };
  assert.deepEqual(await named("unknown_action", { action: "light.blink" }), {
    finds: "action",
    id: "light.blink",
  });
  assert.deepEqual(await named("unknown_area", { value: "attic" }), {
    finds: "area",
    id: "attic",
  });
  assert.deepEqual(
    await named("unknown_attribute", {
      entity_id: "light.hall",
      attribute: "glow",
    }),
    {
      finds: "attribute",
      id: "light.hall:glow",
      written: ["light.hall", "glow"],
    },
  );
  assert.equal(await named("never_true", {}), undefined);
});
