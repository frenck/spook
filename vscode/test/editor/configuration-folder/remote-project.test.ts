import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import type { Disposable, WorkspaceFolder } from "vscode";

import { waitFor } from "../../wait-for.ts";
import { fakeHome, part } from "./home.ts";
import { openWindow, settle } from "./vscode.ts";

const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");
const { remoteConfigurationChanges } =
  await import("../../../src/editor/configuration/watchers.ts");

const configuration = "configuration.yaml";
const lampPath = "blueprints/script/me/lamp.yaml";
const lamp = (selector: string) =>
  `blueprint:\n  name: Lamp\n  domain: script\n  input:\n    lamp:\n      selector: {${selector}: {}}\nsequence: []\n`;
const lampOf = (light: string, path = "me/lamp.yaml") =>
  `use_blueprint:\n  path: ${path}\n  input: {lamp: ${light}}\n`;
const turnsOn = (light: string) =>
  `sequence:\n  - action: light.turn_on\n    target: {entity_id: ${light}}\n`;

const watching: Disposable[] = [];
afterEach(() => {
  for (const watcher of watching.splice(0)) watcher.dispose();
});

// A home with this many scripts, and the project VS Code makes of it.
function scripts(count: number, text = "sequence: []\n") {
  const paths = Array.from(
    { length: count },
    (_, i) => `scripts/${String(i).padStart(3, "0")}.yaml`,
  );
  const server = fakeHome({
    [configuration]: "script: !include_dir_named scripts\n",
    ...Object.fromEntries(paths.map((path) => [path, text])),
  });
  const view = openWindow(server);
  view.workspace.fs = view.provider;
  const projects = configurationProjects();
  projects.readHomesWith(view.folders.home);
  // Without a watcher, a window looks at nothing again.
  watching.push(view.provider.watch(view.root, { recursive: true }));
  const [folder] = view.workspace.workspaceFolders as WorkspaceFolder[];

  // The files of every question so far, and starts counting again.
  function asked() {
    const questions = server
      .sent("read")
      .map(({ fields }) =>
        fields.files.map(({ path }: { path: string }) => path),
      );
    server.requests.length = 0;
    return questions as string[][];
  }

  return {
    server,
    paths,
    view,
    projects,
    scan: async () => (await projects.forFolder(folder))?.data,
    asked,
    // Somebody else changed something, and this window looks again.
    async look() {
      view.events.length = 0;
      view.focus(false);
      view.focus(true);
      await waitFor("news of the change", () => view.events.length > 0);
      remoteConfigurationChanges(projects, view.events.splice(0));
      asked();
    },
  };
}

test("five hundred files of a home take a handful of requests, and keep their order", async () => {
  const { scan, asked, paths } = scripts(500);
  const data = await scan();
  assert.deepEqual([...data!.links.keys()], [configuration, ...paths]);
  assert.equal(data!.limited, false);

  const questions = asked();
  assert.equal(questions.length, 6);
  assert.deepEqual(questions.flat(), [configuration, ...paths]);
});

test("what does not fit in an answer is asked again, and a large file goes by itself", async () => {
  const text = "sequence: [] #" + "x".repeat(part / 4);
  const { server, scan, asked, paths } = scripts(10, text);
  server.put(paths[1], "sequence: [] #" + "x".repeat(part + 1));
  const data = await scan();
  assert.deepEqual([...data!.links.keys()], [configuration, ...paths]);

  const questions = asked();
  assert.ok(questions.length < paths.length);
  // Its two parts.
  assert.equal(questions.flat().filter((path) => path === paths[1]).length, 2);
});

test("a file that is closed or just gone says nothing about the others", async () => {
  const { server, scan, paths } = scripts(5);
  server.closed.set(paths[1], "keys");
  // Between the list of the folder and the question for its files.
  server.state.before = (command, { files }) => {
    if (command === "read" && files.length > 1) server.files.delete(paths[3]);
  };
  const data = await scan();
  const links = data!.links;
  assert.deepEqual(
    [...links.keys()],
    [configuration, paths[0], paths[2], paths[4]],
  );
  assert.match(links.get(configuration)![0].problem!, /Could not read/);
});

