import assert from "node:assert/strict";
import test from "node:test";

import { resolvePath } from "../../../src/editor/configuration/paths.ts";
import {
  configuration,
  type ParsedFile,
  project,
} from "../../../src/editor/configuration/project.ts";
import {
  readTags,
  scalarText,
} from "../../../src/editor/configuration/tags.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";
import { inMemory } from "./files.ts";

function fixture(
  files: Record<string, string>,
  read: string[] = [],
  parsed?: Map<string, ParsedFile>,
) {
  return project(inMemory(files, read), parsed);
}

test("resolve relative to the source file within one configuration root", () => {
  assert.equal(
    resolvePath("packages/room.yaml", "../lights/stairs.yaml"),
    "lights/stairs.yaml",
  );
  assert.equal(resolvePath(configuration, "./scripts.yaml"), "scripts.yaml");
  for (const path of [
    "../private.yaml",
    "/etc/data.yaml",
    "D:\\home.yaml",
    "https://other/path",
    "sub/../../escape.yaml",
    ".storage/secret.yaml",
    "a/secrets.yaml",
    "a/Secrets.YML",
    "//share/data.yaml",
    "dir\\file.yaml",
  ])
    assert.equal(resolvePath(configuration, path), undefined, path);
});

test("walk only reachable fragments, including recursive directories with Home Assistant exclusions", async () => {
  const read: string[] = [];
  const data = await fixture(
    {
      [configuration]:
        "homeassistant:\n  packages: !include_dir_named packages\n",
      "packages/room.yaml": "light: !include ../common/light.yaml",
      "packages/other/night.yaml": "light: !include ../../common/light.yaml",
      "packages/.tmp/a.yaml": "",
      "packages/secrets.yaml": "",
      "packages/.backup.yaml": "",
      "packages/other/other.yml": "",
      "common/light.yaml": "- platform: demo",
      "other.yaml": "hidden: !include secrets.yaml",
    },
    read,
  );
  assert.deepEqual(read, [
    configuration,
    "packages/room.yaml",
    "common/light.yaml",
    "packages/other/night.yaml",
  ]);
  assert.deepEqual(
    data.parents("common/light.yaml").map((link) => link.path),
    ["packages/room.yaml", "packages/other/night.yaml"],
  );
  assert.deepEqual(data.links.get(configuration)?.[0].targets, [
    "packages/room.yaml",
    "packages/other/night.yaml",
  ]);
  assert.equal(data.limited, false);
});

test("mark cycles at their closing edge, without mistaking shared children for cycles", async () => {
  const data = await fixture({
    [configuration]: "x: !include a.yaml\ny: !include b.yaml",
    "a.yaml": "x: !include b.yaml",
    "b.yaml": "x: !include a.yaml",
  });
  assert.match(data.links.get("b.yaml")![0].problem!, /Circular/);
  assert.equal(data.links.get(configuration)![1].problem, undefined);
});

test("missing and mismatched targets have diagnostics on the original YAML path", async () => {
  const text =
    "a: !include missing.yaml\nb: !include_dir_named test.yaml\nc: !include stuff\nd: !include secrets.yaml";
  const data = await fixture({
    [configuration]: text,
    "test.yaml": "",
    "stuff/item.yaml": "",
    "secrets.yaml": "",
  });
  const links = data.links.get(configuration)!;
  assert.deepEqual(
    links.map((link) => text.slice(link.start, link.end)),
    ["missing.yaml", "test.yaml", "stuff", "secrets.yaml"],
  );
  assert.ok(links.every((link) => link.problem && !link.targets.length));
  assert.equal(data.links.size, 1);
});

test("offer only relevant paths and leave unrelated files alone", async () => {
  const text = "script: !include sub/";
  const data = await fixture({
    [configuration]: text,
    "sub/scripts.yaml": "",
    "sub/subdir/night.yaml": "",
    "sub/secrets.yaml": "",
    "sub/.hidden.yaml": "",
    "sub/readme.md": "",
  });
  const hit = readTags(text, text.length).includes[0];
  assert.deepEqual(await data.suggestions(configuration, hit), [
    { path: "sub/scripts.yaml", directory: false },
    { path: "sub/subdir/", directory: true },
  ]);
  assert.deepEqual(
    await data.suggestions(configuration, { ...hit, directory: true }),
    [{ path: "sub/subdir/", directory: true }],
  );
  assert.deepEqual(await data.suggestions("unrelated.yaml", hit), []);
  assert.deepEqual(
    await data.suggestions(configuration, { ...hit, path: "../" }),
    [],
  );
});

