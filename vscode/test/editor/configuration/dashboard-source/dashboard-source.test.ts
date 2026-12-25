import assert from "node:assert/strict";
import test from "node:test";

import { project } from "../../../../src/editor/configuration/project.ts";
import {
  dashboardDeclarations,
  dashboardSource,
  findDashboardSource,
} from "../../../../src/editor/configuration/dashboard-source/dashboard-source.ts";

const declared = `
lovelace:
  dashboards:
    living-room:
      mode: yaml
      title: Living room
      filename: dashboards/living-room.yaml
    lovelace:
      mode: yaml
      title: Overview
      filename: ui-lovelace.yaml
    energy-use:
      mode: yaml
      title: Energy
      filename: energy.yml
`;

function files(tree: Record<string, string>, read: string[] = []) {
  return {
    async read(path: string) {
      read.push(path);
      if (!(path in tree)) throw new Error("missing");
      return tree[path];
    },
    async list(path: string) {
      const prefix = path ? path + "/" : "";
      const names = new Map<string, boolean>();
      for (const file of Object.keys(tree)) {
        if (!file.startsWith(prefix)) continue;
        const [name, child] = file.slice(prefix.length).split("/");
        names.set(name, !!child);
      }
      return [...names].map(([name, directory]) => ({ name, directory }));
    },
  };
}

test("find the declared filename of a YAML dashboard by its exact URL path", () => {
  assert.deepEqual(dashboardSource(declared, "living-room"), {
    path: "dashboards/living-room.yaml",
  });
  assert.deepEqual(dashboardSource(declared, "lovelace"), {
    path: "ui-lovelace.yaml",
  });
  assert.deepEqual(dashboardSource(declared, "energy-use"), {
    path: "energy.yml",
  });
});

test("never infer a file for a URL path that is not declared", () => {
  assert.deepEqual(dashboardSource(declared, "living-rooms"), {
    problem: "not-declared",
  });
  assert.deepEqual(dashboardSource("lovelace:\n  mode: yaml\n", "lovelace"), {
    problem: "not-declared",
  });
  assert.deepEqual(dashboardSource("homeassistant: {}\n", "living-room"), {
    problem: "not-declared",
  });
  assert.deepEqual(dashboardSource("", "living-room"), {
    problem: "not-declared",
  });
});

test("only accept URL paths Home Assistant takes as dashboard keys", () => {
  for (const urlPath of [
    "",
    "livingroom",
    "Living-room",
    "living_room",
    "-living",
    "living-",
    "living--room",
    "../living-room",
    "living-room/",
    "dashboards/living-room",
    " living-room",
  ])
    assert.deepEqual(
      dashboardSource(declared, urlPath),
      { problem: "invalid-url-path" },
      urlPath,
    );
});

test("only dashboards in YAML mode have a source file", () => {
  const storage = `
lovelace:
  dashboards:
    living-room:
      mode: storage
      filename: living-room.yaml
    no-mode:
      filename: living-room.yaml
    loud-mode:
      mode: YAML
      filename: living-room.yaml
`;
  for (const urlPath of ["living-room", "no-mode", "loud-mode"])
    assert.deepEqual(
      dashboardSource(storage, urlPath),
      { problem: "not-yaml-mode" },
      urlPath,
    );
});

test("reject filenames that are absolute, escaping, hidden, private or not YAML", () => {
  for (const filename of [
    "/config/living-room.yaml",
    "../living-room.yaml",
    "dashboards/../../living-room.yaml",
    "./living-room.yaml",
    "dashboards//living-room.yaml",
    "dashboards/./living-room.yaml",
    ".storage/lovelace.yaml",
    "secrets.yaml",
    "dashboards\\\\living-room.yaml",
    "C:/living-room.yaml",
    "https://example.com/living-room.yaml",
    "living-room.json",
    "dashboards/",
    "''",
    "",
    "|\n        living-room.yaml",
    "[living-room.yaml]",
    "{ path: living-room.yaml }",
  ]) {
    const text = `lovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: ${filename}\n`;
    assert.deepEqual(
      dashboardSource(text, "living-room"),
      { problem: "unsafe-filename" },
      filename,
    );
  }
});

