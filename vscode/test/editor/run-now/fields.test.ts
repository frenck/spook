import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import { answerBoxes, type Box } from "./boxes.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {};
  export const InputBoxValidationSeverity = { Info: 1 };
  export const QuickInputButtons = { Back: { tooltip: "Back" } };
  export class ThemeIcon {}
`);
const { window, QuickInputButtons } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { askFields } = await import("../../../src/editor/run-now/ask-fields.ts");
const { readField, scriptField, startText } =
  await import("../../../src/editor/run-now/fields.ts");
hooks.deregister();

type Raw = Record<string, unknown>;

const registry = targetRegistry({
  entities: [
    { id: "light.hall", integrations: ["hue"] },
    { id: "light.attic", integrations: ["zha"] },
  ],
  devices: [
    { id: "hub_one", name: "Hub", area_id: "hall" },
    { id: "hub_two", name: "Hub", area_id: "attic" },
    { id: "plug", name: "Plug" },
  ],
  areas: [
    { id: "hall", name: "Hall" },
    { id: "attic", name: "Attic" },
  ],
  floors: [],
  labels: [],
});
const lights = [
  { id: "light.hall", name: "Hall light", state: "on" },
  { id: "light.attic", name: "Attic light", state: "off" },
  { id: "switch.pump", name: "Pump", state: "off" },
];

function ask(
  fields: Record<string, Raw>,
  act: (box: Box, index: number) => void,
  home: Raw = {},
) {
  const boxes = answerBoxes(window, act);
  const answer = askFields({
    name: "Good night",
    fields: Object.entries(fields).map(([key, about]) =>
      scriptField(key, about),
    ),
    home: {
      targets: async () => registry,
      entities: async () => lights,
      ...home,
    } as never,
    before: new Map(),
    lost: () => false,
  });
  return { boxes, answer };
}

const labels = (box: Box) => box.items!.map(({ label }) => label);
const enter = (box: Box) => box.enter();

test("each selector that fits gets a list, and sends what was picked", async () => {
  const { boxes, answer } = ask(
    {
      lamp: { required: true, selector: { entity: {} } },
      area: { required: true, selector: { area: null } },
      device: { required: true, selector: { device: {} } },
      mode: {
        required: true,
        selector: {
          select: {
            options: [
              { value: "a", label: "Away" },
              { value: "h", label: "Home" },
            ],
          },
        },
      },
      loud: { required: true, selector: { boolean: {} } },
    },
    (box, index) =>
      box.enter(["Attic light", "Attic", "Plug", "Home", "No"][index]),
  );

  assert.deepEqual(await answer, {
    variables: {
      lamp: "light.attic",
      area: "attic",
      device: "plug",
      mode: "h",
      loud: false,
    },
    lines: [
      "lamp: Attic light (light.attic)",
      "area: Attic",
      "device: Plug",
      "mode: Home (h)",
      "loud: No",
    ],
  });
  assert.ok(boxes.every((box) => box.ignoreFocusOut && !box.open));

  // Two devices with one name can still be told apart.
  assert.deepEqual(
    boxes[2].items!.map(({ label, description }) => [label, description]),
    [
      ["Hub", "hub_one"],
      ["Hub", "hub_two"],
      ["Plug", undefined],
    ],
  );
});

test("an entity field only offers what passes its filter", async () => {
  const filter = { domain: "light", integration: "zha" };
  const field = { required: true, selector: { entity: { filter } } };
  const { boxes, answer } = ask({ lamp: field }, enter);
  assert.deepEqual((await answer)?.variables, { lamp: "light.attic" });
  assert.deepEqual(labels(boxes[0]), ["Attic light"]);

  // The default of the script counts, whatever the filter says.
  const other = ask({ lamp: { ...field, default: "light.hall" } }, enter);
  assert.deepEqual((await other.answer)?.variables, { lamp: "light.hall" });
  assert.deepEqual(labels(other.boxes[0]), ["light.hall", "Attic light"]);
  assert.equal(other.boxes[0].items![0].detail, "Default");

  // An example is only that, and a template is no entity.
  for (const about of [
    { example: "light.hall" },
    { default: "{{ states('light.hall') }}" },
  ]) {
    const { boxes, answer } = ask({ lamp: { ...field, ...about } }, enter);
    await answer;
    assert.deepEqual(labels(boxes[0]), ["Attic light"]);
  }
});

test("nothing that fits is something else than a home that could not be read", async () => {
  const lamp = { required: true, selector: { entity: { domain: "fan" } } };
  const typeIt = (box: Box) => {
    box.type("not an ID");
    box.enter();
    assert.equal(box.open, true);
    assert.equal(
      box.validationMessage,
      "Choose an entity ID or entity registry ID.",
    );
    box.type("fan.attic");
    box.enter();
  };

  const nothing = ask({ lamp }, typeIt);
  assert.deepEqual((await nothing.answer)?.variables, { lamp: "fan.attic" });
  assert.match(nothing.boxes[0].prompt!, /^Nothing in your home fits/);

  const unread = ask({ lamp }, typeIt, {
    entities: async () => Promise.reject(new Error("no")),
  });
  await unread.answer;
  assert.match(unread.boxes[0].prompt!, /^Spook could not read/);

  const old = ask(
    { area: { required: true, selector: { area: {} } } },
    (box) => {
      box.type("attic");
      box.enter();
    },
    { targets: async () => undefined },
  );
  assert.deepEqual((await old.answer)?.variables, { area: "attic" });
  assert.match(old.boxes[0].prompt!, /^Spook could not read/);
});

test("several can be picked, and none of them is empty", async () => {
  const selector = { entity: { multiple: true } };
  const field = { default: ["light.hall", "light.gone"], selector };
  const { boxes, answer } = ask({ lamps: field }, (box) =>
    box.enter("Attic light", "Hall light"),
  );
  assert.deepEqual((await answer)?.variables, {
    lamps: ["light.attic", "light.hall"],
  });
  assert.equal(boxes[0].canSelectMany, true);
  assert.ok(!labels(boxes[0]).includes("Leave Empty"));

  const same = ask({ lamps: field }, enter);
  assert.deepEqual((await same.answer)?.variables, {
    lamps: ["light.gone", "light.hall"],
  });

  const none = ask({ lamps: { selector } }, enter);
  assert.deepEqual(await none.answer, {
    variables: {},
    lines: ["Left empty: lamps"],
  });

  const required = ask({ lamps: { required: true, selector } }, (box) => {
    box.enter();
    assert.equal(box.open, true);
    box.close();
  });
  assert.equal(await required.answer, undefined);
});

test("an optional field can be left empty, and is not sent", async () => {
  const fields = {
    lamp: { selector: { entity: {} } },
    loud: { name: "Loud", default: true, selector: { boolean: {} } },
    text: { selector: { text: {} } },
    color: { selector: { color_rgb: {} } },
  };
  const { boxes, answer } = ask(fields, (box) =>
    box.items ? box.enter("Leave Empty") : box.enter(),
  );
  assert.deepEqual(await answer, {
    variables: {},
    lines: ["Left empty: lamp, Loud, text, color"],
  });
  // Enter without looking picks nothing by itself, but does take a default.
  assert.equal(boxes[0].activeItems![0].label, "Leave Empty");
  assert.equal(boxes[1].activeItems![0].label, "Yes");
  assert.match(boxes[2].prompt!, /Optional$/);
});

test("a required field without a default or example has to be filled in", async () => {
  const { boxes, answer } = ask(
    { who: { name: "Who", required: true, selector: { text: {} } } },
    (box) => {
      assert.equal(box.value, "");
      assert.equal(box.validationMessage, undefined);
      box.enter();
      assert.equal(box.open, true);
      assert.equal(box.validationMessage, "Enter a value.");
      box.type("everyone");
      assert.equal(box.validationMessage, undefined);
      box.enter();
    },
  );
  assert.deepEqual((await answer)?.variables, { who: "everyone" });
  assert.doesNotMatch(boxes[0].prompt!, /Optional/);
});

test("twenty fields, and back to one of them, keep what was typed", async () => {
  const fields = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [
      "field_" + index,
      { required: true, selector: { text: {} } },
    ]),
  );
  let returned = false;
  const { boxes, answer } = ask(fields, (box) => {
    if (!box.value) box.type(box.title.split(" · ")[1]);
    if (box.title.endsWith("20 of 20") && !returned) {
      returned = true;
      box.type("half of it");
      return box.press(QuickInputButtons.Back);
    }
    box.enter();
  });

  const { variables, lines } = (await answer)!;
  assert.equal(lines.length, 20);
  assert.equal(variables.field_18, "field_18");
  assert.equal(variables.field_19, "half of it");
  assert.equal(boxes.length, 22);
  assert.equal(boxes[20].value, "field_18");
  // There is nothing before the first one.
  assert.deepEqual(
    boxes.map(({ buttons }) => buttons.length).slice(0, 3),
    [0, 1, 1],
  );
});

test("a template as default is sent as the text it is, and says so", async () => {
  const start = "{{ states('sensor.hall') }}";
  const { answer } = ask(
    { text: { default: start, selector: { text: {} } } },
    (box) => {
      assert.equal(box.value, start);
      assert.match(
        (box.validationMessage as { message: string }).message,
        /^The script gets this template as text\./,
      );
      box.enter();
    },
  );
  assert.deepEqual((await answer)?.variables, { text: start });

  // Home Assistant would not work it out to a number either.
  const number = ask(
    { level: { default: start, selector: { number: {} } } },
    (box) => {
      box.enter();
      assert.equal(
        box.validationMessage,
        "Enter a number within the allowed range.",
      );
      box.close();
    },
  );
  assert.equal(await number.answer, undefined);
});

test("a field can be named like a word of YAML, or like a part of an object", async () => {
  const fields = Object.fromEntries(
    ["on", "null", "constructor", "__proto__"].map((key) => [
      key,
      { default: "yes", selector: { text: {} } },
    ]),
  );
  const { variables } = (await ask(fields, enter).answer)!;
  assert.deepEqual(Object.entries(variables), [
    ["on", "yes"],
    ["null", "yes"],
    ["constructor", "yes"],
    ["__proto__", "yes"],
  ]);
});

const read = (selector: Raw | undefined, typed: string, more: Raw = {}) => {
  const answer = readField(scriptField("field", { selector, ...more }), typed);
  return "problem" in answer ? answer.problem : answer.given.value;
};

test("checks what was typed before the next field", () => {
  const level = { number: { min: 0, max: 100 } };
  const range = "Enter a number within the allowed range.";
  for (const [typed, value] of [
    ["40", 40],
    [" -0.5e1 ", range],
    ["99.5", 99.5],
    ["101", range],
    ["1,5", range],
    ["0x10", range],
    ["Infinity", range],
    ["ten", range],
  ] as const)
    assert.equal(read(level, typed), value, typed);

  const time = "Enter a time, like 07:30.";
  for (const [typed, value] of [
    ["7:30", "07:30:00"],
    ["23:59:01", "23:59:01"],
    ["24:00", time],
    ["12:60", time],
    ["noon", time],
  ] as const)
    assert.equal(read({ time: {} }, typed), value, typed);
});

test("what has a picker of its own in Home Assistant is typed as YAML", () => {
  assert.deepEqual(read({ color_rgb: {} }, "[255, 0, 10]"), [255, 0, 10]);
  assert.deepEqual(read({ media: {} }, "media_content_id: song"), {
    media_content_id: "song",
  });
  assert.equal(read(undefined, "5"), 5);
  assert.equal(read(undefined, '"5"'), "5");
  for (const wrong of ["[255", "!secret code", "&a [1]", "*a"])
    assert.equal(
      read({ color_rgb: {} }, wrong),
      "Enter valid YAML without tags, anchors or aliases.",
    );
  assert.equal(
    read({ text: { multiple: true } }, "one"),
    "This input expects a list of values.",
  );
  assert.deepEqual(read({ text: { multiple: true } }, "[one, two]"), [
    "one",
    "two",
  ]);
});

test("starts with the default, or else the example, as the box takes it", () => {
  const start = (more: Raw) => startText(scriptField("field", more));
  const text = { text: { multiline: true } };
  assert.equal(start({ default: "a", example: "b", selector: text }), "a");
  assert.equal(start({ example: "b", selector: text }), "b");
  assert.equal(start({ default: 0, selector: { number: {} } }), "0");
  assert.equal(start({ default: false }), "false");
  assert.equal(start({ selector: text }), "");
  // An example of a list is written the way to type it.
  assert.equal(
    start({ example: "[255, 0, 0]", selector: { color_rgb: {} } }),
    "[255, 0, 0]",
  );
  assert.equal(
    start({ default: [255, 0, 0], selector: { color_rgb: {} } }),
    "[255,0,0]",
  );

  // A line break would be lost in a box with one line.
  const lines = { default: "one\ntwo", selector: text };
  assert.equal(start(lines), '"one\\ntwo"');
  assert.equal(read(text, start(lines), lines), "one\ntwo");
});