test("completion preserves quotes and escapes YAML punctuation", () => {
  for (const path of [
    "lights.yaml",
    "my room's #1.yaml",
    'quoted "room".yaml',
    "[test].yaml",
  ]) {
    for (const quote of ["'", '"', ""]) {
      const value = scalarText(path, quote);
      assert.equal(readTags("a: !include " + value).includes[0].path, path);
      if (quote) assert.ok(value.startsWith(quote));
    }
  }
});

test("do not scan an unrelated workspace", async () => {
  const data = await fixture({ "other.yaml": "a: !include x.yaml" });
  assert.equal(data.links.size, 0);
});

test("rebuild links from a changed buffer without reading unchanged YAML again", async () => {
  const parsed = new Map();
  const files = {
    [configuration]: "a: !include a.yaml",
    "a.yaml": "b: !include b.yaml",
    "b.yaml": "private: not retained",
  };
  const reads: string[] = [];
  async function load() {
    return project(inMemory(files, reads), parsed);
  }
  await load();
  assert.doesNotMatch(JSON.stringify([...parsed]), /not retained/);
  reads.length = 0;
  files["a.yaml"] = "b: !include absent.yaml";
  parsed.delete("a.yaml");
  const result = await load();
  assert.deepEqual(reads, ["a.yaml"]);
  assert.ok(result.links.get("a.yaml")![0].problem);
  assert.ok(!result.links.has("b.yaml") && !parsed.has("b.yaml"));
});

test("limit a very large include directory", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 600 }, (_, i) => ["items/" + i + ".yaml", ""]),
  );
  const result = await fixture({
    ...files,
    [configuration]: "a: !include_dir_list items",
  });
  assert.equal(result.limited, true);
  assert.ok(result.links.get(configuration)![0].targets.length <= 512);
  // With the configuration itself. What fits is there, also when it is cut.
  assert.equal(result.links.size, 512);
});

test("a directory that is cut says nothing about the next include", async () => {
  const names = Array.from({ length: 513 }, (_, i) => String(i + 100));
  const data = await fixture({
    [configuration]: "script: !include_dir_named scripts",
    ...Object.fromEntries(names.map((name) => [`scripts/${name}.yaml`, ""])),
    "scripts/100.yaml": "sequence: !include_dir_list ../extras",
    "extras/sub/more.yaml": "",
  });
  assert.equal(data.limited, true);
  assert.deepEqual([...data.links.keys()].slice(0, 4), [
    configuration,
    "scripts/100.yaml",
    "extras/sub/more.yaml",
    "scripts/101.yaml",
  ]);
});

test("one unreadable file does not disable the rest of a package directory", async () => {
  const data = await project(
    inMemory({
      [configuration]: "packages: !include_dir_named packages",
      "packages/broken.yaml": undefined,
      "packages/hall.yaml": "light: []",
    }),
  );
  assert.equal(
    data.links.get(configuration)![0].problem,
    "Could not read packages/broken.yaml.",
  );
  assert.ok(data.links.has("packages/hall.yaml"));
});

test("index secret references in reachable files without following secrets as includes", async () => {
  const reads: string[] = [];
  const data = await fixture(
    {
      [configuration]:
        "homeassistant:\n  packages: !include_dir_named packages",
      "secrets.yaml": "token: sensitive",
      "packages/secrets.yaml": "other: sensitive",
      "packages/night.yaml": "password: !secret token",
      "unrelated.yaml": "password: !secret other",
    },
    reads,
  );
  assert.deepEqual(reads, [configuration, "packages/night.yaml"]);
  assert.deepEqual(
    data.secretRefs("packages/night.yaml").map((ref) => ref.name),
    ["token"],
  );
  assert.deepEqual(data.secretRefs("unrelated.yaml"), []);
});

test("recognize blueprint files only beneath a configuration root, without crawling unrelated YAML", async () => {
  const bp = "blueprints/automation/home/hall.yaml";
  const files = {
    [bp]: "blueprint: {domain: automation}",
    "blueprints/automation/secrets.yaml": "",
    "blueprints/script/a.yaml": "",
    "blueprints/automation/.private/test.yaml": "",
    "other.yaml": "",
  };
  const reads: string[] = [];
  const data = await fixture(
    {
      ...files,
      [configuration]:
        "automation kitchen: !include rooms.yaml\nscript: !include_dir_named scripts",
      "rooms.yaml": "[]",
      "scripts/test.yaml": "sequence: []",
    },
    reads,
  );
  assert.equal(data.domain("rooms.yaml"), "automation");
  assert.equal(data.domain("scripts/test.yaml"), "script");
  assert.equal(data.domain(bp), "automation");
  assert.deepEqual(await data.blueprints("automation"), ["home/hall.yaml"]);
  assert.equal(await data.isBlueprint(bp), true);
  assert.equal(await (await fixture(files)).isBlueprint(bp), false);
  for (const path of [
    "other.yaml",
    "blueprints/automation/secrets.yaml",
    "blueprints/automation/../script/a.yaml",
    "blueprints/invalid/a.yaml",
    "blueprints/automation/.private/test.yaml",
  ])
    assert.equal(await data.readBlueprint(path), undefined);
  assert.ok(!reads.includes(bp));
  assert.equal(await data.readBlueprint(bp), files[bp]);
});

