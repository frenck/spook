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