test("a connection lost halfway leaves no project with holes, and the next scan is whole", async () => {
  const { server, scan, asked, paths, view } = scripts(300);
  let questions = 0;
  server.state.before = (command) => {
    if (command !== "read" || ++questions < 3) return;
    throw Object.assign(new Error("Connection lost"), { code: "disconnected" });
  };
  assert.equal(await scan(), undefined);
  // Not one more for each of the files that are left.
  assert.ok(asked().length <= 4);

  server.state.before = undefined;
  view.reconnect();
  assert.equal((await scan())!.links.size, paths.length + 1);
});

test("a scan nobody needs any more asks for nothing more", async () => {
  const { server, scan, asked, projects } = scripts(500);
  server.state.before = (command, { files }) => {
    if (command === "read" && files.length > 1) projects.invalidate();
  };
  assert.equal(await scan(), undefined);
  await settle();
  assert.equal(asked().length, 2);
});

test("only a file that changed, came or went is read again", async () => {
  const { server, scan, asked, look, paths } = scripts(300);
  await scan();

  server.put(paths[7], "sequence: !include ../other.yaml\n");
  await look();
  const saved = await scan();
  // Its new text counts, also for what it includes now.
  assert.equal(saved!.links.get(paths[7])![0].path, "../other.yaml");
  assert.deepEqual(asked(), [[paths[7]]]);

  const added = "scripts/new.yaml";
  server.put(added, "sequence: []\n");
  await look();
  assert.ok((await scan())!.links.has(added));
  assert.deepEqual(asked(), [[added]]);

  server.files.delete(paths[8]);
  await look();
  assert.ok(!(await scan())!.links.has(paths[8]));
  assert.deepEqual(asked(), []);
});

test("a blueprint is read in every scan, and what its inputs are follows it", async () => {
  const { server, scan, asked, look, paths } = scripts(3);
  server.put(lampPath, lamp("text"));
  server.put(paths[0], lampOf("light.hall"));
  const found = async () =>
    (await scan())!.entityReferences("light.hall").length;
  assert.equal(await found(), 0);
  asked();

  server.put(paths[1], "sequence: [] # saved\n");
  await look();
  assert.equal(await found(), 0);
  assert.deepEqual(asked(), [[paths[1]], [lampPath]]);

  server.put(lampPath, lamp("entity"));
  await look();
  assert.equal(await found(), 1);
  // With the script that uses it: other inputs can be entities now.
  assert.deepEqual(asked(), [[lampPath], [paths[0]]]);
});

test("a save reads every script with an entity in a blueprint in one question", async () => {
  const { server, scan, asked, look, paths } = scripts(
    51,
    lampOf("light.hall"),
  );
  server.put(lampPath, lamp("entity"));
  server.put(paths[50], turnsOn("light.hall"));
  assert.equal((await scan())!.entityReferences("light.hall").length, 51);
  asked();

  server.put(paths[50], turnsOn("light.porch"));
  await look();
  assert.equal((await scan())!.entityReferences("light.hall").length, 50);
  assert.deepEqual(asked(), [[paths[50]], [lampPath], paths.slice(0, 50)]);
});

test("a blueprint folder that went between two scans says nothing about its inputs", async () => {
  const { server, scan, look, paths } = scripts(3);
  server.put("blueprints/script/a.b/lamp.yaml", lamp("entity"));
  server.put(paths[0], lampOf("light.hall", "a.b/lamp.yaml"));
  assert.equal((await scan())!.entityReferences("light.hall").length, 1);

  // Two times news, and nobody asked for the project in between.
  server.put("extra.yaml", "");
  await look();
  server.files.delete("blueprints/script/a.b/lamp.yaml");
  server.folders.delete("blueprints/script/a.b");
  await look();
  assert.equal((await scan())!.entityReferences("light.hall").length, 0);
});

test("a change that no event named is found, also after a look at 200 other folders", async () => {
  const { server, scan, look, paths, view } = scripts(2, turnsOn("light.hall"));
  assert.equal((await scan())!.entityReferences("light.hall").length, 2);
  const others = Array.from({ length: 200 }, (_, i) => "www/" + i);
  for (const folder of others) server.put(folder + "/page.txt", "");
  await look();
  for (const folder of others)
    await view.provider.readDirectory(view.at(folder));

  server.put(paths[1], turnsOn("light.bedroom"));
  server.put("extra.yaml", "");
  await look();
  const data = (await scan())!;
  assert.equal(data.entityReferences("light.hall").length, 1);
  assert.equal(data.entityReferences("light.bedroom").length, 1);
});

