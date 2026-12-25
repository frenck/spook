import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { requiredInputs } from "../../../src/editor/validation/required-inputs.ts";

function schema(...required: string[]) {
  return {
    properties: Object.fromEntries(
      [...required, "optional"].map((id) => [id, {}]),
    ),
    required,
  };
}

function home(value: unknown) {
  return homeData({ request: async <T>() => ({ schema: value }) as T }, [
    "action.schema",
    "platform.schema",
  ]);
}

async function edit(source: string, value: unknown) {
  const offset = source.indexOf("¦");
  assert.notEqual(offset, -1);
  const text = source.replace("¦", "");
  const [result] = (await requiredInputs(text, offset, home(value))) ?? [];
  if (!result) return;
  const edited =
    text.slice(0, result.start) + result.snippet + text.slice(result.end);
  parse(edited);
  return edited;
}

test("add action data with tab stops, excluding target fields and optional defaults", async () => {
  const text =
    "sequence:\n  - action: input_number.set_value¦\n    target:\n      entity_id: input_number.test # keep";
  assert.equal(
    await edit(text, schema("entity_id", "value")),
    text.replace("¦", "") + "\n    data:\n      value: $1",
  );
});

test("append only missing keys at the existing indentation inside a branch", async () => {
  const text = [
    "actions:",
    "  - if: []",
    "    then:",
    "      - action: notify.send_message",
    "        data:",
    "            title: ¦Hello # keep",
    "      - delay: 1",
    "",
  ].join("\r\n");
  assert.equal(
    await edit(text, schema("title", "message")),
    text
      .replace("¦", "")
      .replace("# keep", "# keep\r\n            message: $1"),
  );
});

test("fill empty action data without replacing the next sibling", async () => {
  for (const tail of [":", ": # keep", ": {}"]) {
    const text =
      "sequence:\n  - action: input_number.set_value¦\n    data" +
      tail +
      "\n    alias: Test";
    const result = await edit(text, schema("value"));
    assert.ok(result);
    assert.deepEqual(parse(result).sequence, [
      {
        action: "input_number.set_value",
        data: { value: "$1" },
        alias: "Test",
      },
    ]);
    if (tail.includes("#")) assert.ok(result.includes("# keep"));
  }
});

test("classic platforms use inline fields and omit both trigger spellings", async () => {
  for (const key of ["trigger", "platform"]) {
    const text = "triggers:\n  - " + key + ": state¦\nconditions: []";
    assert.equal(
      await edit(text, schema("platform", "entity_id")),
      "triggers:\n  - " + key + ": state\n    entity_id: $1\nconditions: []",
    );
  }
  const text = "sequence:\n  - if:\n      - condition: ¦state\n    then: []";
  assert.equal(
    await edit(text, schema("condition", "entity_id", "state")),
    text
      .replace("¦", "")
      .replace("state\n", "state\n        entity_id: $1\n        state: $2\n"),
  );
});

test("integration platforms use options, only including common requirements", async () => {
  const text = "triggers:\n  - trigger: demo.¦event";
  const value = { anyOf: [schema("common", "a"), schema("common", "b")] };
  assert.equal(
    await edit(text, value),
    text.replace("¦", "") + "\n    options:\n      common: $1",
  );
});

test("leave nonempty flow collections, templates, aliases, lookalikes and existing fields alone", async () => {
  for (const text of [
    "sequence: [{action: x.¦y}]",
    "sequence:\n  - action: x.¦y\n    data: {test: true}",
    "sequence:\n  - action: x.¦y\n    data: '{{ values }}'",
    "sequence:\n  - action: x.¦y\n    data_template: {}",
    "sequence:\n  - action: x.¦y\n    data: &args {}",
    "sequence:\n  - action: x.¦y\n    data:\n      value: 1",
    "sequence:\n  - action: x.¦y\n    data: null",
    "sequence:\n  - action: x.¦y\n    data: {}\n    data: {}",
    "variables:\n  - action: x.¦y",
    "use_blueprint: {}\nactions:\n  - action: x.¦y",
    "actions:\n  - action: x.¦y\n    data: [",
  ])
    assert.equal(await edit(text, schema("value")), undefined, text);
});

test("linked packages preserve list columns, CRLF and occupied tagged fields", async () => {
  const text = [
    "automation:",
    "  - alias: Hallway 👻",
    "    triggers:",
    "      - trigger: state",
    "        entity_id: !input sensor",
    "    actions:",
    "      - action: notify.send_message",
    "        data:",
    "          title: !secret title # keep",
    "  - alias: Next",
    "    actions: []",
  ].join("\r\n");
  const [section] = sections(text, undefined);
  const data = home(schema("title", "message"));
  const at = section.text.indexOf("notify.");
  assert.equal(await requiredInputs(section.text, at, data), undefined);
  const [plan] = (await requiredInputs(section.text, at, data, true)) ?? [];
  assert.ok(plan);
  assert.deepEqual(plan.fields, ["message"]);
  assert.equal(
    text.slice(0, section.start + plan.start) +
      plan.snippet +
      text.slice(section.start + plan.end),
    text.replace("# keep", "# keep\r\n          message: $1"),
  );
});

