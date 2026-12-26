import assert from "node:assert/strict";
import test from "node:test";

import { customizeKey } from "../../../../src/editor/configuration/authoring/customize-key.ts";

function position(source: string, area?: string) {
  return customizeKey(source.replace("⌖", ""), source.indexOf("⌖"), area);
}

test("complete a blank or partial first key in a customization mapping", () => {
  const prefix = "homeassistant:\r\n  customize:\r\n    ";
  for (const word of ["", "light.k"]) {
    assert.deepEqual(position(prefix + word + "⌖  # room\r\n"), {
      domain: "customize",
      start: prefix.length,
      end: prefix.length + word.length,
      existing: new Set(),
      colon: false,
    });
  }
});

test("target the whole key inside quotes, retaining siblings and the colon", () => {
  for (const quote of ["", "'", '"']) {
    const prefix = "sensor.temp: {}\n" + quote;
    const source =
      prefix + "light.⌖hall" + quote + " :\n  icon: mdi:lamp\n'fan.desk': {}";
    assert.deepEqual(position(source, "customize"), {
      domain: "customize",
      start: prefix.length,
      end: prefix.length + "light.hall".length,
      existing: new Set(["sensor.temp", "fan.desk"]),
      colon: true,
    });
  }
});

test("domain keys work in package, direct and merged mappings", () => {
  const source =
    "homeassistant:\n  packages:\n    hall:\n      homeassistant:\n        customize_domain:\n          lig⌖";
  for (const [area, lines] of [
    ["root", 0],
    ["homeassistant", 1],
    ["packages", 2],
    ["package", 3],
    ["customize_domain", 5],
  ] as const) {
    const text = source
      .split("\n")
      .slice(lines)
      .map((line) => line.slice(lines * 2))
      .join("\n");
    assert.equal(position(text, area)?.domain, "customize_domain");
  }
});

test("ignore non-key positions, tags, comments, and unrelated scopes", () => {
  for (const source of [
    "light.hall:\n  i⌖",
    "light.hall: 'va⌖lue'",
    "light.hall: |\n  light.⌖",
    "# light.⌖",
    "!secret light.⌖",
    "!custom\nlight.⌖",
    "<<: !include file.yaml\nlight.⌖",
    "{light.h⌖: {}}",
    "light.hall: {} # ⌖",
  ])
    assert.equal(position(source, "customize"), undefined, source);
  for (const area of [
    "customize:named",
    "customize_domain:named",
    "customize_glob",
    "themes",
    "package",
  ])
    assert.equal(position("light.⌖", area), undefined);
  assert.equal(position("script:\n  customize:\n    light.⌖"), undefined);
  assert.equal(
    position("homeassistant:\n  customize_glob:\n    light.⌖"),
    undefined,
  );
});