test("never follow includes, secrets or other tags on the way to the filename", () => {
  for (const text of [
    "lovelace: !include lovelace.yaml\n",
    "lovelace:\n  dashboards: !include_dir_named dashboards\n",
    "lovelace:\n  dashboards:\n    living-room: !include living-room.yaml\n",
    "lovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: !secret dashboard\n",
    "lovelace:\n  dashboards:\n    living-room:\n      mode: !env_var MODE\n      filename: living-room.yaml\n",
    "lovelace:\n  dashboards:\n    !custom living-room:\n      mode: yaml\n      filename: living-room.yaml\n",
  ]) {
    const result = dashboardSource(text, "living-room");
    assert.equal(result.path, undefined, text);
    assert.ok(
      result.problem === "unsupported" ||
        result.problem === "unsafe-filename" ||
        result.problem === "not-yaml-mode",
      text,
    );
  }
});

test("reject duplicates, aliases and merge keys that make the declaration ambiguous", () => {
  for (const text of [
    "lovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: a.yaml\n    living-room:\n      mode: yaml\n      filename: b.yaml\n",
    "lovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: a.yaml\n      filename: b.yaml\n",
    "lovelace: {}\nlovelace:\n  dashboards: {}\n",
    "base: &base\n  mode: yaml\n  filename: a.yaml\nlovelace:\n  dashboards:\n    living-room: *base\n",
    "lovelace:\n  dashboards:\n    living-room:\n      <<: { filename: b.yaml }\n      mode: yaml\n      filename: a.yaml\n",
    "lovelace:\n  dashboards:\n    <<: { living-room: { mode: yaml, filename: b.yaml } }\n    living-room:\n      mode: yaml\n      filename: a.yaml\n",
    "name: &file a.yaml\nlovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: *file\n",
  ])
    assert.equal(dashboardSource(text, "living-room").path, undefined, text);
});

test("reject configuration that does not parse, without echoing its text", () => {
  for (const text of [
    "lovelace:\n  dashboards:\n    living-room: [\n",
    "lovelace:\n\tdashboards: {}\n",
    "---\nlovelace: {}\n---\nlovelace: {}\n",
    "- lovelace\n",
  ]) {
    const result = dashboardSource(text, "living-room");
    assert.equal(result.path, undefined, text);
    assert.deepEqual(Object.keys(result), ["problem"]);
  }
});

test("read only configuration.yaml and confirm the declared file exists", async () => {
  const read: string[] = [];
  const tree = files(
    {
      "configuration.yaml": declared,
      "dashboards/living-room.yaml": "views: []\n",
      "ui-lovelace.yaml": "views: []\n",
    },
    read,
  );
  assert.deepEqual(await findDashboardSource(tree, "living-room"), {
    path: "dashboards/living-room.yaml",
  });
  assert.deepEqual(await findDashboardSource(tree, "lovelace"), {
    path: "ui-lovelace.yaml",
  });
  assert.deepEqual(await findDashboardSource(tree, "energy-use"), {
    problem: "missing-file",
  });
  assert.deepEqual(read, [
    "configuration.yaml",
    "configuration.yaml",
    "configuration.yaml",
  ]);
});

test("a declared filename that is a directory is not a source", async () => {
  const tree = files({
    "configuration.yaml":
      "lovelace:\n  dashboards:\n    living-room:\n      mode: yaml\n      filename: living-room.yaml\n",
    "living-room.yaml/views.yaml": "views: []\n",
  });
  assert.deepEqual(await findDashboardSource(tree, "living-room"), {
    problem: "missing-file",
  });
});

