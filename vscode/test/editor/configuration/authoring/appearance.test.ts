import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { appearance } from "../../../../src/editor/configuration/authoring/appearance.ts";

function parse(text: string) {
  return parseDocument(text, { stringKeys: true, logLevel: "error" });
}

function analyze(text: string, path: string[], domain = path.at(-1) ?? "") {
  return appearance({ domain, text, node: parse(text).getIn(path, true) });
}

function messages(result: ReturnType<typeof appearance>, text: string) {
  return result.issues.map((issue) => [
    text.slice(issue.start, issue.end),
    issue.message,
  ]);
}

test("theme names, explanations and suggestions use file offsets", () => {
  const text = `frontend:
  themes:
    midnight:
      primary-color: "#123456"
      modes:
        dark:
          card-background-color: black

    sunrise:
      accent-color: orange
`;
  const result = analyze(text, ["frontend", "themes"]);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.symbols.map((symbol) => [
      symbol.label,
      text.slice(symbol.start, symbol.start + symbol.label.length),
    ]),
    [
      ["midnight", "midnight"],
      ["sunrise", "sunrise"],
    ],
  );
  assert.deepEqual(
    result.fields.map((field) => text.slice(field.start, field.end)),
    ["primary-color", "modes", "dark", "card-background-color", "accent-color"],
  );

  const keys = (offset: number) =>
    result.suggestions(offset).map((entry) => entry.key);
  // On the blank line, at the level of the theme variables of midnight.
  const blank = text.indexOf("\n\n") + 1;
  const withSpaces = text.slice(0, blank) + "      " + text.slice(blank);
  const spaced = analyze(withSpaces, ["frontend", "themes"]);
  const inTheme = spaced.suggestions(blank + 6).map((entry) => entry.key);
  assert.ok(inTheme.includes("accent-color"));
  assert.ok(!inTheme.includes("primary-color") && !inTheme.includes("modes"));

  const modes = text.indexOf("dark:");
  assert.deepEqual(keys(modes), ["light"]);
  assert.ok(
    keys(text.indexOf("card-background-color")).includes("primary-color"),
  );
  assert.deepEqual(keys(text.indexOf("midnight")), []);
  assert.deepEqual(keys(0), []);
});

test("theme mistakes", () => {
  const text = `themes:
  broken: red
  odd:
    --primary-color: red
    accent-color:
    modes:
      dusk: {}
`;
  assert.deepEqual(messages(analyze(text, ["themes"]), text), [
    ["red", "A theme takes a mapping of variables to their values."],
    [
      "--primary-color",
      "Leave out the leading --: Home Assistant adds it, so this becomes ----primary-color.",
    ],
    ["accent-color", "accent-color takes a single value, like a color."],
    ["modes", "modes needs light, dark or both."],
    ["dusk", "Only light and dark go under modes."],
  ]);
});

test("a theme from include_dir_named is the body of one theme", () => {
  const text = `primary-color: red
modes:
  light:
    accent-color: blue
`;
  const result = appearance({
    domain: "themes",
    text,
    node: parse(text).contents,
    named: "ocean",
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.symbols.map((symbol) => symbol.label),
    ["ocean"],
  );
  assert.ok(
    !result
      .suggestions(text.length)
      .some((entry) => entry.key === "primary-color"),
  );
  assert.deepEqual(
    result.suggestions(text.indexOf("light")).map((entry) => entry.key),
    ["dark"],
  );
});

test("customize names entities with their friendly name and checks attributes", () => {
  const text = `homeassistant:
  customize:
    light.kitchen:
      friendly_name: Kitchen
      assumed_state: maybe
    Kitchen Light:
      icon: mdi:lamp
    switch.plug: off
    switch.lamp:
      friendly_name: { of: Lamp }
`;
  const result = analyze(text, ["homeassistant", "customize"]);
  assert.deepEqual(
    result.symbols.map((symbol) => [symbol.label, symbol.detail]),
    [
      ["light.kitchen", "Kitchen"],
      ["Kitchen Light", undefined],
      ["switch.plug", undefined],
      ["switch.lamp", undefined],
    ],
  );
  assert.deepEqual(messages(result, text), [
    ["maybe", "assumed_state takes true or false."],
    [
      "Kitchen Light",
      "Kitchen Light is not a valid entity ID. Use customize_domain for a whole domain, or customize_glob for a pattern.",
    ],
    ["off", "Customization takes a mapping of attributes to their values."],
    ["{ of: Lamp }", "friendly_name takes a name."],
  ]);
  assert.deepEqual(
    result.fields.map((field) => field.label),
    ["friendly_name", "assumed_state", "icon", "friendly_name"],
  );

  const keys = result
    .suggestions(text.indexOf("friendly_name"))
    .map((entry) => entry.key);
  assert.ok(keys.includes("icon") && keys.includes("device_class"));
  assert.ok(!keys.includes("friendly_name") && !keys.includes("assumed_state"));
});

test("customize_domain wants domains, customize_glob takes any pattern", () => {
  const text = `customize_domain:
  light.kitchen:
    assumed_state: yes
  cover:
    assumed_state: true
customize_glob:
  "light.kitchen_*":
    icon: mdi:lamp
`;
  assert.deepEqual(messages(analyze(text, ["customize_domain"]), text), [
    [
      "light.kitchen",
      "light.kitchen is not a domain. customize_domain matches whole domains, like light. Use customize for one entity.",
    ],
  ]);
  const glob = analyze(text, ["customize_glob"]);
  assert.deepEqual(glob.issues, []);
  assert.deepEqual(
    glob.symbols.map((symbol) => symbol.label),
    ["light.kitchen_*"],
  );
});

test("a whole section that is not a mapping is reported", () => {
  const text = "customize: [light.kitchen]\n";
  assert.deepEqual(messages(analyze(text, ["customize"]), text), [
    [
      "[light.kitchen]",
      "customize takes a mapping of what to customize to its attributes.",
    ],
  ]);
  assert.deepEqual(analyze("themes:\n", ["themes"]).issues, []);
});

test("an alias as the name of a theme shows the way it is written", () => {
  const text = `frontend:
  themes:
    Light:
      primary-color: &sky skyblue
    *sky :
      primary-color: blue
`;
  assert.deepEqual(
    analyze(text, ["frontend", "themes"]).symbols.map(({ label }) => label),
    ["Light", "*sky"],
  );
});