test("do not infer a blueprint domain across competing owners", async () => {
  const data = await fixture({
    [configuration]:
      "automation: !include shared.yaml\nscript: !include shared.yaml",
    "shared.yaml": "[]",
  });
  assert.equal(data.domain("shared.yaml"), undefined);
});

test("script navigation follows loaded packages and script dictionaries with exact ranges", async () => {
  const text =
    "- alias: Door 👻\r\n  actions:\r\n    - action: script.welcome\r\n";
  const scripts = "'welcome':\n  sequence: []\n";
  const data = await fixture({
    [configuration]:
      "script: !include scripts.yaml\nautomation: !include automations.yaml\nhomeassistant:\n  packages: !include_dir_named packages",
    "automations.yaml": text,
    "scripts.yaml": scripts,
    "packages/porch.yaml":
      "script:\n  evening:\n    sequence:\n      - action: script.welcome",
    "unrelated.yaml": "script:\n  welcome:\n    sequence: []",
    "packages/secrets.yaml": "script:\n  welcome:\n    sequence: []",
  });
  assert.deepEqual(
    data.scriptLocations(
      "automations.yaml",
      text.indexOf("welcome"),
      "definition",
    ),
    [
      {
        path: "scripts.yaml",
        start: { line: 1, col: 2 },
        end: { line: 1, col: 9 },
      },
    ],
  );
  assert.deepEqual(
    data.scriptLocations("scripts.yaml", 3, "references").map((m) => m.path),
    ["automations.yaml", "packages/porch.yaml"],
  );
  assert.equal(data.scriptLocations("scripts.yaml", 3, "all").length, 3);
  assert.deepEqual(data.scriptLocations("automations.yaml", 3, "all"), []);
});

test("do not infer script definitions from a file included under conflicting domains", async () => {
  const root =
    "script: !include shared.yaml\nautomation: !include shared.yaml\nscript extra:\n  other:\n    sequence:\n      - action: script.welcome";
  const data = await fixture({
    [configuration]: root,
    "shared.yaml": "welcome:\n  sequence: []",
  });
  assert.deepEqual(data.scriptLocations("shared.yaml", 1, "all"), []);
  assert.deepEqual(
    data.scriptLocations(configuration, root.indexOf("welcome"), "definition"),
    [],
  );
});

test("script names supplied by a directory include point to the file", async () => {
  const root =
    "script: !include_dir_named scripts\nautomation:\n  - actions:\n      - action: script.welcome";
  const data = await fixture({
    [configuration]: root,
    "scripts/welcome.yaml": "sequence: []",
  });
  assert.deepEqual(
    data.scriptLocations(configuration, root.indexOf("welcome"), "definition"),
    [
      {
        path: "scripts/welcome.yaml",
        start: { line: 1, col: 1 },
        end: { line: 1, col: 1 },
      },
    ],
  );
});

test("workspace symbols span named directories, packages and automation lists without indexing secrets", async () => {
  const data = await fixture({
    [configuration]:
      "homeassistant:\n  packages: !include_dir_named packages\nautomation: !include automations.yaml\nscript: !include_dir_named scripts",
    "scripts/morning.yaml": "alias: Wake up\nsequence: []",
    "automations.yaml": "- alias: Dawn\n  id: 0001\n  actions: []",
    "packages/porch.yaml":
      "script:\n  lights:\n    alias: Porch lights\n    sequence: []",
    "packages/secrets.yaml": "script:\n  hidden:\n    sequence: []",
    "unrelated.yaml": "script:\n  other:\n    sequence: []",
  });
  assert.deepEqual(
    data.symbols.map((s) => [s.path, s.name, s.id]),
    [
      ["packages/porch.yaml", "Porch lights", "script.lights"],
      ["automations.yaml", "Dawn", "0001"],
      ["scripts/morning.yaml", "Wake up", "script.morning"],
    ],
  );
});

