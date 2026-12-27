import assert from "node:assert/strict";
import test from "node:test";

import {
  configurationKey,
  configurationSuggestions,
} from "../../../../src/editor/configuration/authoring/configuration-key.ts";
import { documentationUrl } from "../../../../src/editor/home/documentation.ts";

function hover(source: string, key: string, docs: string) {
  const match = configurationKey(source, source.indexOf(key) + 1);
  assert.ok(match, key);
  assert.equal(source.slice(match.start, match.end), key);
  const { card } = match;
  assert.equal(card.kind, "field");
  assert.ok(card.title && card.description);
  assert.equal(card.docs, docs);
  assert.equal(
    documentationUrl(card.docs),
    "https://www.home-assistant.io" +
      docs +
      "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode",
  );
  return card;
}

test("explain root sections with links to the relevant documentation", () => {
  for (const domain of [
    "homeassistant",
    "default_config",
    "script",
    "scene",
    "template",
    "frontend",
    "recorder",
    "http",
    "logger",
    "group",
    "input_boolean",
    "input_button",
    "input_datetime",
    "input_number",
    "input_select",
    "input_text",
    "timer",
    "counter",
  ])
    hover(domain + ":", domain, "/integrations/" + domain + "/");
  hover("lovelace: {}", "lovelace", "/dashboards/dashboards/");
});

test("use the whole labeled or quoted YAML key without reflecting user data", () => {
  const text = `# 👻\r\nautomation private: !include private.yaml\r\n"automation upstairs": []\r\n`;
  for (const key of ["automation private", '"automation upstairs"']) {
    const card = hover(text, key, "/docs/automation/yaml/");
    assert.equal(card.title, "Automations");
    assert.doesNotMatch(JSON.stringify(card), /private|upstairs/);
    const end = text.indexOf(key) + key.length;
    assert.equal(configurationKey(text, end - 1)?.start, text.indexOf(key));
    assert.equal(configurationKey(text, end), undefined);
  }
  for (const value of ["!include", "private.yaml", "#"])
    assert.equal(configurationKey(text, text.indexOf(value)), undefined);
});

test("explain only direct settings of a recognized section", () => {
  const source = `homeassistant:
  name: !secret private_house
  time_zone: Europe/Amsterdam
  packages: !include_dir_named packages
frontend: {themes: {}}
recorder:
  db_url: !secret private_database
logger: {default: warning}
lovelace:
  dashboards: {}
http:
  trusted_proxies: []
`;
  for (const [key, domain] of [
    ["name", "homeassistant"],
    ["time_zone", "homeassistant"],
    ["themes", "frontend"],
    ["db_url", "recorder"],
    ["default", "logger"],
    ["trusted_proxies", "http"],
  ]) {
    const card = hover(source, key, `/integrations/${domain}/`);
    assert.doesNotMatch(JSON.stringify(card), /private_house|private_database/);
  }
  hover(source, "packages", "/docs/configuration/packages/");
  hover(source, "dashboards", "/dashboards/dashboards/");
});

test("ignore unknown keys, comments, values, malformed YAML and unrelated children", () => {
  for (const source of [
    "# ⌖automation: []",
    "x: ⌖automation",
    "- ⌖automation: []",
    "script:\n  ⌖automation: {}",
    "homeassistant:\n  customize:\n    ⌖name: fake",
    "homeassistant: {⌖name extra: test}",
    "scene: [{⌖name: test}]",
    "⌖automation_extra: []",
    "⌖constructor: {}",
    "homeassistant: {⌖__proto__: {}}",
    "⌖script: [",
    "!secret ⌖name: test",
  ])
    assert.equal(
      configurationKey(source.replace("⌖", ""), source.indexOf("⌖")),
      undefined,
      source,
    );
});

function suggestions(source: string, area = "root") {
  return configurationSuggestions(
    source.replace("⌖", ""),
    source.indexOf("⌖"),
    area,
  ).map(({ key }) => key);
}

test("scope settings and labeled integrations to package contents", () => {
  for (const [area, prefix, indent] of [
    ["root", "homeassistant:\n  packages:\n    lights:\n", "      "],
    ["homeassistant", "packages:\n  lights:\n", "    "],
    ["packages", "lights:\n", "  "],
    ["package", "", ""],
  ]) {
    const source =
      prefix +
      indent +
      "template upstairs:\r\n" +
      indent +
      "  - sensor:\r\n" +
      indent +
      "      - state: '{{ 1 }}'";
    for (const key of ["template upstairs", "sensor", "state"]) {
      const match = configurationKey(source, source.indexOf(key), area);
      assert.ok(match);
      assert.equal(source.slice(match.start, match.end), key);
      assert.equal(match.card.docs, "/integrations/template/");
    }
    assert.ok(suggestions(prefix + indent + "tem⌖", area).includes("template"));
    assert.deepEqual(
      suggestions(prefix + indent + "homeassistant:\n" + indent + "  ⌖", area),
      ["customize", "customize_domain", "customize_glob"],
    );
    assert.ok(
      suggestions(
        prefix + indent + "http test:\n" + indent + "  server⌖",
        area,
      ).includes("server_port"),
    );
  }
  assert.deepEqual(suggestions("foo:\n⌖", "packages"), []);
  assert.deepEqual(suggestions("homeassistant:\n  packages:\n    ⌖"), []);
  assert.equal(configurationKey("automation: {}", 0, "packages"), undefined);
  assert.equal(
    configurationKey("homeassistant: {name: foo}", 16, "package"),
    undefined,
  );
});