test("give up cleanly when configuration.yaml is missing, unreadable or too large", async () => {
  assert.deepEqual(await findDashboardSource(files({}), "living-room"), {
    problem: "unreadable",
  });

  const broken = files({ "configuration.yaml": declared });
  broken.read = async () => {
    throw new Error("permission denied");
  };
  assert.deepEqual(await findDashboardSource(broken, "living-room"), {
    problem: "unreadable",
  });

  const large = files({
    "configuration.yaml": declared + "#".repeat(1_000_001),
  });
  assert.deepEqual(await findDashboardSource(large, "living-room"), {
    problem: "too-large",
  });
});

test("do not touch the files for a URL path that can not be a dashboard key", async () => {
  const read: string[] = [];
  assert.deepEqual(await findDashboardSource(files({}, read), "../secrets"), {
    problem: "invalid-url-path",
  });
  assert.deepEqual(read, []);
});

const declaredFiles = (text: string) => [
  ...new Set(dashboardDeclarations(text).map(({ file }) => file)),
];

test("list every safe declared YAML dashboard file", () => {
  assert.deepEqual(declaredFiles(declared), [
    "dashboards/living-room.yaml",
    "ui-lovelace.yaml",
    "energy.yml",
  ]);
});

test("list only files that a dashboard lookup would give", () => {
  const text = `
lovelace:
  dashboards:
    good-one:
      mode: yaml
      filename: good.yaml
    storage-one:
      mode: storage
      filename: storage.yaml
    unsafe-one:
      mode: yaml
      filename: ../secrets.yaml
    dotted-one:
      mode: yaml
      filename: ./dotted.yaml
    not-yaml:
      mode: yaml
      filename: notes.txt
    tagged-one:
      mode: yaml
      filename: !include other.yaml
    Bad_Key:
      mode: yaml
      filename: bad-key.yaml
    same-file:
      mode: yaml
      filename: good.yaml
`;
  assert.deepEqual(declaredFiles(text), ["good.yaml"]);
});

test("list nothing when the declarations can not be read exactly", () => {
  for (const text of [
    "",
    "lovelace: [",
    "homeassistant: {}",
    "lovelace: !include lovelace.yaml",
    "lovelace:\n  dashboards: !include_dir_named dashboards",
    "lovelace:\n  dashboards:\n    a-b: {mode: yaml, filename: a.yaml}\n    a-b: {mode: yaml, filename: b.yaml}",
    "lovelace:\n  dashboards:\n    a-b: {mode: yaml, filename: a.yaml}\n    !tag c-d: {mode: yaml, filename: c.yaml}",
    "base: &base {mode: yaml, filename: a.yaml}\nlovelace:\n  dashboards:\n    a-b: *base",
  ])
    assert.deepEqual(declaredFiles(text), [], text);
});

const rooms = `lovelace:
  dashboards:
    rooms-board: {mode: yaml, filename: rooms.yaml}
`;

test("dashboard identity follows the declaration even when the layout is generated or included", async () => {
  for (const payload of [
    "views: []",
    "strategy: {type: original-states}",
    "views: !include views.yaml",
    "!include layout.yaml",
  ]) {
    const data = await project(
      files({
        "configuration.yaml": rooms,
        "rooms.yaml": payload,
        "views.yaml": "[]",
        "layout.yaml": "views: []",
      }),
    );
    assert.equal(data.dashboardId("rooms.yaml"), "rooms-board", payload);
    assert.equal(data.dashboardId("views.yaml"), undefined);
    assert.equal(data.dashboardId("layout.yaml"), undefined);
  }
});

test("reject ambiguous, invalid and conflicting dashboard file ownership", async () => {
  for (const configuration of [
    rooms + "    other-board: {mode: yaml, filename: rooms.yaml}\n",
    rooms + "group: !include rooms.yaml\n",
    rooms.replace("rooms-board", "invalid"),
    rooms.replace("mode: yaml", "mode: storage"),
  ]) {
    const data = await project(
      files({ "configuration.yaml": configuration, "rooms.yaml": "views: []" }),
    );
    assert.equal(data.dashboardId("rooms.yaml"), undefined, configuration);
  }
});
