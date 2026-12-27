import assert from "node:assert/strict";
import test from "node:test";

import {
  sourceAddress,
  targetAt,
} from "../../../src/editor/logs/log-targets.ts";
import { headerLine } from "./large-log.ts";

// What is there when somebody points in the middle of `word`, without where it
// is. That is checked against the text itself.
function pointAt(line: string, word: string) {
  const at = line.indexOf(word);
  assert.ok(at >= 0, word);
  const found = targetAt(line, at + Math.floor(word.length / 2));
  if (!found) return;
  const { start, end, ...target } = found;
  return { ...target, text: line.slice(start, end) };
}

// A name in a path can look like an entity, which no home then knows.
function pathAt(line: string, word: string) {
  const found = pointAt(line, word);
  return found && "place" in found ? found.place : undefined;
}

test("every kind of thing in a line, wherever somebody points at it", () => {
  const automation = "homeassistant.components.automation.porch_lights";
  const script = "homeassistant.components.script.good_night";
  const yaml = 'in "/config/packages/door.yaml", line 12, column 3';
  const custom = 'File "/config/custom_components/x/sub/y.py", line 12';
  const core =
    'File "/usr/src/homeassistant/homeassistant/components/x/y.py", line 7';

  for (const word of ["porch_lights", "components"])
    assert.deepEqual(pointAt(headerLine("Oh", { logger: automation }), word), {
      kind: "automation",
      id: "automation.porch_lights",
      text: automation,
    });
  assert.deepEqual(pointAt(headerLine("Oh", { logger: script }), "night"), {
    kind: "script",
    action: "script.good_night",
    text: script,
  });
  for (const word of ["door", "line 12", "column 3"])
    assert.deepEqual(pointAt(`  expected a key ${yaml}`, word), {
      kind: "file",
      place: { path: "packages/door.yaml", line: 12, column: 3 },
      text: yaml,
    });
  assert.deepEqual(pointAt(`  ${custom}, in setup`, "line 12"), {
    kind: "file",
    place: { path: "custom_components/x/sub/y.py", line: 12, column: 1 },
    text: custom,
  });
  assert.deepEqual(pointAt(`  ${core}, in setup`, "y.py"), {
    kind: "source",
    place: { path: "components/x/y.py", line: 7, column: 1 },
    text: core,
  });
  for (const line of [
    "light.hall is unavailable.",
    "Referenced entities light.hall are missing",
    "<Entity light.hall=on>",
    "'light.hall'",
  ])
    assert.deepEqual(pointAt(line, "light.hall"), {
      kind: "entity",
      id: "light.hall",
      text: "light.hall",
    });
});

test("nothing next to it, and nothing that only looks like it", () => {
  const line = 'while parsing in "/config/a.yaml", line 1, column 2 of a';
  for (const word of ["while", "parsing", "of a"])
    assert.equal(pointAt(line, word), undefined, word);
  for (const [text, word] of [
    ["homeassistant.components.light", "components.light"],
    ["see https://example.com/light.hall/x", "light.hall"],
    ["version 2026.12.1", "2026.12"],
    ["home.example.org", "example"],
    ["homeassistant.components.automation.porch", "automation.porch"],
  ])
    assert.equal(pointAt(text, word), undefined, text);
});

test("a path never leaves the configuration folder", () => {
  for (const path of [
    "/config/../secrets.yaml",
    "/config/a/../../etc/x.yaml",
    "/config/%2e%2e/x.yaml",
    "/config/a%2f..%2fx.yaml",
    "/config//etc/x.yaml",
    "/etc/x.yaml",
    "C:/x.yaml",
    "C:\\x.yaml",
    "file:///etc/x.yaml",
    "//server/share/x.yaml",
    "~/x.yaml",
    "/config/.storage/x.yaml",
    "/config/x.yaml\u0000.py",
  ])
    assert.equal(
      pathAt(`in "${path}", line 1, column 1`, "yaml"),
      undefined,
      path,
    );

  for (const path of [
    "/config/custom_components/../x.py",
    "/config/custom_components/x/../../y.py",
    "/config/custom_components/x/%2e%2e/y.py",
    "/config/custom_components/x/.hidden/y.py",
    "/config/custom_components/x//y.py",
    "/config/custom_components/x.py",
    "/config/python_scripts/x.py",
    "/config/x.py",
    "custom_components/x/y.py",
    "/other/custom_components/x/y.py",
    "C:/config/custom_components/x/y.py",
    "/config/custom_components/x/y.pyc",
    "/config/custom_components/x/homeassistant/components/../y.py",
  ])
    assert.equal(pathAt(`File "${path}", line 1`, "py"), undefined, path);
});

test("only the source of Home Assistant itself has an address", () => {
  const found = (path: string) => pathAt(`File "${path}", line 1`, ".py");
  const container = "/usr/src/homeassistant/homeassistant/";
  const installed = "/srv/homeassistant/lib/python3.14/site-packages/";
  for (const root of [container, installed + "homeassistant/"])
    for (const path of [
      "core.py",
      "__main__.py",
      "helpers/entity.py",
      "auth/providers/homeassistant.py",
      // An integration with the same name.
      "components/homeassistant/triggers/state.py",
    ])
      assert.equal(found(root + path)?.path, path, root);

  for (const path of [
    container + "components/x/../../y.py",
    container + "components/x/%2e%2e/y.py",
    container + "components/x/y.py?a.py",
    container + "components/x#y.py",
    container + "custom_components/x/y.py",
    container + ".hidden/y.py",
    installed + "other/homeassistant/x.py",
    installed + "nothomeassistant/x.py",
    installed + "aiohue/x.py",
    "/usr/src/homeassistant/script/x.py",
    "/config/custom_components/x/site-packages/homeassistant/y.py",
    "/config/homeassistant/x.py",
    "homeassistant/components/x/y.py",
  ])
    assert.equal(found(path), undefined, path);

  const place = { path: "components/x/y.py", line: 7, column: 1 };
  const base = "https://github.com/home-assistant/core/blob/";
  for (const version of ["2026.12.3", "2026.12.0b2"])
    assert.equal(
      sourceAddress(place, version),
      `${base}${version}/homeassistant/components/x/y.py#L7`,
    );
  for (const version of [
    "2027.1.0.dev0",
    "2027.1.0.dev202612260301",
    "2026.12.0/../x",
    "2026.12.0\n",
    "dev",
    "",
    undefined,
    2026,
  ])
    assert.equal(sourceAddress(place, version), undefined, String(version));
});

test("a line made to be slow is not", () => {
  for (const part of [
    "a.",
    "a/",
    'File "',
    'in "a',
    "(",
    "[homeassistant.",
    "/a",
  ])
    for (const length of [part.length, 1]) {
      const line = part.repeat(2000).slice(0, 2000);
      const started = performance.now();
      targetAt(line, line.length - length);
      assert.ok(performance.now() - started < 200, part);
    }
});