test("reindex changed include semantics while keeping unchanged files cached", async () => {
  const parsed = new Map<string, ParsedFile>();
  const files: Record<string, string> = {
    [configuration]: "script: !include_dir_named scripts",
    "scripts/wake.yaml": "alias: Morning\nsequence: []",
  };
  const reads: string[] = [];
  const load = () => project(inMemory(files, reads), parsed);
  assert.equal((await load()).symbols[0].id, "script.wake");
  await load();
  assert.equal(reads.length, 2);
  files[configuration] = "script: !include scripts/wake.yaml";
  parsed.delete(configuration);
  assert.equal((await load()).symbols[0].id, undefined);
  files[configuration] = "";
  parsed.delete(configuration);
  assert.deepEqual((await load()).symbols, []);
});

test("forwarded scripts and included automation rows link to their original files", async () => {
  const door = "alias: Door\nid: 0007\nactions:\n  - action: script.welcome";
  const files = {
    [configuration]:
      "script: !include relay.yaml\nautomation: !include rooms.yaml",
    "relay.yaml": "!include scripts.yaml",
    "scripts.yaml": "welcome:\n  alias: Welcome home\n  sequence: []",
    "rooms.yaml":
      "- !include door.yaml\n- alias: Hall\n  actions:\n    - !include step.yaml",
    "door.yaml": door,
    "step.yaml": "alias: Action only\naction: light.turn_off",
  };
  const reads: string[] = [];
  const data = await fixture(files, reads);
  assert.deepEqual(reads, Object.keys(files));
  assert.equal(data.domain("scripts.yaml"), "script");
  assert.equal(data.domain("door.yaml"), "automation");
  assert.equal(data.domain("step.yaml"), undefined);
  assert.deepEqual(
    data.symbols.map(({ path, name, id }) => [path, name, id]),
    [
      ["scripts.yaml", "Welcome home", "script.welcome"],
      ["rooms.yaml", "Hall", undefined],
      ["door.yaml", "Door", "0007"],
    ],
  );
  assert.deepEqual(
    data.scriptLocations("door.yaml", door.indexOf("welcome"), "definition"),
    [
      {
        path: "scripts.yaml",
        start: { line: 1, col: 1 },
        end: { line: 1, col: 8 },
      },
    ],
  );
});

test("shared forwarding files with conflicting parents supply no script definitions", async () => {
  for (const domains of [
    ["script", "automation"],
    ["automation", "script"],
  ]) {
    const data = await fixture({
      [configuration]: domains
        .map((domain) => domain + ": !include shared.yaml")
        .join("\n"),
      "shared.yaml": "!include body.yaml",
      "body.yaml": "welcome:\n  alias: Welcome home\n  sequence: []",
    });
    assert.equal(data.domain("shared.yaml"), undefined);
    assert.equal(data.domain("body.yaml"), undefined);
    assert.deepEqual(data.symbols, []);
    assert.deepEqual(data.scriptLocations("body.yaml", 1, "all"), []);
  }
});

test("cached forwarding links acquire, change and lose ownership when only the root changes", async () => {
  const parsed = new Map<string, ParsedFile>();
  const files = {
    [configuration]: "",
    "relay.yaml": "!include body.yaml",
    "body.yaml": "alias: Morning\nsequence: []",
    "fixed.yaml": "night:\n  sequence: []",
  };
  for (const domain of ["script", "automation", "sensor", "script"]) {
    files[configuration] =
      `${domain}: !include relay.yaml\nscript fixed: !include fixed.yaml`;
    const initial = !parsed.size;
    parsed.delete(configuration);
    const reads: string[] = [];
    const data = await fixture(files, reads, parsed);
    assert.deepEqual(
      reads.sort(),
      initial
        ? Object.keys(files).sort()
        : [configuration, "relay.yaml", "body.yaml"].sort(),
    );
    const expected = domain === "sensor" ? undefined : domain;
    assert.equal(data.domain("body.yaml"), expected);
    assert.deepEqual(
      data.symbols
        .filter((item) => item.path === "body.yaml")
        .map(({ kind, name }) => [kind, name]),
      expected ? [[expected, "Morning"]] : [],
    );
    reads.length = 0;
    const repeated = await fixture(files, reads, parsed);
    assert.deepEqual(reads, []);
    assert.equal(repeated.domain("body.yaml"), expected);
    assert.deepEqual(repeated.symbols, data.symbols);
  }
});