test("a file that is added in front comes first in what is found", async () => {
  const { server, scan, look, paths } = scripts(2, turnsOn("light.hall"));
  await scan();
  const added = "scripts/000-a.yaml";
  server.put(added, turnsOn("light.hall"));
  await look();
  const data = (await scan())!;
  assert.deepEqual(
    data.entityReferences("light.hall").map(({ path }) => path),
    [added, ...paths],
  );
});

test("scripts that were automations are scripts, also when there are too many to follow", async () => {
  const { server, scan, look } = scripts(513);
  server.put(configuration, "automation: !include_dir_list scripts\n");
  assert.equal((await scan())!.symbols.length, 0);

  server.put(configuration, "script: !include_dir_named scripts\n");
  server.put("extra.yaml", "");
  await look();
  const data = (await scan())!;
  assert.equal(data.limited, true);
  assert.equal(data.symbols.length, 511);
});

test("five hundred files that are named one by one take as few requests as a folder", async () => {
  const { server, scan, asked, paths } = scripts(500);
  const named = paths.map((path, i) => `  - !include ${path} # ${i}\n`);
  server.put(configuration, "automation:\n" + named.join(""));
  assert.deepEqual(
    [...(await scan())!.links.keys()],
    [configuration, ...paths],
  );
  const questions = asked();
  assert.ok(questions.length <= 7);
  assert.deepEqual(questions.flat(), [configuration, ...paths]);
});

test("a connection lost in the second part of a file leaves no project with holes", async () => {
  const { server, scan, paths, view } = scripts(
    1,
    "sequence: [] #" + "x".repeat(part),
  );
  server.state.before = (_command, { files }) => {
    if (!files?.[0].offset) return;
    view.disconnect("reconnecting");
    throw Object.assign(new Error("Connection lost"), { code: "disconnected" });
  };
  assert.equal(await scan(), undefined);

  server.state.before = undefined;
  view.reconnect();
  assert.deepEqual(
    [...(await scan())!.links.keys()],
    [configuration, ...paths],
  );
});

test("oversized files of a home are never asked for or indexed", async () => {
  const { server, scan, asked, paths } = scripts(3);
  server.put(paths[1], "#".repeat(1_000_001));
  const data = (await scan())!;
  assert.deepEqual([...data.links.keys()], [configuration, paths[0], paths[2]]);
  assert.ok(!asked().flat().includes(paths[1]));
});

test("a search through the files of a home shares its questions", async () => {
  const { scan, asked, paths } = scripts(150);
  const data = (await scan())!;
  asked();
  const read = data.sourceReader(paths);
  for (const path of paths) assert.equal(await read(path), "sequence: []\n");
  assert.equal(asked().length, 2);
});

test("a change right after a named file was read is found the next time a window looks", async () => {
  const { server, scan, look, paths } = scripts(1);
  server.put(
    configuration,
    `automation: !include first.yaml\nscript: !include ${paths[0]}\n`,
  );
  server.put("first.yaml", "[]\n");
  server.put(paths[0], "lights:\n  sequence: !include ../hall.yaml\n");
  server.put("hall.yaml", "- action: light.turn_on\n");
  server.state.after = (command, { files }) => {
    if (command !== "read" || files.at(-1).path !== paths[0]) return;
    server.state.after = undefined;
    server.put(paths[0], "lights: !include ../gate.yaml\n");
  };
  assert.ok((await scan())!.links.has("hall.yaml"));

  await look();
  assert.equal((await scan())!.links.get(paths[0])![0].path, "../gate.yaml");
});

test("a named file that comes right after the others were read is found too", async () => {
  const { server, scan, look } = scripts(1);
  server.put(
    configuration,
    "automation: !include first.yaml\nscript: !include scripts/later.yaml\n",
  );
  server.put("first.yaml", "[]\n");
  server.state.after = (command, { files }) => {
    if (command === "read" && files[0].path === "first.yaml")
      server.put("scripts/later.yaml", "{}\n");
  };
  assert.ok(!(await scan())!.links.has("scripts/later.yaml"));

  server.state.after = undefined;
  await look();
  assert.ok((await scan())!.links.has("scripts/later.yaml"));
});