test("offer template blueprints and their settings, leaving input names alone", () => {
  const block =
    "template:\n  - use_blueprint:\n      path: author/sample.yaml\n      input:\n        name: test";
  for (const key of ["use_blueprint", "path", "input"]) {
    hover(block, key, "/integrations/template/");
    assert.ok(suggestions(block.replace(key, key + "⌖")).includes(key));
  }
  assert.equal(configurationKey(block, block.indexOf("name")), undefined);
  assert.deepEqual(suggestions(block.replace("name", "⌖")), []);
  assert.ok(suggestions("- use_⌖", "template").includes("use_blueprint"));
  assert.deepEqual(
    suggestions(
      "- use_blueprint:\n    path: author/sample.yaml\n    ⌖",
      "template",
    ),
    ["input"],
  );
});

test("template keys follow the block, platform and entity being edited", () => {
  const block =
    "template:\n  - triggers: []\n    binary_sensor:\n      - name: Test\n        ⌖";
  const keys = suggestions(block);
  for (const key of [
    "state",
    "availability",
    "icon",
    "device_class",
    "auto_off",
    "conditions",
  ])
    assert.ok(keys.includes(key), key);
  for (const key of ["name", "state_class", "sensor", "template"])
    assert.ok(!keys.includes(key), key);
  assert.ok(
    !suggestions(block.replace("triggers: []\n    ", "")).includes("auto_off"),
  );
  assert.ok(
    suggestions("template:\n  - sensor:\n      - ⌖").includes("state_class"),
  );
  assert.ok(suggestions("template:\n  light:\n    ⌖").includes("state"));
  assert.ok(suggestions("template:\n  - ⌖").includes("use_blueprint"));
  assert.ok(
    !suggestions("template:\n  - trigger: []\n    ⌖").includes("triggers"),
  );
  assert.ok(suggestions("frontend:\n  the⌖ # comment").includes("themes"));
  assert.ok(!suggestions("script: {}\r\n⌖").includes("script"));
});

test("skip unrelated mappings, values, malformed YAML and tagged subtrees", () => {
  for (const text of [
    "script:\n  ⌖",
    "template:\n  - variables:\n      ⌖",
    "template:\n  - triggers:\n      - ⌖",
    "template:\n  sensor:\n    attributes:\n      ⌖",
    "template: !unknown\n  ⌖",
    "template:\n  - sensor:\n      - state: |\n          te⌖",
    "homeassistant: ⌖",
    "# ⌖",
    "⌖\nother: [",
    "- ⌖",
  ])
    assert.deepEqual(suggestions(text), [], text);
  assert.deepEqual(suggestions("⌖", "scene"), []);
});

test("schedule helpers distinguish weekday keys, time blocks and custom data", () => {
  const text = `schedule porch:
  lights:
    name: Porch
    monday:
      - from: '18:00'
        to: '24:00'
        data:
          name: Evening
    sunday:
      from: '07:00'
      to: '09:00'
`;
  for (const key of ["name", "monday", "from", "to", "data", "sunday"])
    hover(text, key, "/integrations/schedule/");
  assert.equal(configurationKey(text, text.lastIndexOf("name")), undefined);
  const fields = suggestions(text + "    tu⌖");
  assert.ok(fields.includes("tuesday") && fields.includes("icon"));
  assert.ok(!fields.includes("monday") && !fields.includes("name"));
  assert.deepEqual(suggestions(text + "      ⌖"), ["data"]);
  const day = "schedule:\n  lights:\n    friday:\n";
  assert.deepEqual(suggestions(day + "      - f⌖", "package"), [
    "from",
    "to",
    "data",
  ]);
  assert.deepEqual(suggestions(day + "      - from: '10:00'\n        ⌖"), [
    "to",
    "data",
  ]);
  assert.deepEqual(suggestions(day + "      - data:\n          ⌖"), []);
  assert.deepEqual(
    suggestions(day.replace("friday", "unknown") + "      - ⌖"),
    [],
  );
  assert.deepEqual(suggestions("schedule:\n  lights: !custom\n    ⌖"), []);
});

test("included schedules use the file name only for named directories", () => {
  for (const [area, prefix, indent] of [
    ["schedule", "porch:\n", "  "],
    ["schedule:named", "", ""],
  ]) {
    const text = prefix + indent + "monday:\n" + indent + "  - from: '12:00'\n";
    assert.equal(
      configurationKey(text, text.indexOf("from"), area)?.card.title,
      "Start time",
    );
    assert.deepEqual(suggestions(text + indent + "    ⌖", area), [
      "to",
      "data",
    ]);
    assert.ok(suggestions(prefix + indent + "⌖", area).includes("monday"));
  }
  assert.deepEqual(suggestions("⌖", "schedule"), []);
  assert.deepEqual(suggestions("porch:\n  ⌖", "schedule:named"), []);
  // A schedule can have the name of an integration.
  assert.deepEqual(suggestions("http:\n  ⌖", "schedule:named"), []);
  assert.deepEqual(suggestions("monday:\n  - ⌖", "fragment"), []);
});
