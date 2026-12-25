import assert from "node:assert/strict";
import test from "node:test";

import { authoring } from "../../../../src/editor/configuration/authoring/analysis.ts";
import { project } from "../../../../src/editor/configuration/project.ts";

function fixture(files: Record<string, string>) {
  return project({
    async read(name) {
      return files[name];
    },
    async list(dir) {
      const prefix = dir ? dir + "/" : "";
      const names = new Map<string, boolean>();
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const [name, child] = path.slice(prefix.length).split("/");
        names.set(name, !!child);
      }
      return Array.from(names, ([name, directory]) => ({ name, directory }));
    },
  });
}
test("trace named helpers, themes and scenes through package files", async () => {
  const files = {
    "configuration.yaml":
      "homeassistant:\n  packages: !include_dir_named rooms\nfrontend:\n  themes: !include_dir_merge_named themes",
    "rooms/hall.yaml":
      "input_number: !include_dir_named ../numbers\nscene hall: !include ../scenes.yaml",
    "numbers/lux.yaml": "min: 40\nmax: 10\n",
    "themes/sky.yaml": "Sky:\n  modes:\n    night: {}",
    "scenes.yaml": "- name: Film\n  entities: {light.hall: off}",
  };
  const data = await fixture(files);
  function analyze(path: keyof typeof files) {
    return authoring(
      { version: 1, getText: () => files[path] },
      data.area(path),
      path,
    );
  }
  assert.equal(data.area("rooms/hall.yaml"), "package");
  assert.equal(
    analyze("numbers/lux.yaml")[0].symbols[0].label,
    "input_number.lux",
  );
  assert.ok(analyze("numbers/lux.yaml")[0].issues.length);
  assert.ok(analyze("themes/sky.yaml")[0].issues.length);
  assert.equal(analyze("scenes.yaml")[0].symbols[0].label, "Film");
});
test("scene lists retain diagnostics in inline and nested include targets", async () => {
  for (const root of [
    "scene:\n  - !include hall.yaml",
    "scene: !include scenes.yaml",
    "homeassistant:\n  packages:\n    lights:\n      scene hall:\n        - !include hall.yaml",
  ]) {
    const text = "name: Hall\nentities: []";
    const data = await fixture({
      "configuration.yaml": root,
      "scenes.yaml": "- !include relay.yaml",
      "relay.yaml": "!include hall.yaml",
      "hall.yaml": text,
    });
    const area = data.area("hall.yaml");
    assert.equal(area, "scene");
    const [scene] = authoring(
      { version: 1, getText: () => text },
      area,
      "hall.yaml",
    );
    assert.equal(scene.symbols[0].label, "Hall");
    assert.match(scene.issues[0].message, /entities mapping/);
    assert.equal(
      text.slice(scene.issues[0].start, scene.issues[0].end),
      "entities",
    );
  }
});

test("scene list ownership stops at nested values and conflicting includes", async () => {
  const data = await fixture({
    "configuration.yaml":
      "scene: !include scenes.yaml\ngroup: !include shared.yaml",
    "scenes.yaml":
      "- !include shared.yaml\n- name: Hall\n  entities: !include entities.yaml",
    "shared.yaml": "name: Shared",
    "entities.yaml": "light.desk: on",
  });
  assert.equal(data.area("shared.yaml"), undefined);
  assert.equal(data.area("entities.yaml"), undefined);
});

test("editing a package invalidates checks and skips scene keys in action data", () => {
  let text =
    "homeassistant:\n  packages:\n    hall:\n      timer:\n        tea:\n          duration: '00:03:00'\nscript:\n  fake:\n    sequence:\n      - data:\n          scene: {name: not_a_scene}";
  const doc = { version: 1, getText: () => text };
  const result = authoring(doc, "root", "configuration.yaml");
  assert.equal(result.length, 1);
  assert.equal(result[0].symbols[0].label, "timer.tea");
  text = "scene:\n  - name: Test\n    en";
  doc.version++;
  const scene = authoring(doc, "root", "configuration.yaml")[0];
  assert.ok(
    scene.suggestions(text.length).some(({ key }) => key === "entities"),
  );
  assert.equal(authoring(doc, undefined, "other.yaml").length, 0);
});
test("only recognize declared dashboards and custom sentence files under this home", async () => {
  const files = {
    "configuration.yaml":
      "lovelace:\n  dashboards:\n    wall-panel: {mode: yaml, filename: wall.yaml}\nscene: !include shared.yaml\ngroup: !include shared.yaml",
    "custom_sentences/en/kitchen/timer.yaml": "language: en",
    "custom_sentences/en/secrets.yaml": "hidden",
    "wall.yaml": "views: []",
    "shared.yaml": "[]",
    "other.yaml": "views: []",
  };
  const data = await fixture(files);
  assert.equal(data.area("shared.yaml"), undefined);
  assert.equal(data.area("wall.yaml"), "dashboard");
  assert.equal(await data.standalone("wall.yaml"), true);
  assert.equal(await data.standalone("other.yaml"), false);
  assert.equal(
    await data.standalone("custom_sentences/en/kitchen/timer.yaml"),
    true,
  );
  assert.equal(
    await data.standalone("custom_sentences/en/secrets.yaml"),
    false,
  );
  assert.equal(
    await (
      await fixture({ "custom_sentences/en/one.yaml": "" })
    ).standalone("custom_sentences/en/one.yaml"),
    false,
  );
});

test("forward directory ownership to scene, theme and helper diagnostics", async () => {
  const files = {
    "configuration.yaml":
      "scene: !include scenes.yaml\nfrontend: !include frontend.yaml\ninput_number: !include helpers.yaml",
    "scenes.yaml": "!include_dir_merge_list scenes",
    "scenes/room.yaml": "- !include ../scene.yaml",
    "scene.yaml": "name: Room\nentities: []",
    "frontend.yaml": "themes: !include themes.yaml",
    "themes.yaml": "!include_dir_merge_named themes",
    "themes/room.yaml": "Room:\n  modes:\n    night: {}",
    "helpers.yaml": "!include_dir_named numbers",
    "numbers/lux.yaml": "min: 40\nmax: 10",
  };
  const data = await fixture(files);
  for (const [path, area] of [
    ["scene.yaml", "scene"],
    ["themes/room.yaml", "themes"],
    ["numbers/lux.yaml", "input_number:named"],
  ] as const) {
    assert.equal(data.area(path), area);
    const [result] = authoring(
      { version: 1, getText: () => files[path] },
      data.area(path),
      path,
    );
    assert.ok(result.issues.length, path);
  }
});

test("only full schedule mappings and named definitions receive schedule ownership", async () => {
  const data = await fixture({
    "configuration.yaml":
      "schedule: !include times.yaml\nschedule rooms: !include_dir_named rooms\nschedule outside: !include_dir_merge_named outdoor\nschedule common: !include shared.yaml\ngroup: !include shared.yaml",
    "times.yaml": "office:\n  name: Office\n  monday: !include blocks.yaml",
    "rooms/hall.yaml": "name: Hall",
    "outdoor/garden.yaml": "garden:\n  name: Garden",
    "blocks.yaml": "- from: '10:00'\n  to: '12:00'",
    "shared.yaml": "common: {}",
  });
  assert.equal(data.area("times.yaml"), "schedule");
  assert.equal(data.area("rooms/hall.yaml"), "schedule:named");
  assert.equal(data.area("outdoor/garden.yaml"), "schedule");
  assert.equal(data.area("blocks.yaml"), undefined);
  assert.equal(data.area("shared.yaml"), undefined);
});