test("a change right after a blueprint was read is found the next time a window looks", async () => {
  const other = "blueprints/script/other/lamp.yaml";
  const { server, scan, look, paths } = scripts(2, lampOf("light.hall"));
  server.put(lampPath, lamp("entity"));
  server.put(other, lamp("text"));
  server.put(paths[1], lampOf("light.porch", "other/lamp.yaml"));
  server.state.after = (command, { files }) => {
    if (command !== "read" || files.at(-1).path !== other) return;
    server.state.after = undefined;
    server.put(other, lamp("entity"));
  };
  assert.equal((await scan())!.entityReferences("light.porch").length, 0);

  await look();
  assert.equal((await scan())!.entityReferences("light.porch").length, 1);
});

test("named files in more folders than Spook looks in give the ones it did look in", async () => {
  const { server, scan } = scripts(0);
  const paths = Array.from({ length: 300 }, (_, i) => `rooms/${i}/lamp.yaml`);
  for (const path of paths) server.put(path, "{}\n");
  const named = paths.map((path) => `  - !include ${path}\n`);
  server.put(configuration, "automation:\n" + named.join(""));
  const data = (await scan())!;
  assert.equal(data.limited, true);
  // The folder of the configuration and the one with the rooms count too.
  assert.deepEqual(
    [...data.links.keys()],
    [configuration, ...paths.slice(0, 254)],
  );
});

test("files behind another include follow its place, also when there are too many to follow", async () => {
  const { server, scan, look } = scripts(2);
  server.put(configuration, "script: !include bridge.yaml\n");
  server.put("bridge.yaml", "!include mid.yaml\n");
  server.put("mid.yaml", "!include_dir_named scripts\n");
  assert.equal((await scan())!.symbols.length, 2);

  server.put(
    configuration,
    "automation: !include bridge.yaml\nscene: !include_dir_list many\n",
  );
  for (let i = 0; i < 513; i++) server.put(`many/${i}.yaml`, "{}\n");
  await look();
  const data = (await scan())!;
  assert.equal(data.limited, true);
  assert.equal(data.symbols.length, 0);
});

test("a file that changed before it got another place starts the scan again", async () => {
  const { server, scan, look, paths } = scripts(1);
  const text = (light: string) =>
    `lights:\n  sequence:\n    - action: light.turn_on\n      target: {entity_id: ${light}}\n`;
  server.put(configuration, "unknown: !include bridge.yaml\n");
  server.put("bridge.yaml", `!include ${paths[0]}\n`);
  server.put(paths[0], text("light.hall"));
  await scan();

  server.put(configuration, "script: !include bridge.yaml\n");
  await look();
  server.state.before = (command, { files }) => {
    if (command !== "read" || files[0].path !== paths[0]) return;
    server.state.before = undefined;
    server.put(paths[0], text("light.gate"));
  };
  assert.equal(await scan(), undefined);
  const data = (await scan())!;
  assert.equal(server.state.before, undefined);
  assert.equal(data.entityReferences("light.hall").length, 0);
  assert.equal(data.entityReferences("light.gate").length, 1);
});

test("a file that changed before its inputs were read starts the scan again", async () => {
  const { server, scan, look, paths } = scripts(2, lampOf("light.hall"));
  server.put(lampPath, lamp("entity"));
  await scan();

  server.put(paths[1], "sequence: []\n");
  await look();
  server.state.before = (command, { files }) => {
    if (command !== "read" || files[0].path !== paths[0]) return;
    server.state.before = undefined;
    // As long as it was, with another input.
    server.put(paths[0], lampOf("light.hall").replace("lamp:", "door:"));
  };
  assert.equal(await scan(), undefined);
  assert.equal((await scan())!.blueprintInputs.files.size, 0);
  assert.equal(server.state.before, undefined);
});

test("a folder with more than the home lists makes the project incomplete", async () => {
  const { server, scan, paths } = scripts(3);
  server.state.most = 2;
  const data = (await scan())!;
  assert.deepEqual([...data.links.keys()], [configuration, paths[0], paths[1]]);
  assert.equal(data.limited, true);
});

test("a file that is included more than once is asked for once", async () => {
  const { server, scan, asked, paths } = scripts(3);
  const large = "sequence: [] #";
  server.put(paths[0], large + "x".repeat(part - large.length));
  server.put(paths[1], `sequence: !include ${paths[2].slice(8)}\n`);
  server.put(
    configuration,
    "automation:\n" +
      `  - !include ${paths[0]}\n`.repeat(12) +
      "  - !include small.yaml\nscript: !include_dir_named scripts\n",
  );
  server.put("small.yaml", "{}\n");
  await scan();
  assert.deepEqual(asked(), [
    [configuration],
    [paths[0], "small.yaml"],
    // It did not fit next to the large one.
    ["small.yaml"],
    [paths[1], paths[2]],
  ]);
});

