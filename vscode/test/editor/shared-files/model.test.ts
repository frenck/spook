import assert from "node:assert/strict";
import test from "node:test";
import {
  configurationPath,
  fileChoices,
  validPath,
} from "../../../src/editor/shared-files/model.ts";

test("allow only shared YAML roots and exact ASCII path segments", () => {
  for (const path of [
    "themes/night.yaml",
    "dashboards/wall.v2.yml",
    "blueprints/automation/Author-1/Room_2/motion-light.yaml",
    "blueprints/script/a.b/test.yml",
    "blueprints/template/_local/test.yaml",
  ])
    assert.ok(validPath(path), path);
  for (const path of [
    "configuration.yaml",
    "automations.yaml",
    "blueprints/demo.yaml",
    "blueprints/scene/x.yaml",
    "blueprints/Automation/a.yml",
    "Themes/a.yml",
    "themes/A.YAML",
    "themes/",
    "themes/.yaml",
    "themes/test.yaml/",
    "themes//test.yml",
    "themes/./test.yml",
    "themes/x/../test.yaml",
    "themes/a..b.yaml",
    "themes/folder./test.yaml",
    "themes/.git/test.yml",
    "themes/.hidden.yml",
    "themes/private/secrets.yaml",
    "dashboards/SeCreTs.YmL",
    "blueprints/script/SECRETS.YAML/child.yaml",
    "/themes/test.yml",
    "themes\\test.yml",
    "themes/C:/test.yaml",
    "themes/%2e%2e/test.yaml",
    "themes/*.yaml",
    "themes/room 1.yaml",
    "themes/földer/test.yml",
    "themes/test.yaml?alias=x.yaml",
    "themes/test.yml#x",
    "themes/test.yaml\n",
    "themes/a\0.yaml",
  ])
    assert.equal(validPath(path), false, path);
  const max = "themes/" + "a".repeat(228) + ".yaml";
  assert.equal(max.length, 240);
  assert.ok(validPath(max));
  assert.equal(validPath(max.replace("themes/", "themes/b")), false);
});

test("show exact searchable paths and group by specific folder before human title", () => {
  const path = "blueprints/automation/frenck/lighting/motion_light.yaml";
  const paths = [
    "themes/room_10.yml",
    "themes/room_2.yml",
    "themes/room-2.yaml",
    "dashboards/wall.v2.yaml",
    path,
    "themes/sub/AAA.yaml",
    "themes/room_2.yml",
    "themes/secrets.yml",
  ];
  const choices = fileChoices(paths);
  assert.deepEqual(choices[0], {
    label: "Motion light",
    description: "Automation blueprints · frenck / lighting",
    detail: path,
    path,
  });
  assert.deepEqual(
    choices.map((item) => item.path),
    [
      path,
      "dashboards/wall.v2.yaml",
      "themes/room-2.yaml",
      "themes/room_2.yml",
      "themes/room_10.yml",
      "themes/sub/AAA.yaml",
    ],
  );
  assert.equal(choices[1].label, "Wall v2");
  assert.deepEqual(fileChoices(paths.reverse()), choices);
});

test("custom templates require an exact workspace path under custom_templates", () => {
  for (const path of [
    "custom_templates/tool.jinja",
    "custom_templates/sub/macro.jinja",
  ]) {
    assert.equal(configurationPath(path), true);
    assert.equal(validPath(path), false);
  }
  for (const path of [
    "tool.jinja",
    "themes/tool.jinja",
    "custom_templates/tool.yaml",
    "custom_templates/../tool.jinja",
    "custom_templates/.private.jinja",
    "custom_templates/secrets.yaml/tool.jinja",
    "custom_templates/tool.jinja.bak",
  ]) {
    assert.equal(configurationPath(path), false);
  }
});