test("linked scripts reject dynamic owners, opaque mappings, keys, and duplicate data", async () => {
  for (const step of [
    "action: !input light.turn_on",
    "service: !secret light.turn_on",
    "action: light.turn_on\n    data: !include fields.yaml",
    "action: light.turn_on\n    data: !input",
    "action: light.turn_on\n    data:\n      !input key: test",
    "action: light.turn_on\n    data: {}\n    data: {}",
    "action: light.turn_on\n    alias: !unknown title",
    "action: light.turn_on\n    data:\n      value: !input sensor",
    "action: light.turn_on\n    data: &args {}",
  ]) {
    const text = "sequence:\n  - " + step;
    assert.equal(
      await requiredInputs(
        text,
        text.indexOf("light."),
        home(schema("value")),
        true,
      ),
      undefined,
      step,
    );
  }
  const text = "triggers:\n  - trigger: !input state";
  assert.equal(
    await requiredInputs(
      text,
      text.indexOf("state"),
      home(schema("entity_id")),
      true,
    ),
    undefined,
  );
});

test("classic options wrappers keep required fields inside options", async () => {
  const trigger = `triggers:
  - platform: state¦
    id: motion
    options: {}
    enabled: true`;
  assert.equal(
    await edit(trigger, schema("platform", "entity_id")),
    trigger.replace("¦", "").replace(" {}", "\n      entity_id: $1"),
  );

  const condition = `conditions:
  - condition: state
    alias: Hall
    options:
      entity_id: ¦light.hall # keep`;
  assert.equal(
    await edit(condition, schema("condition", "entity_id", "state")),
    condition.replace("¦", "") + "\n      state: $1",
  );
});

test("do not mix classic inline fields and options or overwrite opaque options", async () => {
  for (const tail of [
    "options: {}\n    entity_id: light.hall",
    "options: '{{ values }}'",
    "options: {entity_id: light.hall}",
  ]) {
    const text = "conditions:\n  - condition: state¦\n    " + tail;
    assert.equal(await edit(text, schema("state")), undefined, tail);
  }
});

test("legacy dashboard calls fill service_data and preserve existing data spelling", async () => {
  const call = `views:
  - cards:
      - type: button
        hold_action:
          action: call-service
          service: notify.send_message¦`;
  const value = schema("message");
  assert.equal(
    await edit(call, value),
    call.replace("¦", "") +
      "\n          service_data:\n            message: $1",
  );
  for (const key of ["service_data", "data"]) {
    const text = call + "\n          " + key + ":\n            title: Test";
    assert.equal(
      await edit(text, value),
      text.replace("¦", "") + "\n            message: $1",
    );
  }
  assert.equal(
    await edit(
      call + "\n          data: {}\n          service_data: {}",
      value,
    ),
    undefined,
  );
});

test("leave likely typos for replacement and insert only other missing fields", async () => {
  const text = `sequence:
  - action: notify.send_message
    data:
      'messge¦': Hello`;
  const closed = { type: "object", additionalProperties: false };
  assert.equal(
    await edit(text, { ...closed, ...schema("message") }),
    undefined,
  );
  assert.equal(
    await edit(text, { ...closed, ...schema("message", "title") }),
    text.replace("¦", "") + "\n      title: $1",
  );
  assert.equal(
    await edit(text, schema("message")),
    text.replace("¦", "") + "\n      message: $1",
  );
});

function closed(...required: string[]) {
  return {
    ...schema(...required),
    type: "object",
    additionalProperties: false,
  };
}

test("offer distinct closed alternatives with common inputs in each edit", async () => {
  const text = "sequence:\r\n  - action: demo.wait\r\n    data: {}";
  for (const kind of ["oneOf", "anyOf"]) {
    const plans = await requiredInputs(
      text,
      text.indexOf("wait"),
      home({
        [kind]: [closed("room", "duration"), closed("room", "until")],
      }),
    );
    assert.deepEqual(
      plans?.map((p) => p.snippet),
      [
        "\r\n      room: $1\r\n      duration: $2",
        "\r\n      room: $1\r\n      until: $2",
      ],
    );
  }
});

test("narrow by existing keys, preserving comments and skipping satisfied or conflicting alternatives", async () => {
  const value = {
    anyOf: [closed("room", "duration"), closed("room", "until")],
  };
  const text =
    "triggers:\n  - trigger: demo.¦event\n    options:\n      until: noon # keep";
  assert.equal(
    await edit(text, value),
    text.replace("¦", "") + "\n      room: $1",
  );
  for (const key of ["room", "duration", "unknown"])
    assert.equal(await edit(text + "\n      " + key + ": x", value), undefined);
});

test("avoid optional, repeated and unsupported branch choices", async () => {
  const text = "sequence:\n  - action: demo.wait";
  const plans = (branches: unknown[]) =>
    requiredInputs(text, text.length, home({ anyOf: branches }));
  assert.equal(await plans([closed(), closed("until")]), undefined);
  assert.equal(
    await plans([closed("duration"), { ...closed("until"), if: {} }]),
    undefined,
  );
  assert.equal((await plans([closed("until"), closed("until")]))?.length, 1);
});

test("required keys stay strings under Home Assistant YAML resolution", async () => {
  const keys = ["on", "OFF", "Null", "Room", "color.temp", "color-mode", "01"];
  const text = "sequence:\n  - action: demo.set¦";
  const result = await edit(
    text,
    schema(...keys, "bad: key", "$1", "__proto__", "x".repeat(129)),
  );
  assert.ok(result);
  const fields = parse(result, { version: "1.1", mapAsMap: true })
    .get("sequence")[0]
    .get("data");
  assert.deepEqual([...fields.keys()], keys);
  assert.deepEqual(
    [...fields.values()],
    keys.map((_, i) => "$" + (i + 1)),
  );
  assert.equal(
    await edit(result.replace("demo.set", "demo.set¦"), schema(...keys)),
    undefined,
  );
});

test("skip ambiguous template service owners", async () => {
  const text =
    "actions:\n  - action: light.turn_on¦\n    service_template: example";
  assert.equal(await edit(text, schema("brightness")), undefined);
});
