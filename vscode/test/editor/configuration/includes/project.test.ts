import assert from "node:assert/strict";
import test from "node:test";

import {
  configuration,
  type ParsedFile,
  project,
} from "../../../../src/editor/configuration/project.ts";

function workspace(files: Record<string, string>) {
  const reads: string[] = [];
  const parsed = new Map<string, ParsedFile>();
  return {
    reads,
    edit(path: string, text: string) {
      files[path] = text;
      parsed.delete(path);
    },
    load() {
      reads.length = 0;
      return project(
        {
          async list(path) {
            const prefix = path ? path + "/" : "";
            const children = new Map<string, boolean>();
            for (const file of Object.keys(files)) {
              if (!file.startsWith(prefix)) continue;
              const [name, nested] = file.slice(prefix.length).split("/");
              children.set(name, !!nested);
            }
            return Array.from(children, ([name, directory]) => ({
              name,
              directory,
            }));
          },
          async read(path) {
            reads.push(path);
            return files[path];
          },
        },
        parsed,
      );
    },
  };
}

test("directory merges visit sorted YAML files before descending and flag only ignored shapes", async () => {
  const home = workspace({
    [configuration]:
      "automation: !include_dir_merge_list rules\nother: !include_dir_list rules",
    "rules/nested/z.yaml": "- item",
    "rules/z.yaml": "alias: Kitchen",
    "rules/hidden.yml": "hidden",
    "rules/secrets.yaml": "private",
    "rules/.local/hidden.yaml": "hidden",
    "rules/nested/a.yaml": "- alias: Hall",
    "rules/B.yaml": "# empty",
    "rules/a.yaml": "- alias: Garden",
  });
  const result = await home.load();
  const [merge, list] = result.links.get(configuration)!;
  assert.deepEqual(merge.targets, [
    "rules/B.yaml",
    "rules/a.yaml",
    "rules/z.yaml",
    "rules/nested/a.yaml",
    "rules/nested/z.yaml",
  ]);
  assert.deepEqual(list.targets, merge.targets);
  assert.deepEqual(home.reads, [configuration, ...merge.targets]);
  assert.equal(result.findings.length, 1);
  const [issue] = result.findings;
  assert.equal(issue.code, "include.shape");
  assert.equal(issue.source, configuration);
  assert.equal(issue.link, merge);
  assert.deepEqual(issue.locations, [
    { path: "rules/z.yaml", start: 0, end: 5 },
  ]);
});

test("nested forwarding maps locate duplicate keys in the defining files and refresh after edits", async () => {
  const leaf = "shared/actual.yaml";
  const home = workspace({
    [configuration]: "script: !include_dir_merge_named scripts",
    "scripts/a.yaml": "!include ../shared/forward.yaml",
    "shared/forward.yaml": "!include actual.yaml",
    [leaf]: "# 👻\r\n# private\r\nwake: {sequence: []}",
    "scripts/b.yaml": "# local\nwake: {sequence: []}",
  });
  const first = await home.load();
  assert.equal(first.domain(leaf), "script");
  assert.equal(first.findings.length, 1);
  const [issue] = first.findings;
  assert.equal(issue.code, "include.collision");
  assert.equal(issue.link, first.links.get(configuration)![0]);
  assert.deepEqual(
    issue.locations.map(({ path, start, end }) => [
      path,
      first.linePos(path, start),
      first.linePos(path, end),
    ]),
    [
      [leaf, { line: 3, col: 1 }, { line: 3, col: 5 }],
      ["scripts/b.yaml", { line: 2, col: 1 }, { line: 2, col: 5 }],
    ],
  );
  assert.deepEqual((await home.load()).findings, first.findings);
  assert.deepEqual(home.reads, []);

  home.edit(leaf, "sleep: {sequence: []}");
  assert.deepEqual((await home.load()).findings, []);
  assert.deepEqual(home.reads, [leaf]);

  home.edit(leaf, "# updated\n- value");
  const latest = await home.load();
  assert.deepEqual(home.reads, [leaf]);
  assert.equal(latest.findings[0].code, "include.shape");
  const [location] = latest.findings[0].locations;
  assert.equal(location.path, leaf);
  assert.deepEqual(latest.linePos(leaf, location.start), { line: 2, col: 1 });
});

test("named directory collisions use the wrapper filename even for empty and forwarded files", async () => {
  const home = workspace({
    [configuration]: "script: !include_dir_named scripts",
    "scripts/east/wake.yaml": "# empty",
    "scripts/west/wake.yaml": "!include ../../shared/other.yaml",
    "shared/other.yaml": "sequence: []",
  });
  const result = await home.load();
  assert.equal(result.findings.length, 1);
  const [issue] = result.findings;
  assert.equal(issue.code, "include.collision");
  assert.deepEqual(
    new Set(issue.locations.map(({ path }) => path)),
    new Set(["scripts/east/wake.yaml", "scripts/west/wake.yaml"]),
  );
  assert.equal(result.domain("shared/other.yaml"), undefined);
});

test("changing only a directory tag recomputes findings from cached target shapes", async () => {
  const home = workspace({
    [configuration]: "items: !include_dir_list parts",
    "parts/a.yaml": "# header\nitems: []",
    "parts/b.yaml": "- item",
  });
  assert.deepEqual((await home.load()).findings, []);
  for (const [tag, ignored] of [
    ["merge_list", "parts/a.yaml"],
    ["merge_named", "parts/b.yaml"],
  ] as const) {
    home.edit(configuration, "items: !include_dir_" + tag + " parts");
    const result = await home.load();
    assert.deepEqual(home.reads, [configuration]);
    assert.deepEqual(
      result.findings.map(({ code, locations }) => [code, locations[0].path]),
      [["include.shape", ignored]],
    );
  }
});

test("forward only compatible directory shapes and drop stale ownership on conflicting parents", async () => {
  for (const [area, tag, expected] of [
    ["scene", "list", "scene"],
    ["scene", "merge_named", undefined],
    ["input_boolean", "merge_named", "input_boolean"],
    ["input_boolean", "merge_list", undefined],
    ["group", "named", "group:named"],
    ["homeassistant:\n  customize", "merge_named", "customize"],
    ["frontend:\n  themes", "list", undefined],
  ]) {
    const owner = area + ": !include relay.yaml";
    const other = "sensor: !include relay.yaml";
    const home = workspace({
      [configuration]: owner,
      "relay.yaml": "!include source.yaml",
      "source.yaml": "!include_dir_" + tag + " entries",
      "entries/room.yaml": "name: Room",
    });
    for (const text of [
      owner,
      owner + "\n" + other,
      other + "\n" + owner,
      owner,
    ]) {
      home.edit(configuration, text);
      const data = await home.load();
      assert.equal(
        data.area("entries/room.yaml"),
        text === owner ? expected : undefined,
        text + " " + tag,
      );
    }
  }
});