test("include navigation reaches a declared dashboard and its card fragments", async () => {
  const reads: string[] = [];
  const data = await fixture(
    {
      [configuration]:
        "lovelace:\n  dashboards:\n    wall-panel: {mode: yaml, filename: wall/home.yaml}\n",
      "wall/home.yaml":
        "views:\n  - title: Kitchen\n    cards: !include_dir_merge_list cards\n",
      "wall/cards/light.yaml": "type: light\nentity: light.desk",
      "wall/cards/secrets.yaml": "omit: true",
      "wall/other.yaml": "views: []",
    },
    reads,
  );
  assert.deepEqual(reads, [
    configuration,
    "wall/home.yaml",
    "wall/cards/light.yaml",
  ]);
  assert.equal(data.area("wall/home.yaml"), "dashboard");
  assert.equal(data.area("wall/cards/light.yaml"), undefined);
  assert.equal(data.parents("wall/cards/light.yaml")[0].path, "wall/home.yaml");
  assert.equal(data.findings[0].code, "include.shape");
});

test("package directories retain domains through dictionaries, list items and forwarded files", async () => {
  for (const merged of [false, true]) {
    const body = [
      "automation morning:",
      "  - !include ../rule.yaml",
      "template: !include ../templates.yaml",
      "script: !include ../scripts.yaml",
      "script backups: !include_dir_named ../named",
      "sensor: !include ../other.yaml",
    ];
    const files = {
      [configuration]: "homeassistant: !include home.yaml",
      "home.yaml": "packages: !include relay.yaml",
      "relay.yaml":
        "!include_dir_" + (merged ? "merge_named" : "named") + " packages",
      "packages/room.yaml": merged
        ? "room:\n" + body.map((line) => "  " + line).join("\n")
        : body.join("\n"),
      "rule.yaml": "alias: Morning\nactions:\n  - !include action.yaml",
      "action.yaml": "action: light.turn_off",
      "templates.yaml": "- !include entity.yaml",
      "entity.yaml": "use_blueprint: {path: sample.yaml}",
      "scripts.yaml": "night: !include night.yaml",
      "night.yaml": "use_blueprint: {path: sample.yaml}",
      "named/wake.yaml": "sequence: []",
      "other.yaml":
        "template: !include unrelated.yaml\nscript: !include fake.yaml",
      "unrelated.yaml": "- sensor: []",
      "fake.yaml": "one: {sequence: []}",
    };
    const reads: string[] = [];
    const parsed = new Map<string, ParsedFile>();
    const data = await fixture(files, reads, parsed);
    assert.deepEqual(reads, Object.keys(files));
    assert.equal(data.area("home.yaml"), "homeassistant");
    assert.equal(data.area("relay.yaml"), "packages");
    assert.equal(
      data.area("packages/room.yaml"),
      merged ? "packages" : "package",
    );
    for (const [name, kind] of [
      ["rule.yaml", "automation"],
      ["templates.yaml", "template"],
      ["entity.yaml", "template"],
      ["scripts.yaml", "script"],
      ["night.yaml", "script"],
    ]) {
      assert.equal(data.area(name), kind, name);
      assert.equal(data.domain(name), kind, name);
    }
    assert.equal(data.area("named/wake.yaml"), "script:named");
    assert.equal(
      data.instanceIndex("entity.yaml")?.items[0].domain,
      "template",
    );
    assert.equal(data.instanceIndex("night.yaml")?.items[0].domain, "script");
    for (const name of ["action.yaml", "unrelated.yaml", "fake.yaml"]) {
      assert.equal(data.area(name), undefined, name);
      assert.equal(data.domain(name), undefined, name);
    }
    assert.ok(!data.symbols.some((s) => s.id === "script.one"));
    assert.ok(data.symbols.some((s) => s.id === "script.wake"));
    reads.length = 0;
    const repeated = await fixture(files, reads, parsed);
    assert.deepEqual(reads, []);
    assert.deepEqual(repeated.symbols, data.symbols);
  }
});