test("a scan that stopped does not ask for the next part of a file", async () => {
  const { server, scan, projects } = scripts(1, "#".repeat(part + 1));
  server.state.after = (command, { files }) => {
    if (command === "read" && files[0].path !== configuration)
      projects.invalidate();
  };
  assert.equal(await scan(), undefined);
  await settle();
  assert.equal(server.sent("read").length, 2);
});

test("a path that is too long for the home is not found", async () => {
  const { server, scan, asked, paths } = scripts(2);
  const long = `scripts/${"a".repeat(600)}/${"b".repeat(600)}.yaml`;
  server.put(long, "sequence: []\n");
  server.put(paths[0], `sequence: !include ${long.slice(8)}\n`);
  const data = (await scan())!;
  assert.deepEqual([...data.links.keys()], [configuration, ...paths]);
  assert.match(data.links.get(paths[0])![0].problem!, /not found/);
  assert.ok(!asked().flat().includes(long));
});

test("closing an editor that did not follow the file reads the file", async () => {
  const { server, scan, look, paths, view, projects } = scripts(
    1,
    turnsOn("light.hall"),
  );
  const doc = view.open(paths[0], turnsOn("light.hall"));
  await scan();
  server.put(paths[0], turnsOn("light.gate"));
  await look();
  assert.equal((await scan())!.entityReferences("light.hall").length, 1);

  view.close(doc);
  projects.edit(view.workspace.workspaceFolders[0], doc.uri);
  const data = (await scan())!;
  assert.equal(data.entityReferences("light.hall").length, 0);
  assert.equal(data.entityReferences("light.gate").length, 1);
});

// How often the home was asked for this.
const count = (server: ReturnType<typeof fakeHome>, command: string) =>
  server.sent(command).length;

// A home that does four things at a time, and lets 200 wait.
function queue(server: ReturnType<typeof fakeHome>) {
  let waiting = 0;
  let refused = 0;
  server.state.before = async () => {
    if (++waiting > 204) refused++;
    await settle(1);
    waiting--;
  };
  return () => refused;
}

test("250 named files in folders of their own take a few questions, one at a time", async () => {
  const { server, scan, asked, look } = scripts(0);
  const paths = Array.from({ length: 250 }, (_, i) => `rooms/${i}/lamp.yaml`);
  for (const path of paths) server.put(path, "{}\n");
  const named = paths.map((path) => `  - !include ${path}\n`);
  server.put(configuration, "automation:\n" + named.join(""));
  const refused = queue(server);
  const data = (await scan())!;
  assert.equal(data.limited, false);
  assert.deepEqual([...data.links.keys()], [configuration, ...paths]);
  assert.equal(refused(), 0);
  // The root for the window and for the scan, and the folders of a hundred
  // includes at a time.
  assert.equal(count(server, "list"), 5);
  assert.equal(asked().length, 4);

  server.put(configuration, "automation:\n" + named.join("") + "# saved\n");
  await look();
  assert.equal((await scan())!.links.size, paths.length + 1);
  assert.ok(count(server, "list") <= 3);
  assert.deepEqual(asked(), [[configuration]]);
});

test("files that are named later take no room from a directory before them", async () => {
  const { server, scan, paths } = scripts(2);
  const named = Array.from(
    { length: 130 },
    (_, i) => `rooms/${i}/child/lamp.yaml`,
  );
  for (const path of named) server.put(path, "{}\n");
  server.put(
    configuration,
    "script: !include_dir_named scripts\nautomation:\n" +
      named.map((path) => `  - !include ${path}\n`).join(""),
  );
  const data = (await scan())!;
  assert.equal(data.limited, true);
  // As on a disk: 256 folders, with the root, the scripts and the rooms.
  assert.deepEqual(
    [...data.links.keys()],
    [configuration, ...paths, ...named.slice(0, 126)],
  );
  assert.ok(count(server, "list") <= 12);
});

test("a change of many files with inputs starts the scan again once", async () => {
  const { server, scan, look, paths } = scripts(51, lampOf("light.hall"));
  server.put(lampPath, lamp("entity"));
  await scan();

  server.put(paths[50], "sequence: []\n");
  await look();
  for (const path of paths.slice(0, 50)) server.put(path, lampOf("light.gate"));
  assert.equal(await scan(), undefined);
  const data = (await scan())!;
  assert.equal(data.entityReferences("light.gate").length, 50);
  assert.equal(data.entityReferences("light.hall").length, 0);
});

