import assert from "node:assert/strict";
import test from "node:test";

import { integrationValues } from "../../../../src/editor/configuration/authoring/integration-values.ts";

function suggest(source: string, area = "root") {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const result = integrationValues(text, offset, area);
  return (
    result?.items.map(
      ({ insert }) =>
        text.slice(0, result.start) + insert + text.slice(result.end),
    ) ?? []
  );
}

test("Recorder auto_purge offers YAML booleans in blank, quoted and included values", () => {
  const start = "recorder:\r\n  auto_purge: ";
  for (const prefix of ["⌖", "tr⌖", "'⌖'", '"f⌖"']) {
    assert.deepEqual(
      suggest(start + prefix + " # keep\r\n"),
      ["true", "false"].map((value) => start + value + " # keep\r\n"),
    );
  }
  assert.deepEqual(suggest("auto_purge: 'f⌖", "recorder"), [
    "auto_purge: true",
    "auto_purge: false",
  ]);
});

test("REST commands offer only method options and preserve string quotes", () => {
  for (const [area, prefix] of [
    ["root", "rest_command:\n  porch:\n    "],
    ["rest_command", "porch:\n  "],
    ["rest_command:named", ""],
  ]) {
    const start = prefix + "method: ";
    const methods = suggest(start + "'p⌖'", area);
    assert.ok(methods.includes(start + "'post'"));
    assert.ok(methods.includes(start + "'get'"));
    assert.ok(methods.every((item) => item.startsWith(start + "'")));
  }
});

test("replace the whole scalar at the cursor without consuming comments", () => {
  for (const value of ["f⌖alse", "⌖true", "'tr⌖ue'", '"f⌖alse"']) {
    assert.deepEqual(suggest(`auto_purge: ${value}  # keep\r\n`, "recorder"), [
      "auto_purge: true  # keep\r\n",
      "auto_purge: false  # keep\r\n",
    ]);
  }
  for (const quote of ["", "'", '"']) {
    const source = `method: ${quote}p⌖ost${quote} # keep\nurl: https://example.org`;
    assert.ok(
      suggest(source, "rest_command:named").includes(
        `method: ${quote}put${quote} # keep\nurl: https://example.org`,
      ),
    );
  }
});

test("skip templates, references, nested lookalikes and unsafe suffixes", () => {
  for (const value of [
    "!secret f⌖",
    "&flag f⌖",
    "*flag⌖",
    "⌖# comment",
    "# f⌖",
    "f⌖alse extra",
    "f⌖alse#text",
    "f⌖alse{{ flag }}",
    "'f⌖alse",
    "'f⌖alse\"",
    "'f⌖alse {{ flag }}'",
    '"f⌖alse" extra',
    "'{{ flag }}⌖'",
    "⌖\n    true",
    "|\n    f⌖",
  ]) {
    assert.deepEqual(suggest("recorder:\n  auto_purge: " + value), [], value);
  }
  for (const text of [
    "recorder:\n  db_url: ⌖",
    "recorder:\n  exclude:\n    auto_purge: ⌖",
    "recorder:\n  auto_purge: true\n  auto_purge: ⌖",
    "recorder: !custom\n  auto_purge: ⌖",
    "recorder: |\n  auto_purge: ⌖",
    "unknown:\n  auto_purge: ⌖",
  ])
    assert.deepEqual(suggest(text), [], text);
});

test("platform suggestions are available at the first key of a list item", () => {
  assert.ok(
    suggest("sensor:\n  - platform: sta⌖").includes(
      "sensor:\n  - platform: statistics",
    ),
  );
});

test("input helpers suggest the full unit catalog, keeping symbols YAML-safe", () => {
  const start = "input_number:\n  hallway_lux:\n    unit_of_measurement: ";
  const items = suggest(start + "l⌖x # keep");
  for (const value of [
    "lx",
    '"%"',
    '"°C"',
    '"μg/m³"',
    '"km/h"',
    '"BTU/h"',
    "rpm",
  ])
    assert.ok(items.includes(start + value + " # keep"), value);
  assert.equal(new Set(items).size, items.length);
  assert.ok(
    suggest("unit_of_measurement: ⌖", "input_number:named").includes(
      "unit_of_measurement: lx",
    ),
  );
});

test("units follow the sibling device class, including classes after the cursor", () => {
  const before =
    "template:\n  - sensor:\n      - device_class: illuminance\n        unit_of_measurement: lx\n      - unit_of_measurement: ";
  const after = " # keep\r\n        device_class: temperature";
  assert.deepEqual(
    suggest(before + "'°⌖F'" + after),
    ["K", "°C", "°F"].map((u) => before + "'" + u + "'" + after),
  );
  assert.deepEqual(
    suggest("- device_class: illuminance\n  unit_of_measurement: ⌖", "sensor"),
    ["- device_class: illuminance\n  unit_of_measurement: lx"],
  );
  assert.deepEqual(
    suggest(
      "mqtt:\n  - number:\n      device_class: humidity\n      unit_of_measurement: ⌖",
    ),
    [
      'mqtt:\n  - number:\n      device_class: humidity\n      unit_of_measurement: "%"',
    ],
  );
  assert.ok(
    suggest(
      "device_class: monetary\nunit_of_measurement: ⌖",
      "sensor",
    ).includes("device_class: monetary\nunit_of_measurement: EUR"),
  );
});

test("unit completion skips unitless classes, references and block scalar text", () => {
  for (const text of [
    "device_class: timestamp\nunit_of_measurement: ⌖",
    "unit_of_measurement: !secret ⌖",
    "unit_of_measurement: '{{ value }}⌖'",
    "state: |\n  unit_of_measurement: ⌖",
  ])
    assert.deepEqual(suggest(text, "sensor"), []);
  assert.deepEqual(suggest("binary_sensor:\n  - unit_of_measurement: ⌖"), []);
});