test("reclassify cached forwarded package and blueprint links after a parent changes", async () => {
  const files = {
    [configuration]: "",
    "first.yaml": "!include common.yaml",
    "common.yaml":
      "room:\n  template: !include body.yaml\n  automation:\n    - use_blueprint: {path: simple.yaml}",
    "body.yaml": "- use_blueprint: {path: other.yaml}",
  };
  const parsed = new Map<string, ParsedFile>();
  const root = "homeassistant:\n  packages: !include first.yaml";
  const other = "sensor: !include common.yaml";
  for (const entry of [
    root,
    root + "\n" + other,
    other + "\n" + root,
    other,
    root,
  ]) {
    files[configuration] = entry;
    parsed.delete(configuration);
    const data = await fixture(files, [], parsed);
    const packageOnly = entry === root;
    assert.equal(
      data.area("common.yaml"),
      packageOnly ? "packages" : entry === other ? "sensor" : undefined,
    );
    assert.equal(
      data.domain("body.yaml"),
      packageOnly ? "template" : undefined,
    );
    assert.equal(
      data.instanceIndex("common.yaml")?.items[0]?.domain,
      packageOnly ? "automation" : undefined,
    );
    assert.equal(
      data.instanceIndex("body.yaml")?.items[0]?.domain,
      packageOnly ? "template" : undefined,
    );
    const reads: string[] = [];
    await fixture(files, reads, parsed);
    assert.deepEqual(reads, []);
  }
});

test("switch a forwarded packages directory between named and merged without losing nested ownership", async () => {
  const files = {
    [configuration]: "homeassistant:\n  packages: !include source.yaml",
    "source.yaml": "",
    "packages/room.yaml": "!include ../body.yaml",
    "body.yaml":
      "script: !include_dir_named scripts\nroom:\n  template: !include sensors.yaml",
    "scripts/welcome.yaml": "use_blueprint: {path: welcome.yaml}",
    "sensors.yaml": "- use_blueprint: {path: sensor.yaml}",
  };
  const parsed = new Map<string, ParsedFile>();
  for (const merged of [false, true, false]) {
    files["source.yaml"] = merged
      ? "!include_dir_merge_named packages"
      : "!include_dir_named packages";
    parsed.delete("source.yaml");
    const data = await fixture(files, [], parsed);
    for (const path of ["packages/room.yaml", "body.yaml"])
      assert.equal(data.area(path), merged ? "packages" : "package");
    assert.equal(
      data.area("scripts/welcome.yaml"),
      merged ? undefined : "script:named",
    );
    assert.equal(data.area("sensors.yaml"), merged ? "template" : undefined);
    assert.deepEqual(
      data.symbols.map((s) => s.id),
      merged ? [] : ["script.welcome"],
    );
    assert.equal(
      data.instanceIndex("scripts/welcome.yaml")?.items[0]?.domain,
      merged ? undefined : "script",
    );
    assert.equal(
      data.instanceIndex("sensors.yaml")?.items[0]?.domain,
      merged ? "template" : undefined,
    );
    const reads: string[] = [];
    const repeated = await fixture(files, reads, parsed);
    assert.deepEqual(reads, []);
    assert.deepEqual(repeated.symbols, data.symbols);
  }
});

test("sharing a named script as a script dictionary suspends conflicting ownership", async () => {
  const named = "script: !include_dir_named scripts";
  const merged = "script extra: !include_dir_merge_named scripts";
  const files = {
    [configuration]: "",
    "scripts/welcome.yaml": "use_blueprint: {path: welcome.yaml}",
  };
  const parsed = new Map<string, ParsedFile>();
  for (const entry of [
    named,
    named + "\n" + merged,
    merged + "\n" + named,
    named,
  ]) {
    files[configuration] = entry;
    parsed.delete(configuration);
    const data = await fixture(files, [], parsed);
    const certain = entry === named;
    assert.equal(
      data.area("scripts/welcome.yaml"),
      certain ? "script:named" : undefined,
    );
    assert.equal(
      data.domain("scripts/welcome.yaml"),
      certain ? "script" : undefined,
    );
    assert.equal(
      data.instanceIndex("scripts/welcome.yaml")?.items[0]?.domain,
      certain ? "script" : undefined,
    );
    assert.deepEqual(
      data.symbols.map((s) => s.id),
      certain ? ["script.welcome"] : [],
    );
  }
});

test("cyclic package owners cannot leak cached blueprint domains to shared descendants", async () => {
  const files = {
    [configuration]: "homeassistant:\n  packages: !include_dir_named packages",
    "packages/room.yaml": "template: !include ../body.yaml",
    "body.yaml": "- use_blueprint: {path: sensor.yaml}",
  };
  const parsed = new Map<string, ParsedFile>();
  const valid = await fixture(files, [], parsed);
  assert.equal(valid.instanceIndex("body.yaml")?.items[0]?.domain, "template");
  files["packages/room.yaml"] += "\nsensor: !include room.yaml";
  parsed.delete("packages/room.yaml");
  const cyclic = await fixture(files, [], parsed);
  assert.equal(cyclic.domain("body.yaml"), undefined);
  assert.equal(cyclic.instanceIndex("body.yaml"), undefined);
  files["packages/room.yaml"] = "template: !include ../body.yaml";
  parsed.delete("packages/room.yaml");
  const restored = await fixture(files, [], parsed);
  assert.equal(
    restored.instanceIndex("body.yaml")?.items[0]?.domain,
    "template",
  );
});

