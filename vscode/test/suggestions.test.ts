import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { completionPosition } from "../src/automations/action-position.ts";
import { homeData } from "../src/automations/home-data.ts";
import { describe, suggestions } from "../src/automations/suggestions.ts";

const services = {
  custom: {
    set_mode: {
      target: { entity: [{ domain: ["sensor"] }] },
      fields: {
        mode: {
          required: true,
          selector: {
            select: { options: ["off", "true", "1", "night's mode"] },
          },
        },
        notify: { selector: { boolean: {} } },
      },
    },
  },
};
const states = [
  {
    entity_id: "sensor.room",
    state: "12",
    attributes: { friendly_name: "Hallway", unit_of_measurement: "lx" },
  },
  { entity_id: "switch.room", state: "off" },
];
const step = "actions:\n  - action: custom.set_mode\n    ";
function context(line: string) {
  const draft = step + line;
  const result = completionPosition(draft.replace("|", ""), draft.indexOf("|"));
  assert.ok(result);
  return result;
}

test("target, state hover and required fields share only the current connection's requests", async () => {
  const requests: string[] = [];
  const data = homeData({
    async request<T>(type: string) {
      requests.push(type);
      return (type === "get_services" ? services : states) as T;
    },
  });
  const entity = context("target:\n      entity_id: |");
  const [targets, fields, hover] = await Promise.all([
    suggestions(data, entity, ""),
    suggestions(data, context("data:\n      |"), ""),
    describe(data, entity, "sensor.room"),
  ]);
  assert.deepEqual(
    targets.map((item) => item.label),
    ["sensor.room"],
  );
  assert.equal(hover?.detail, "Hallway · 12 lx");
  assert.equal(fields[0].insertText, "mode: ");
  assert.equal(fields[0].required, true);
  assert.deepEqual(requests, ["get_services", "get_states"]);
  const other = homeData({
    async request<T>() {
      return [] as T;
    },
  });
  assert.deepEqual(await suggestions(other, entity, ""), []);
});

test("inserting an option preserves strings and booleans in YAML", async () => {
  const data = homeData({
    async request<T>() {
      return services as T;
    },
  });
  for (const quote of ["", "'", '"']) {
    const span = context(`data:\n      mode: ${quote}|${quote}`);
    const choices = await suggestions(data, span, quote);
    assert.deepEqual(
      choices.map((choice) => parse(quote + choice.insertText + quote)),
      ["off", "true", "1", "night's mode"],
    );
  }
  const choices = await suggestions(
    data,
    context("data:\n      notify: |"),
    "",
  );
  assert.deepEqual(
    choices.map((choice) => parse(choice.insertText!)),
    [true, false],
  );
});

test("a failed request can be retried immediately", async () => {
  let failed = false;
  const data = homeData({
    async request<T>() {
      if (!failed) {
        failed = true;
        throw new Error("offline");
      }
      return services as T;
    },
  });
  await assert.rejects(data.actions(), /offline/);
  assert.equal((await data.actions()).actions[0].id, "custom.set_mode");
});

test("offer a follow-up only for supported selectors and keep typed values unquoted", async () => {
  const data = homeData({
    async request<T>() {
      return services as T;
    },
  });
  const fields = await suggestions(data, context("data:\n      |"), "");
  assert.ok(fields.find((field) => field.label === "notify")?.suggestValues);
  const choices = await suggestions(
    data,
    context('data:\n      notify: "|"'),
    '"',
  );
  assert.ok(choices.every((choice) => choice.replaceQuotes));
});