test("five hundred files that get another place come together", async () => {
  const { server, scan, asked, look } = scripts(500);
  server.put("bridge.yaml", "!include mid.yaml\n");
  server.put("mid.yaml", "!include_dir_named scripts\n");
  for (let i = 0; i < 12; i++) server.put(`scenes/${i}.yaml`, "{}\n");
  server.put(
    configuration,
    "script: !include bridge.yaml\nscene: !include_dir_list scenes\n",
  );
  // Too many files, so what the bridge leads to has no place yet.
  assert.equal((await scan())!.limited, true);

  server.put(configuration, "script: !include bridge.yaml\n");
  await look();
  assert.equal((await scan())!.symbols.length, 500);
  assert.ok(asked().length <= 8);
});

test("a file that came with another one is not asked for again", async () => {
  const { server, scan, asked, paths } = scripts(100);
  for (const [i, path] of paths.entries()) {
    const next = paths[i + 1]?.slice("scripts/".length) ?? "../outside.yaml";
    server.put(path, `sequence: !include ${next}\n`);
  }
  server.put("outside.yaml", "[]\n");
  assert.ok((await scan())!.links.has("outside.yaml"));
  assert.deepEqual(asked(), [[configuration], paths, ["outside.yaml"]]);
});

test("a scan that stopped while it listed folders does not list them again", async () => {
  const { server, scan, projects, view } = scripts(0);
  const named = Array.from({ length: 50 }, (_, i) => `rooms/${i}/lamp.yaml`);
  for (const path of named) server.put(path, "{}\n");
  server.put(
    configuration,
    "automation:\n" + named.map((path) => `  - !include ${path}\n`).join(""),
  );
  server.state.before = async (command, { folders }) => {
    if (command !== "list" || !folders[0].path) return;
    server.state.before = undefined;
    await view.provider.createDirectory(view.at("other"));
    projects.invalidate();
  };
  assert.equal(await scan(), undefined);
  await settle();
  // The other one is for the folder that was made.
  const ahead = server
    .sent("list")
    .filter(({ fields }) => fields.folders[0].path === "rooms/49");
  assert.equal(ahead.length, 1);
  assert.ok(count(server, "list") <= 3);
  assert.equal(count(server, "read"), 1);
});

test("a folder that is cut counts, also when many folders came after it", async () => {
  const { server, scan } = scripts(0);
  const named = Array.from({ length: 201 }, (_, i) => `rooms/${i}/lamp.yaml`);
  for (const path of named) server.put(path, "{}\n");
  for (let i = 0; i < 300; i++) server.put(`rooms/0/a${i}.txt`, "");
  server.state.most = 250;
  server.put(
    configuration,
    "automation:\n" + named.map((path) => `  - !include ${path}\n`).join(""),
  );
  assert.equal((await scan())!.limited, true);
});

test("a folder that is not there is not asked for in every scan", async () => {
  const { server, scan, asked, look, paths } = scripts(2, lampOf("light.hall"));
  server.put(paths[1], lampOf("light.hall", "gone/away/lamp.yaml"));
  server.put(lampPath, lamp("entity"));
  await scan();
  assert.ok(
    !asked()
      .flat()
      .some((path) => path.includes("gone")),
  );

  server.put("extra.yaml", "");
  await look();
  await scan();
  assert.equal(count(server, "list"), 0);
});

test("looking ahead takes the first folders, and stops with its scan", async () => {
  const { server, view } = scripts(0);
  const paths = Array.from({ length: 100 }, (_, i) => `rooms/${i}/a/b.yaml`);
  for (const path of paths) server.put(path, "{}\n");
  const uris = paths.map(view.at);
  await view.provider.readDirectory(view.root);
  server.requests.length = 0;
  const stopped = new AbortController();
  const { home } = view.folders;
  await home.lookAhead(uris, stopped.signal);
  assert.equal(server.sent("list")[0].fields.folders.length, 199);
  assert.ok(home.known(uris[0]));
  assert.ok(!home.known(uris[99]));

  // One folder in an answer, so there is always more to ask.
  server.state.most = 1;
  server.state.before = () => stopped.abort();
  server.requests.length = 0;
  await assert.rejects(home.lookAhead(uris.slice(90), stopped.signal));
  assert.equal(count(server, "list"), 1);
});