test("dashboard navigation indexes declared roots, view selections and real navigation fields", async () => {
  const panel = [
    "views:",
    '  - title: "🌙 Home"',
    "    path: 'start'",
    "    cards:",
    "      - type: button",
    "        tap_action: {action: navigate, navigation_path: '/other-wall/room?mode=1'}",
    "      - type: custom:example",
    "        options: {action: navigate, navigation_path: /unused}",
    "  - title: Details",
    "    subview: true",
    "    back_path: /wall-panel/start",
  ].join("\r\n");
  const other =
    "views: [{path: room, cards: [{type: area, navigation_path: /wall-panel}]}]";
  const files: Record<string, string> = {
    [configuration]: `lovelace:
  dashboards:
    wall-panel: {mode: yaml, title: Wall, filename: wall/home.yaml}
    other-wall: {mode: yaml, filename: other.yml}
`,
    "wall/home.yaml": panel,
    "other.yml": other,
  };
  const data = await fixture(files);
  assert.deepEqual([...data.dashboardViews("other-wall")!.keys()], ["room"]);
  assert.equal(data.dashboardViews("unknown"), undefined);
  assert.deepEqual(
    data
      .dashboardRoutes()
      .map(({ file, path, title, start, end }) => [
        file,
        path,
        title,
        files[file].slice(start, end),
      ]),
    [
      ["wall/home.yaml", "/wall-panel", "Wall", ""],
      ["wall/home.yaml", "/wall-panel/start", "🌙 Home", "'start'"],
      ["wall/home.yaml", "/wall-panel/1", "Details", "Details"],
      ["other.yml", "/other-wall", "other-wall", ""],
      ["other.yml", "/other-wall/room", "room", "room"],
    ],
  );
  assert.deepEqual(
    data
      .dashboardLinks()
      .map(({ file, path, start, end }) => [
        file,
        path,
        files[file].slice(start, end),
      ]),
    [
      ["wall/home.yaml", "/other-wall/room", "'/other-wall/room?mode=1'"],
      ["wall/home.yaml", "/wall-panel/start", "/wall-panel/start"],
      ["other.yml", "/wall-panel", "/wall-panel"],
    ],
  );
});

test("cached dashboards follow changed declarations without rewriting literal links or reading unchanged files", async () => {
  const parsed = new Map<string, ParsedFile>();
  const files = {
    [configuration]:
      "lovelace:\n  dashboards:\n    first-wall: {mode: yaml, title: First, filename: panel.yaml}",
    "panel.yaml":
      "views: [{path: home, subview: true, back_path: /first-wall}]",
  };
  const first = await fixture(files, [], parsed);
  files[configuration] = files[configuration]
    .replace("first-wall", "next-wall")
    .replace("First", "Next");
  parsed.delete(configuration);
  const reads: string[] = [];
  const next = await fixture(files, reads, parsed);
  assert.deepEqual(reads, [configuration]);
  assert.deepEqual(
    first.dashboardRoutes().map((route) => route.path),
    ["/first-wall", "/first-wall/home"],
  );
  assert.deepEqual(
    next.dashboardRoutes().map((route) => route.path),
    ["/next-wall", "/next-wall/home"],
  );
  assert.equal(next.dashboardRoutes()[0].title, "Next");
  assert.deepEqual(
    next.dashboardLinks().map((link) => link.path),
    ["/first-wall"],
  );
  files[configuration] = "lovelace: {}";
  parsed.delete(configuration);
  const removed = await fixture(files, [], parsed);
  assert.deepEqual(removed.dashboardRoutes(), []);
  assert.deepEqual(removed.dashboardLinks(), []);
});

test("missing, private, ambiguous and unrelated dashboard sources produce no navigation", async () => {
  const panel = "views: [{path: home, subview: true, back_path: /wall-panel}]";
  const data = await fixture({
    [configuration]: `script: !include reused.yaml
lovelace:
  dashboards:
    first-wall: {mode: yaml, filename: shared.yaml}
    second-wall: {mode: yaml, filename: shared.yaml}
    third-wall: {mode: yaml, filename: reused.yaml}
    missing-wall: {mode: yaml, filename: missing.yaml}
    stored-wall: {mode: storage, filename: stored.yaml}
    private-wall: {mode: yaml, filename: secrets.yaml}
    unsafe-wall: {mode: yaml, filename: ../outside.yaml}
    tagged-wall: {mode: yaml, filename: !secret name}
    invalid: {mode: yaml, filename: invalid.yaml}
`,
    "shared.yaml": panel,
    "reused.yaml": panel,
    "stored.yaml": panel,
    "invalid.yaml": panel,
    "secrets.yaml": panel,
    "ui-lovelace.yaml": panel,
  });
  assert.deepEqual(data.dashboardRoutes(), []);
  assert.deepEqual(data.dashboardLinks(), []);
});

test("reject unsupported dashboard shapes, indirect routes and broken YAML", async () => {
  for (const panel of [
    "views: [",
    "views: {}",
    "strategy: {}\nviews: []",
    "views: !include views.yaml",
    "views: [{path: !secret view}]",
    "views: [{path: start, path: home}]",
    "views: [&view {path: home}, *view]",
    "views: [{<<: {path: home}}]",
    "views: [{subview: true, back_path: !secret destination}]",
  ]) {
    const data = await fixture({
      [configuration]:
        "lovelace:\n  dashboards:\n    wall-panel: {mode: yaml, filename: panel.yaml}",
      "panel.yaml": panel,
    });
    assert.deepEqual(data.dashboardRoutes(), [], panel);
    assert.deepEqual(data.dashboardLinks(), [], panel);
  }
});

test("an empty include points to its tag without creating a link", async () => {
  const text = "automation: !include # choose a file";
  const data = await fixture({ [configuration]: text });
  assert.deepEqual(data.missingPaths(configuration), [{ start: 12, end: 20 }]);
  assert.deepEqual(data.links.get(configuration), []);
});

test("empty secret keys surface through includes without opening secrets.yaml", async () => {
  const reads: string[] = [];
  const path = "service.yaml";
  const data = await fixture(
    {
      [configuration]: "service: !include service.yaml",
      [path]: "password: !secret",
      "secrets.yaml": "token: private",
    },
    reads,
  );
  assert.deepEqual(reads, [configuration, path]);
  assert.deepEqual(data.secretRefs(path), []);
  assert.deepEqual(data.missingSecretKeys(path), [{ start: 10, end: 17 }]);
  const [link] = data.links.get(configuration)!;
  assert.deepEqual(data.includeProblems.nested.get(link), [
    {
      path,
      start: 10,
      end: 17,
      label: "Missing secret key",
      message: "Enter a key after !secret.",
    },
  ]);
});

test("linked entity references distinguish swapped script IDs from action keys", async () => {
  const data = await fixture({
    [configuration]: "automation: !include calls.yaml",
    "calls.yaml": `- actions:
    - action: script.first
    - action: script.second
    - action: script.turn_on
      target:
        entity_id: script.first
    - action: script.turn_off
      target:
        entity_id: script.second`,
  });
  const ids = scriptIdentities([
    { entity_id: "script.first", script_key: "second", ownership: "file" },
    { entity_id: "script.second", script_key: "first", ownership: "file" },
  ]);
  const lines = (id: string, linked = true) =>
    data
      .entityReferences(id, linked ? ids : undefined)
      .map((hit) => hit.start.line);
  assert.deepEqual(lines("script.first"), [3, 6]);
  assert.deepEqual(lines("script.second"), [2, 9]);
  assert.deepEqual(lines("script.first", false), [2, 6]);
  assert.deepEqual(
    data.entityReferences("script.first", scriptIdentities([])),
    [],
  );
});

test("allow valid JSON !include without warning or reading the file", async () => {
  const reads: string[] = [];
  const data = await fixture(
    {
      [configuration]: [
        "google_assistant:",
        "  service_account: !include SERVICE_ACCOUNT.json",
        "  missing: !include missing.json",
        "  hidden: !include .secret.json",
        "  other: !include notes.txt",
      ].join("\n"),
      "SERVICE_ACCOUNT.json": '{"private_key": "secret"}',
      ".secret.json": "{}",
      "notes.txt": "plain text",
    },
    reads,
  );
  const [valid, missing, hidden, other] = data.links.get(configuration)!;
  assert.equal(valid.problem, undefined);
  assert.deepEqual(valid.targets, []);
  assert.ok(!reads.includes("SERVICE_ACCOUNT.json"));
  assert.ok(!data.links.has("SERVICE_ACCOUNT.json"));
  assert.equal(missing.problem, "Include target not found or unavailable.");
  assert.equal(
    hidden.problem,
    "Spook skips hidden, private and external paths.",
  );
  assert.equal(other.problem, "Spook only follows YAML files.");
});
