import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { linkedName, messageLink } from "../../message-link.ts";
import { turns as quiet, waitFor } from "../../wait-for.ts";
import { bytes, fakeHome, part, sha } from "./home.ts";
import { openWindow, overwrite, settle, state, vscode } from "./vscode.ts";

const { FileChangeType } = vscode;
const text = (data: Uint8Array) => new TextDecoder().decode(data);
const lostAnswer = () => {
  throw Object.assign(new Error("Connection lost"), { code: "disconnected" });
};

test("shows every kind of file and folder, the hidden ones too, a folder at a time", async () => {
  const server = fakeHome({
    "configuration.yaml": "a: 1\n",
    ".hidden": "x",
    "www/floor plan.png": "\u0000\u0001",
    "custom_components/spook/__pycache__/sensor.pyc": "\u0000",
  });
  const { provider, root, at } = openWindow(server);
  await settle();

  assert.deepEqual(await provider.readDirectory(root), [
    [".hidden", 1],
    ["configuration.yaml", 1],
    ["custom_components", 2],
    ["www", 2],
  ]);
  assert.deepEqual(await provider.readDirectory(at("www")), [
    ["floor plan.png", 1],
  ]);
  assert.equal((await provider.stat(at("www/floor plan.png"))).size, 2);
  assert.equal((await provider.stat(at("www"))).type, 2);
  // Nobody opened this one, so nobody asked the home about it.
  assert.ok(
    server
      .sent("list")
      .every(({ fields }) =>
        fields.folders.every(
          ({ path }: { path: string }) => !path.includes("__pycache__"),
        ),
      ),
  );
});

test("what Home Assistant keeps for itself stays out of sight, until somebody wants to see it", async () => {
  const setting = "spook.configurationFolder.hideSystemFiles";
  const server = fakeHome({
    ".HA_VERSION": "2026.12.3",
    ".ha_run.lock": "{}",
    ".storage/auth": "{}",
    "backups/one.tar": "x",
    "configuration.yaml": "a: 1\n",
    "data/history.db": "x",
    "data/notes.yaml": "",
    "home-assistant_v2.db": "x",
    "www/.HA_VERSION": "mine",
  });
  server.closed.set(".storage", "settings");
  server.closed.set("backups", "backup");
  server.closed.set("data/history.db", "database");
  server.closed.set("home-assistant_v2.db", "database");
  const { provider, root, at, events } = openWindow(server);
  await settle();
  const names = async (folder = root) =>
    (await provider.readDirectory(folder)).map(([name]: [string]) => name);

  // A backup is somebody's own, and so is a file that only has the name.
  const own = ["backups", "configuration.yaml", "data", "www"];
  assert.deepEqual(await names(), own);
  assert.deepEqual(await names(at("data")), ["notes.yaml"]);
  assert.deepEqual(await names(at("www")), [".HA_VERSION"]);

  // Out of sight is not what keeps it closed.
  await assert.rejects(provider.readFile(at(".storage/auth")));
  await assert.rejects(
    provider.writeFile(at("home-assistant_v2.db"), bytes("y"), overwrite),
    /Closed: this is the database/,
  );
  assert.equal(text(await provider.readFile(at(".HA_VERSION"))), "2026.12.3");

  async function choose(hide: boolean) {
    state.settings[setting] = hide;
    events.length = 0;
    for (const changed of state.handlers.settings)
      changed({ affectsConfiguration: (name: string) => name === setting });
    return events.map(({ type, uri }) => [type, uri.path.split("House/")[1]]);
  }
  const system = [
    ".HA_VERSION",
    ".ha_run.lock",
    ".storage",
    "data/history.db",
    "home-assistant_v2.db",
  ];
  const told = async (hide: boolean, type: number) =>
    assert.deepEqual(
      (await choose(hide)).sort(),
      system.map((path) => [type, path]),
    );
  await told(false, FileChangeType.Created);
  assert.deepEqual(
    await names(),
    [...own, ...system.filter((path) => !path.includes("/"))].sort(),
  );
  await assert.rejects(provider.readFile(at(".storage/auth")));

  await told(true, FileChangeType.Deleted);
  assert.deepEqual(await names(), own);
});

test("a folder with too much in it says so once, and still opens every file", async () => {
  const server = fakeHome({ "www/a.png": "a", "www/b.png": "b", "c.yaml": "" });
  server.state.most = 2;
  server.put("www/c.png", "c");
  const { provider, at, root, messages } = openWindow(server);
  await settle();
  await provider.readDirectory(root);
  assert.deepEqual(messages(), []);

  assert.equal((await provider.readDirectory(at("www"))).length, 2);
  await provider.readDirectory(at("www"));
  assert.deepEqual(messages(), [
    "www holds more than the Explorer shows here. These are the first 2, by name.",
  ]);
  assert.equal((await provider.stat(at("www/c.png"))).size, 1);
});

test("a file VS Code asks about again and again is one question to the home", async () => {
  const server = fakeHome();
  const { provider, at } = openWindow(server);
  await settle();
  const before = server.requests.length;
  await Promise.all(
    Array.from({ length: 20 }, () => provider.stat(at("configuration.yaml"))),
  );
  assert.ok(server.requests.length - before <= 1);
  await assert.rejects(provider.stat(at("missing.yaml")), {
    code: "FileNotFound",
  });
});

test("reads a file of many parts as one, and never two halves of two versions", async () => {
  const large = "x".repeat(part + 10);
  const server = fakeHome({ "home-assistant.log": large });
  const { provider, at } = openWindow(server);
  assert.equal(text(await provider.readFile(at("home-assistant.log"))), large);

  // Home Assistant starts a new log between the first part and the second.
  let restarts = true;
  server.state.before = (command, { files }) => {
    if (command !== "read" || !files[0].offset || !restarts) return;
    restarts = false;
    server.put("home-assistant.log", large.replaceAll("x", "y"));
  };
  assert.equal(
    text(await provider.readFile(at("home-assistant.log"))),
    large.replaceAll("x", "y"),
  );
});

test("a log that gets lines all the time opens in one go, as it was at the start", async () => {
  const large = "x".repeat(2 * part + 10);
  const server = fakeHome({ "home-assistant.log": large, "a.txt": large });
  const { provider, at } = openWindow(server);
  await settle();
  server.state.before = (command, { files }) => {
    if (command !== "read" || !files[0].offset) return;
    const { path } = files[0];
    server.put(path, server.text(path) + "another line\n");
  };

  const before = server.sent("read").length;
  assert.equal(text(await provider.readFile(at("home-assistant.log"))), large);
  assert.equal(server.sent("read").length - before, 3);
  // Another file is never put together from two versions.
  await assert.rejects(provider.readFile(at("a.txt")));
});

test("what the home keeps closed has a lock and the reason, and is asked for never", async () => {
  const server = fakeHome({
    "configuration.yaml": "a: 1\n",
    ".storage/auth": "tokens",
  });
  server.closed.set(".storage", "settings");
  const { provider, root, at, state, messages } = openWindow(server);
  state.settings["spook.configurationFolder.hideSystemFiles"] = false;

  const entries = await provider.readDirectory(root);
  assert.ok(entries.some(([name]: [string]) => name === ".storage"));
  const shown = state.decorations.provideFileDecoration(at(".storage"));
  assert.equal(shown.badge, "🔒");
  assert.match(shown.tooltip, /^Closed: Home Assistant keeps its own settings/);
  assert.equal(
    state.decorations.provideFileDecoration(at("configuration.yaml")),
    undefined,
  );

  const sent = server.requests.length;
  await assert.rejects(provider.readDirectory(at(".storage")), {
    code: "NoPermissions",
    message: /Closed: Home Assistant keeps/,
  });
  // Once: the Explorer itself says nothing about a folder it cannot open.
  await assert.rejects(provider.readDirectory(at(".storage")));
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /^\.storage · Closed: Home Assistant keeps/);
  await assert.rejects(
    provider.writeFile(at(".storage"), bytes(""), overwrite),
    /Closed/,
  );
  for (const work of [
    provider.delete(at(".storage"), { recursive: true }),
    provider.rename(at(".storage"), at("mine"), { overwrite: false }),
    provider.copy(at(".storage"), at("mine"), { overwrite: false }),
  ])
    await assert.rejects(work, /Closed/);
  assert.equal(server.requests.length, sent);
  // The home has the last word, also for a path nobody listed.
  await assert.rejects(provider.readFile(at(".storage/auth")), /Closed/);
  assert.equal(server.text(".storage/auth"), "tokens");
});

test("the name of a closed folder never becomes a link", async () => {
  const server = fakeHome({ [`${linkedName}/key`]: "" });
  server.closed.set(linkedName, "keys");
  const { provider, root, at, messages } = openWindow(server);
  await provider.readDirectory(root);
  await assert.rejects(provider.readDirectory(at(linkedName)), /Closed/);
  assert.match(messages()[0], /^Lamp .* · Closed: an integration/);
  assert.doesNotMatch(messages()[0], messageLink);
});

test("makes, renames, copies and deletes, and the Explorer hears about each", async () => {
  const server = fakeHome({ "packages/hall.yaml": "a: 1\n" });
  const { provider, root, at, events } = openWindow(server);
  await provider.readDirectory(root);
  await settle();
  events.length = 0;

  await provider.createDirectory(at("scripts"));
  await provider.copy(at("packages/hall.yaml"), at("scripts/hall.yaml"), {
    overwrite: false,
  });
  await provider.rename(at("scripts"), at("python"), { overwrite: false });
  await provider.delete(at("packages"), { recursive: true });
  assert.deepEqual([...server.files.keys()], ["python/hall.yaml"]);
  assert.deepEqual(
    events
      .filter(({ uri }) => uri.path.split("/").length === 3)
      .map(({ type, uri }) => [type, uri.path.split("/").at(-1)]),
    [
      [FileChangeType.Created, "scripts"],
      [FileChangeType.Deleted, "scripts"],
      [FileChangeType.Created, "python"],
      [FileChangeType.Deleted, "packages"],
    ],
  );

  await provider.createDirectory(at("empty"));
  await assert.rejects(
    provider.delete(at("python"), { recursive: false }),
    /not empty/,
  );
  await provider.delete(at("empty"), { recursive: false });
});

test("a folder that holds something closed stays as it is, and says why", async () => {
  const server = fakeHome({
    "keep/notes.txt": "mine",
    "keep/recorder.db": "states",
  });
  server.closed.set("keep/recorder.db", "database");
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  for (const work of [
    () => provider.delete(at("keep"), { recursive: true }),
    () => provider.rename(at("keep"), at("other"), { overwrite: false }),
    () => provider.copy(at("keep"), at("other"), { overwrite: false }),
  ])
    await assert.rejects(work, /Something in this folder stays closed/);
  assert.equal(server.files.size, 2);
});

test("a save never goes over what somebody else wrote in the meantime", async () => {
  const server = fakeHome({ "automations.yaml": "a: 1\n" });
  const { provider, at, open, show, save, compare } = openWindow(server);
  await provider.readFile(at("automations.yaml"));
  const doc = open("automations.yaml", "a: 1\n");
  show(doc, "a: 2\n");
  // The same size, which VS Code itself lets through.
  server.put("automations.yaml", "a: 9\n");

  await assert.rejects(save(doc), /changed on Canal House after you opened it/);
  await assert.rejects(save(doc), /changed on Canal House/);
  assert.equal(server.text("automations.yaml"), "a: 9\n");

  // The comparison shows the version of the home. From there a save is meant.
  const shown = compare(doc, "a: 9\n");
  server.put("automations.yaml", "a: 8\n");
  await assert.rejects(save(doc), /changed on Canal House/);
  shown.text = "a: 8\n";
  await save(doc);
  assert.equal(server.text("automations.yaml"), "a: 2\n");
});

test("a file that is gone comes back only when somebody saves once more", async () => {
  const server = fakeHome({ "scenes.yaml": "a: 1\n" });
  const { provider, at, open, show, save } = openWindow(server);
  await provider.readFile(at("scenes.yaml"));
  const doc = open("scenes.yaml", "a: 1\n");
  show(doc, "a: 2\n");
  server.files.delete("scenes.yaml");
  await assert.rejects(save(doc), /is gone from Canal House/);
  await settle();
  await save(doc);
  assert.equal(server.text("scenes.yaml"), "a: 2\n");
});

test("an upload goes over the file somebody was asked about, not over a newer one", async () => {
  const server = fakeHome({ "www/plan.svg": "old" });
  const { provider, at } = openWindow(server);
  await provider.stat(at("www/plan.svg"));
  await assert.rejects(
    provider.writeFile(at("www/plan.svg"), bytes("new"), {
      create: true,
      overwrite: false,
    }),
    { code: "FileExists" },
  );
  server.put("www/plan.svg", "somebody else");
  await assert.rejects(
    provider.writeFile(at("www/plan.svg"), bytes("new"), overwrite),
    /changed on Canal House in the meantime/,
  );
  await settle();
  await provider.writeFile(at("www/plan.svg"), bytes("new"), overwrite);
  assert.equal(server.text("www/plan.svg"), "new");
});

test("a lost answer is looked up, and the save is never sent again", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");
  view.show(doc, "a: 2\n");

  // Written, and then the connection drops before the answer.
  server.state.after = (command) => {
    if (command !== "write") return;
    server.state.after = undefined;
    view.disconnect("reconnecting");
    setTimeout(() => view.reconnect(), 20);
    lostAnswer();
  };
  await view.save(doc);
  assert.equal(server.sent("write").length, 1);
  assert.equal(server.text("a.yaml"), "a: 2\n");

  // Lost before it arrived. Nothing changed, and Spook says exactly that.
  view.show(doc, "a: 3\n");
  server.state.before = (command) => {
    if (command !== "write") return;
    server.state.before = undefined;
    view.disconnect("reconnecting");
    setTimeout(() => view.reconnect(), 20);
    lostAnswer();
  };
  await assert.rejects(view.save(doc), /nothing changed on Canal House/);
  assert.equal(server.sent("write").length, 2);
  await view.save(doc);
  assert.equal(server.text("a.yaml"), "a: 3\n");
});

// A save that arrives or not, on a home that does not come back in time.
async function lostForLong(t: any, way: "before" | "after", name = "a.yaml") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = fakeHome({ [name]: "one\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at(name));
  const doc = view.open(name, "one\n");
  view.show(doc, "two\n");
  server.state[way] = (command) => {
    if (command !== "write") return;
    server.state[way] = undefined;
    view.disconnect("reconnecting");
    lostAnswer();
  };
  let told = false;
  const saving = assert
    .rejects(view.save(doc), /may or may not be done/)
    .finally(() => (told = true));
  await waitFor("the answer to get lost", () => !server.state[way]);
  await waitFor("word of the save", () => {
    t.mock.timers.tick(20_000);
    return told;
  });
  await saving;
  return {
    server,
    view,
    doc,
    // The home is back, until Spook looked at what became of the save.
    async back() {
      const looks = () =>
        server.sent("look").filter(({ fields }) => fields.hash).length;
      const before = looks();
      view.reconnect();
      await waitFor("another look", () => looks() > before);
      await quiet();
    },
  };
}

test("a save that got lost for long is looked up once the home is back", async (t) => {
  for (const [way, said] of [
    [
      "after",
      "Saved a.yaml to Canal House. Spook checked it after the connection came back.",
    ],
    [
      "before",
      "a.yaml · The connection dropped before this was done, and nothing changed on Canal House. Try again.",
    ],
  ] as const)
    await t.test("lost " + way, async (sub) => {
      const { server, view, doc, back } = await lostForLong(sub, way);
      assert.deepEqual(view.messages(), []);
      await back();
      assert.deepEqual(view.messages(), [said]);

      // Once, and never a second write by itself.
      view.disconnect("reconnecting");
      view.reconnect();
      await quiet();
      assert.equal(view.messages().length, 1);
      assert.equal(server.sent("write").length, 1);
      assert.deepEqual([doc.text, doc.isDirty], ["two\n", true]);

      // The same editor goes on from what it sent itself.
      view.show(doc, "three\n");
      await view.save(doc);
      assert.equal(server.text("a.yaml"), "three\n");
    });

  await t.test("its name never becomes a link", async (sub) => {
    const { view, back } = await lostForLong(sub, "before", linkedName);
    await back();
    assert.match(view.messages()[0], /^Lamp .* · The connection dropped/);
    assert.doesNotMatch(view.messages()[0], messageLink);
  });

  await t.test("something else is there", async (sub) => {
    const { server, view, back } = await lostForLong(sub, "after");
    server.put("a.yaml", "somebody else\n");
    await back();
    assert.deepEqual(view.messages(), []);
  });

  await t.test("signed out", async (sub) => {
    const { server, view } = await lostForLong(sub, "after");
    view.disconnect();
    view.reconnect();
    await quiet();
    assert.deepEqual(view.messages(), []);
    assert.equal(server.sent("look").length, 0);
  });
});

test("a lost save gives the next editor of that file no permission", async (t) => {
  const { Manual, AfterDelay } = vscode.TextDocumentSaveReason;
  for (const [how, reason] of Object.entries({ Manual, AfterDelay }))
    await t.test(how, async (sub) => {
      const { server, view, doc, back } = await lostForLong(sub, "after");
      view.close(doc);
      server.put("a.yaml", "three\n");
      await back();

      await view.provider.readFile(view.at("a.yaml"));
      const next = view.open("a.yaml", "three\n");
      view.show(next, "four\n");
      // Somebody puts back exactly what was sent before.
      server.put("a.yaml", "two\n");
      await assert.rejects(
        view.save(next, undefined, reason),
        /changed on Canal House after you opened it/,
      );
      assert.equal(server.text("a.yaml"), "two\n");
    });
});

test("a delete without an answer is looked up too", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readDirectory(view.root);
  server.state.after = (command) => {
    if (command !== "change") return;
    server.state.after = undefined;
    view.disconnect("reconnecting");
    setTimeout(() => view.reconnect(), 20);
    lostAnswer();
  };
  await view.provider.delete(view.at("a.yaml"), { recursive: false });
  assert.equal(server.sent("change").length, 1);
});

test("a change that may still be running is not called done or undone", async () => {
  const server = fakeHome({ "www/a": "x" });
  const { provider, at } = openWindow(server);
  await provider.stat(at("www"));
  server.state.before = (command) => {
    if (command === "change")
      throw Object.assign(new Error("No answer"), { code: "timeout" });
  };
  await assert.rejects(
    provider.copy(at("www"), at("www copy"), { overwrite: false }),
    /may or may not be done/,
  );
});

test("a dropped connection keeps every file in its place, and saves nothing by itself", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  await view.provider.readDirectory(view.root);
  const doc = view.open("a.yaml", "a: 1\n");
  view.window.tabGroups.all = [
    { tabs: [{ input: new vscode.TabInputText(doc.uri), isDirty: false }] },
  ];
  view.disconnect("reconnecting");
  view.events.length = 0;
  assert.deepEqual(await view.provider.readDirectory(view.root), [
    ["a.yaml", 1],
  ]);
  view.show(doc, "a: 2\n");
  await assert.rejects(view.save(doc), /Your changes stay in the editor/);
  view.reconnect();
  await settle();
  assert.deepEqual(view.events, []);
  assert.deepEqual(view.state.closed, []);
  assert.equal(server.sent("write").length, 0);
  await view.save(doc);
  assert.equal(server.text("a.yaml"), "a: 2\n");
});

test("signing out takes the files off the screen, and leaves unsaved text", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n", "b.yaml": "b: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  await view.provider.readFile(view.at("b.yaml"));
  const mine = view.open("a.yaml", "a: 1\n");
  const other = view.open("b.yaml", "b: 1\n");
  view.show(mine, "a: 2\n");
  const picture = view.at("www/floor plan.png");
  view.window.tabGroups.all = [
    {
      tabs: [
        { input: new vscode.TabInputText(mine.uri), isDirty: true },
        { input: new vscode.TabInputText(other.uri), isDirty: false },
        {
          input: new vscode.TabInputCustom(
            picture,
            "imagePreview.previewEditor",
          ),
          isDirty: false,
        },
      ],
    },
  ];
  view.disconnect();
  assert.deepEqual(
    view.state.closed.map(({ input }: any) => input.uri),
    [other.uri, picture],
  );
  assert.ok(view.folders.unsaved(server.home));
  // The Explorer hears that they are gone. Its folder never fails for that: VS
  // Code would keep the error next to it, also after the next sign-in.
  assert.deepEqual(
    view.events.slice(-2).map(({ type }) => type),
    [FileChangeType.Deleted, FileChangeType.Deleted],
  );
  assert.deepEqual(await view.provider.readDirectory(view.root), []);
  assert.equal(view.waitsFor(), "connection");
  await assert.rejects(
    view.provider.readFile(view.at("b.yaml")),
    /Connect to example\.test/,
  );
});

test("a window that opens with the folder says what it waits for, and then fills", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n", "www/b.txt": "b" });
  const view = openWindow(server, { connected: false });
  assert.deepEqual(await view.provider.readDirectory(view.root), []);
  await view.provider.stat(view.root);
  assert.equal(view.waitsFor(), "connection");
  await view.state.handlers["spook.connectConfigurationFolder"]();
  assert.deepEqual(view.state.connected, [server.home]);

  view.disconnect("reconnecting");
  assert.equal(view.waitsFor(), "home");
  assert.equal(view.state.notice.title, "Waiting for Canal House");
  assert.deepEqual(await view.provider.readDirectory(view.root), []);
  assert.equal(view.events.length, 0);

  view.reconnect();
  await settle();
  await settle();
  assert.equal(view.waitsFor(), "");
  assert.deepEqual(
    view.events.map(({ type, uri }) => [type, uri.path]),
    [
      [FileChangeType.Created, "/Canal House/a.yaml"],
      [FileChangeType.Created, "/Canal House/www"],
    ],
  );
  assert.equal((await view.provider.readDirectory(view.root)).length, 2);
});

test("the first time says who else gets to these files, and never again", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const bound = new Map<string, unknown>();
  // Connected, and no folder in the Explorer: nothing to say yet.
  openWindow(server, { bound, first: true, mounted: false });
  assert.deepEqual(state.messages, []);

  const view = openWindow(server, { bound, first: true });
  assert.equal(view.messages().length, 1);
  assert.match(view.messages()[0], /Other extensions and AI agents/);
  assert.deepEqual(openWindow(server, { bound, first: true }).messages(), []);
});

test("a change outside VS Code shows when somebody comes back to the window", async (t) => {
  const server = fakeHome({ "a.yaml": "a: 1\n", "b.yaml": "b: 1\n" });
  const view = openWindow(server);
  await view.provider.readDirectory(view.root);
  const watching = view.provider.watch(view.root, { recursive: true });
  // Also when it fails: a window that keeps looking keeps the test alive.
  t.after(() => watching.dispose());
  view.focus(false);
  await settle();
  const quiet = server.requests.length;
  server.put("a.yaml", "a: 2\n");
  server.files.delete("b.yaml");
  server.put("c.yaml", "c: 1\n");
  await settle(30);
  assert.equal(server.requests.length, quiet, "nobody looks, nobody asks");

  view.events.length = 0;
  view.focus(true);
  await settle(30);
  assert.equal(server.requests.length, quiet + 1);
  assert.deepEqual(
    view.events
      .map(({ type, uri }) => [uri.path.split("/").at(-1), type])
      .sort(),
    [
      ["a.yaml", FileChangeType.Changed],
      ["b.yaml", FileChangeType.Deleted],
      ["c.yaml", FileChangeType.Created],
    ],
  );
});

test("a window without trust gets nothing", async () => {
  const server = fakeHome();
  const { provider, root, at, workspace } = openWindow(server);
  await settle();
  const sent = server.requests.length;
  workspace.isTrusted = false;
  await assert.rejects(provider.readFile(at("configuration.yaml")), /Trust/);
  assert.deepEqual(await provider.readDirectory(root), []);
  await assert.rejects(provider.readDirectory(at("www")), /Trust/);
  await assert.rejects(
    provider.writeFile(at("a"), bytes("a"), overwrite),
    /Trust/,
  );
  assert.equal(server.requests.length, sent);
});

test("an address nobody opened a folder for never picks a home", async () => {
  const server = fakeHome();
  const { provider, at } = openWindow(server);
  const uri = at("configuration.yaml");
  await settle();
  const sent = server.requests.length;
  await assert.rejects(
    provider.readFile(uri.with({ authority: "Somewhere Else" })),
    /does not know which home/,
  );
  await assert.rejects(provider.readFile(uri.with({ query: "a=1" })));
  assert.equal(server.requests.length, sent);
});

test("the answer for one connection is never used for the next", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await settle();
  let release!: () => void;
  server.state.before = (command) =>
    command === "read" &&
    new Promise<void>((resolve) => {
      release = resolve;
    });
  const reading = view.provider.readFile(view.at("a.yaml"));
  await settle();
  view.reconnect();
  release();
  await assert.rejects(reading, { code: "Unavailable" });
});

test("a file moves along with the text somebody did not save yet, unless it changed", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const { provider, at, open, show } = openWindow(server);
  await provider.readFile(at("a.yaml"));
  const doc = open("a.yaml", "a: 1\n");
  show(doc, "a: 2\n");
  server.put("a.yaml", "a: 9\n");
  await assert.rejects(
    provider.rename(at("a.yaml"), at("b.yaml"), { overwrite: false }),
    /changed on Canal House/,
  );
  assert.equal(server.text("a.yaml"), "a: 9\n");
});

test("a large upload shows how far it is, and leaves nothing when it is stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const tick = async (time: number) => {
    t.mock.timers.tick(time);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await setImmediate();
  };
  const server = fakeHome({ "configuration.yaml": "a: 1\n" });
  const view = openWindow(server);
  await tick(0);

  let release: (() => void) | undefined;
  server.state.before = (command, { step }) =>
    command === "upload" && step.add && step.offset
      ? new Promise<void>((resolve) => (release = resolve))
      : undefined;
  const size = 3 * part;
  const sending = view.provider.writeFile(
    view.at(linkedName),
    new Uint8Array(size),
    overwrite,
  );
  const result = assert.rejects(sending, /Canceled/);
  await waitFor("the second part of the file", () => release);
  await tick(1_100);
  const [progress] = view.state.progress;
  assert.equal(progress.options.title, "Uploading to Canal House");
  assert.ok(progress.options.cancellable);
  assert.match(progress.reports.at(-1).message, /^Lamp .* · 0\.5 of 1\.5 MB/);
  assert.doesNotMatch(progress.reports.at(-1).message, messageLink);

  progress.cancel();
  release?.();
  await result;
  await waitFor("the upload to be gone", () => !server.uploads.size);
  assert.ok(!server.files.has(linkedName));
  await tick(2_000);
  assert.ok(progress.done);
});

test("a large upload stops at the last moment for somebody who types", async (t) => {
  for (const replaced of [false, true])
    await t.test(replaced ? "after the old one went" : "over it", async () => {
      const server = fakeHome({ "a.yaml": "a: 1\n" });
      const view = openWindow(server);
      const { provider, at } = view;
      await provider.readDirectory(view.root);
      await provider.readFile(at("a.yaml"));
      const doc = view.open("a.yaml", "a: 1\n");
      if (replaced) await provider.delete(at("a.yaml"), { recursive: false });
      server.state.after = (command, { step }) => {
        if (command === "upload" && step.start) view.show(doc, "a: mine\n");
      };
      await assert.rejects(
        provider.writeFile(at("a.yaml"), new Uint8Array(part + 5), overwrite),
        /a\.yaml has unsaved changes in an editor/,
      );
      await settle();
      assert.equal(server.text("a.yaml"), "a: 1\n");
      assert.equal(server.uploads.size, 0);
      assert.ok(
        !server.sent("upload").some(({ fields }) => fields.step.finish),
      );
    });

  // A save of the editor itself goes on while somebody types.
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");
  const large = "# " + "x".repeat(part) + "\n";
  view.show(doc, large);
  server.state.after = (command, { step }) => {
    if (command === "upload" && step.start) view.show(doc, large + "more\n");
  };
  await view.save(doc);
  assert.equal(server.text("a.yaml"), large);
});

test("a browser that sends files over others gets a question first", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const files = { "www/a.txt": "a", "www/b.txt": "b", "www/c.txt": "c" };
  const { env, UIKind } = vscode;
  env.uiKind = UIKind.Web;
  t.after(() => (env.uiKind = UIKind.Desktop));

  // Each answer, the files that are new after it, and how often it asked.
  for (const [answers, changed, asked] of [
    [["Replace All"], ["a", "b", "c"], 1],
    [["Replace", "Replace"], ["a", "b", "c"], 2],
    [["Replace", undefined], ["a", "b"], 2],
    [[undefined], [], 1],
  ] as const) {
    const server = fakeHome(files);
    const view = openWindow(server);
    const left = [...answers];
    view.state.answer = () => left.shift();
    const send = (path: string) =>
      view.provider
        .writeFile(view.at(path), bytes("new"), overwrite)
        .catch(({ message }: Error) => message);
    const pass = async (time: number) => {
      for (const step of [0, time, 0]) {
        t.mock.timers.tick(step);
        await quiet();
      }
    };

    const first = [send("www/a.txt"), send("www/b.txt"), send("www/new.txt")];
    await pass(400);
    await Promise.all(first);
    const last = send("www/c.txt");
    await pass(400);
    const said = await last;
    for (const name of ["a", "b", "c"]) {
      const now = changed.some((other) => other === name) ? "new" : name;
      assert.equal(server.text(`www/${name}.txt`), now);
    }
    assert.equal(server.text("www/new.txt"), "new");

    const questions = view.state.messages.filter(({ rest }: any) => rest[0]);
    assert.equal(questions.length, asked);
    assert.equal(
      questions[0].message,
      "2 files are on Canal House already. Replace them?",
    );
    assert.match(questions[0].rest[0].detail, /www\/a\.txt and www\/b\.txt/);
    if (changed.length === 3) continue;

    assert.match(said as string, /c\.txt stays as it was/);
    await pass(2_000);
    assert.match(view.messages().at(-1), /did not arrive on Canal House: .*c/);
  }
});

test("a file that is replaced comes back when the new one is stopped or lost", async (t) => {
  // VS Code deletes the old one itself, before it sends the new one.
  const large = new Uint8Array(2 * part);
  const ways: Record<string, (server: ReturnType<typeof fakeHome>) => void> = {
    "a part that is lost": (server) => {
      server.state.before = (command, { step }) => {
        if (command === "upload" && step.offset) lostAnswer();
      };
    },
    "a connection that is lost with everything on it": (server) => {
      server.state.before = (command, { step }) => {
        if (command === "upload" && (step.offset || step.stop)) lostAnswer();
      };
    },
    "a start that is lost": (server) => {
      server.state.before = (command) => {
        if (command !== "upload") return;
        server.state.before = undefined;
        lostAnswer();
      };
    },
    "a part that is refused, and a stop that takes a while": (server) => {
      const { upload } = server.answers;
      server.answers.upload = (fields) =>
        fields.step.offset ? { refused: "no_space" } : upload(fields);
      server.state.before = (command, { step }) =>
        command === "upload" && step.stop ? settle(5) : undefined;
    },
    "a start that is refused": (server) => {
      const { upload } = server.answers;
      server.answers.upload = () => {
        server.answers.upload = upload;
        return { refused: "no_space" };
      };
    },
  };
  for (const [way, prepare] of Object.entries(ways))
    await t.test(way, async () => {
      const server = fakeHome({ "video.mp4": "old" });
      const { provider, at, root, messages } = openWindow(server);
      await provider.readDirectory(root);
      await provider.delete(at("video.mp4"), { recursive: false });
      assert.ok(!server.files.has("video.mp4"));
      prepare(server);
      await assert.rejects(
        provider.writeFile(at("video.mp4"), large, overwrite),
      );
      await settle();
      assert.equal(server.text("video.mp4"), "old");
      assert.equal((await provider.stat(at("video.mp4"))).size, 3);
      assert.deepEqual(messages(), []);
    });
});

test("a file that is replaced and cannot come back is named", async () => {
  const server = fakeHome({ "www/photo.png": "old" });
  const { provider, at, messages } = openWindow(server);
  await provider.readDirectory(at("www"));
  await provider.delete(at("www/photo.png"), { recursive: false });
  // The home started again in between, and let go of it.
  server.kept.clear();
  server.state.before = (command) => {
    if (command !== "write") return;
    server.state.before = undefined;
    lostAnswer();
  };
  await assert.rejects(
    provider.writeFile(at("www/photo.png"), bytes("new"), overwrite),
  );
  await settle();
  assert.deepEqual(messages(), [
    "www/photo.png is gone from Canal House. VS Code deleted the old file first, and the new one did not arrive. Upload it again.",
  ]);
});

test("a file that is replaced stays when another person has its name by then", async (t) => {
  const large = new Uint8Array(2 * part);
  type Window = ReturnType<typeof openWindow>;
  const ways: Record<string, (view: Window) => Promise<unknown>> = {
    "a small upload": ({ provider, at }) =>
      provider.writeFile(at("www/plan.svg"), bytes("new"), overwrite),
    "a large upload": ({ provider, at }) =>
      provider.writeFile(at("www/plan.svg"), large, overwrite),
    "a rename": ({ provider, at }) =>
      provider.rename(at("a.svg"), at("www/plan.svg"), { overwrite: true }),
    "a copy": ({ provider, at }) =>
      provider.copy(at("a.svg"), at("www/plan.svg"), { overwrite: true }),
  };
  for (const [way, replace] of Object.entries(ways))
    for (const lost of [false, true])
      await t.test(way + (lost ? " that never got there" : ""), async () => {
        const server = fakeHome({ "a.svg": "a", "www/plan.svg": "old" });
        const view = openWindow(server);
        const { provider, at } = view;
        await provider.readDirectory(view.root);
        await provider.readDirectory(at("www"));
        await provider.delete(at("www/plan.svg"), { recursive: false });
        server.state.before = () => {
          server.state.before = undefined;
          server.put("www/plan.svg", "of another person");
          if (lost) lostAnswer();
        };

        await assert.rejects(replace(view));
        await settle();
        assert.equal(server.text("www/plan.svg"), "of another person");
        const old = [...server.files.keys()].find((path) =>
          path.startsWith("www/plan.svg.old-"),
        );
        assert.ok(old);
        assert.equal(server.text(old), "old");
        assert.deepEqual(view.messages(), [
          `The new www/plan.svg did not arrive on Canal House. The old one is still there, as ${old.slice(4)}.`,
        ]);
        const shown = await provider.readDirectory(at("www"));
        assert.deepEqual(
          shown.map(([name]: [string]) => name),
          ["plan.svg", old.slice(4)],
        );
      });
});

test("a replacement never goes over a file that came after the delete", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  for (const size of [3, 2 * part])
    await t.test(size + " bytes", async () => {
      const server = fakeHome({ "plan.svg": "old" });
      const { provider, at, root, messages } = openWindow(server);
      await provider.readDirectory(root);
      await provider.delete(at("plan.svg"), { recursive: false });
      server.put("plan.svg", "of another person");
      // The listing knows it by now. The person was asked about the old one.
      later += 3_000;
      await assert.rejects(
        provider.writeFile(at("plan.svg"), new Uint8Array(size), overwrite),
        /There is something with this name on Canal House already/,
      );
      await settle();
      // There was no need to send any of it.
      assert.equal(server.sent("write").length, 0);
      assert.ok(
        server
          .sent("upload")
          .every(({ fields: { step } }) => step.restore ?? step.received),
      );
      assert.equal(server.text("plan.svg"), "of another person");
      assert.match(
        messages()[0],
        /The old one is still there, as plan\.svg\.old-/,
      );
    });

  // Nor when it has the text of an upload before this one, that got lost.
  const server = fakeHome({ "plan.svg": "old" });
  const { provider, at, root } = openWindow(server);
  const send = () =>
    provider.writeFile(at("plan.svg"), bytes("new"), overwrite);
  await provider.readDirectory(root);
  server.state.before = (command) => {
    if (command !== "write") return;
    server.state.before = undefined;
    lostAnswer();
  };
  await assert.rejects(send());
  await provider.delete(at("plan.svg"), { recursive: false });
  server.put("plan.svg", "new");
  await assert.rejects(send());
  const { expected } = server.sent("write").at(-1)?.fields ?? {};
  assert.match(expected.aside, /^plan\.svg\.old-/);
  assert.equal(server.text("plan.svg"), "new");
});

test("a replacement expects an empty place, however long it takes", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const large = new Uint8Array(2 * part);
  type Window = ReturnType<typeof openWindow>;
  const ways: Record<string, (view: Window) => Promise<unknown>> = {
    "a small upload": ({ provider, at }) =>
      provider.writeFile(at("plan.svg"), bytes("new"), overwrite),
    "a large upload": ({ provider, at }) =>
      provider.writeFile(at("plan.svg"), large, overwrite),
    "a rename": ({ provider, at }) =>
      provider.rename(at("a.svg"), at("plan.svg"), { overwrite: true }),
    "a copy": ({ provider, at }) =>
      provider.copy(at("a.svg"), at("plan.svg"), { overwrite: true }),
  };
  for (const [way, replace] of Object.entries(ways))
    for (const named of [true, false])
      await t.test(way + (named ? "" : ", no answer"), async () => {
        const server = fakeHome({ "a.svg": "a", "plan.svg": "old" });
        const view = openWindow(server);
        const { provider, at, root, messages } = view;
        await provider.readDirectory(root);
        if (!named)
          server.state.after = (command) => {
            if (command !== "change") return;
            server.state.after = undefined;
            lostAnswer();
          };
        await provider.delete(at("plan.svg"), { recursive: false });
        server.put("plan.svg", "of another person");
        later += 121_000;
        server.timeIsUp();

        await assert.rejects(
          replace(view),
          /There is something with this name on Canal House already/,
        );
        await settle();
        assert.equal(server.text("plan.svg"), "of another person");
        assert.deepEqual(messages(), []);
        // Nobody could ask for the old one by its name. It is there by itself.
        const old = [...server.files.keys()].filter((path) =>
          path.startsWith("plan.svg.old-"),
        );
        assert.deepEqual(old.map(server.text), named ? [] : ["old"]);

        // The person knows now. VS Code looks again, and what they say next is
        // about that file.
        await provider.stat(at("plan.svg"));
        await provider.writeFile(at("plan.svg"), bytes("newer"), overwrite);
        assert.equal(server.text("plan.svg"), "newer");
      });
});

test("an editor saves the file it opened, whatever was deleted there before", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "a.yaml": "a: old\n" });
  const view = openWindow(server);
  const { provider, at, root, messages } = view;
  await provider.readDirectory(root);
  await provider.delete(at("a.yaml"), { recursive: false });
  server.put("a.yaml", "a: 1\n");
  later += 3_000;
  await provider.readDirectory(root);
  await provider.readFile(at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");

  // Also when it fails: this is not about the file from before.
  view.show(doc, "a: 2\n");
  const { write } = server.answers;
  server.answers.write = () => ({ refused: "no_space" });
  await assert.rejects(view.save(doc), /not enough space/);
  await settle();
  assert.deepEqual(messages(), []);
  assert.equal(server.sent("upload").at(-1)?.fields.step.restore, undefined);

  server.answers.write = write;
  await view.save(doc);
  assert.equal(server.text("a.yaml"), "a: 2\n");
});

test("a late look leaves the next deletion of that file alone", async () => {
  const server = fakeHome({ "plan.svg": "first" });
  const { provider, at, root, messages } = openWindow(server);
  const send = () =>
    provider.writeFile(at("plan.svg"), bytes("new"), overwrite);
  await provider.readDirectory(root);
  await provider.delete(at("plan.svg"), { recursive: false });

  // Another person has the name by the time the first new one fails, and the look
  // for the old one takes long.
  let release: (() => void) | undefined;
  server.state.before = (command, { path }) => {
    if (command === "write") {
      server.put("plan.svg", "second");
      return;
    }
    if (command === "look" && path === "plan.svg" && !release)
      return new Promise<void>((resolve) => (release = resolve));
    return;
  };
  await assert.rejects(send());
  await waitFor("the look for the first one", () => release);
  await settle();
  await provider.readDirectory(root);
  await provider.delete(at("plan.svg"), { recursive: false });
  assert.equal(server.kept.size, 1);
  release?.();
  await settle();

  // The second new one never gets there. What it replaces has to come back.
  server.state.before = (command) => {
    if (command !== "write") return;
    server.state.before = undefined;
    lostAnswer();
  };
  await assert.rejects(send());
  await settle();
  assert.equal(server.text("plan.svg"), "second");
  assert.equal(server.kept.size, 0);
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /The old one is still there, as plan\.svg\.old-/);
});

test("a long upload still asks for the old one, whatever else is deleted", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "a.txt": "a", "video.mp4": "old" });
  const { provider, at, root, messages } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("video.mp4"), { recursive: false });
  server.state.before = async (command, { step }) => {
    if (command !== "upload" || !step.finish) return;
    server.state.before = undefined;
    later += 111_000;
    server.put("video.mp4", "of another person");
    await provider.delete(at("a.txt"), { recursive: false });
  };
  await assert.rejects(
    provider.writeFile(at("video.mp4"), new Uint8Array(2 * part), overwrite),
  );
  await settle();
  assert.equal(server.text("video.mp4"), "of another person");
  assert.match(
    messages()[0],
    /The old one is still there, as video\.mp4\.old-/,
  );
});

test("an upload to an empty place never goes over a file that came since", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  type Window = ReturnType<typeof openWindow> & {
    server: ReturnType<typeof fakeHome>;
  };
  const ways: Record<string, (view: Window) => Promise<unknown>> = {
    "after a look": ({ provider, at }) =>
      assert.rejects(provider.stat(at("www/plan.svg")), {
        code: "FileNotFound",
      }),
    "after a delete, signed out since": async (view) => {
      const { provider, at, server } = view;
      server.put("www/plan.svg", "old");
      later += 3_000;
      await provider.readDirectory(at("www"));
      await provider.delete(at("www/plan.svg"), { recursive: false });
      view.disconnect();
      view.reconnect();
    },
  };
  for (const [way, prepare] of Object.entries(ways))
    for (const size of [3, part + 1])
      await t.test(`${way}, ${size} bytes`, async () => {
        const server = fakeHome({ "www/a.svg": "a" });
        const view = { ...openWindow(server), server };
        const { provider, at, root } = view;
        const send = () =>
          provider.writeFile(
            at("www/plan.svg"),
            new Uint8Array(size),
            overwrite,
          );
        await provider.readDirectory(root);
        await prepare(view);
        // VS Code reads the new file, and that takes a while.
        server.put("www/plan.svg", "of another person");
        later += 3_200;
        await assert.rejects(
          send(),
          /There is something with this name on Canal House already/,
        );
        assert.equal(server.text("www/plan.svg"), "of another person");

        // It looks again, and asks the person.
        assert.equal((await provider.stat(at("www/plan.svg"))).type, 1);
        await send();
        assert.equal(server.files.get("www/plan.svg")?.data.length, size);
      });
});

test("what writes over a file without a delete keeps working", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({});
  const { provider, at, root } = openWindow(server);
  const write = (text: string) =>
    provider.writeFile(at("a.json"), bytes(text), overwrite);
  await provider.readDirectory(root);

  // It was not there at first. This window made it.
  await assert.rejects(provider.stat(at("a.json")));
  await write("1");
  await write("2");
  assert.equal(server.text("a.json"), "2");

  // Or another person did, and the extension that writes read it.
  await provider.delete(at("a.json"), { recursive: false });
  await write("3");
  server.files.delete("a.json");
  later += 3_000;
  await assert.rejects(provider.stat(at("a.json")));
  server.put("a.json", "4");
  later += 3_000;
  await provider.readFile(at("a.json"));
  await write("5");
  assert.equal(server.text("a.json"), "5");

  // Without any look, one no is enough.
  server.files.delete("a.json");
  later += 3_000;
  await assert.rejects(provider.stat(at("a.json")));
  server.put("a.json", "6");
  later += 3_000;
  await assert.rejects(write("7"), /There is something with this name/);
  await write("7");
  assert.equal(server.text("a.json"), "7");
});

test("what VS Code looked for in vain does not pile up", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({});
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  for (let file = 0; file <= 1_000; file++)
    await assert.rejects(provider.stat(at(file + ".json")));
  for (const file of ["0.json", "1000.json"]) server.put(file, "other");
  later += 3_000;
  const write = (path: string) =>
    provider.writeFile(at(path), bytes("new"), overwrite);
  await write("0.json");
  await assert.rejects(write("1000.json"), /There is something with this name/);
});

test("a file without a name that may come back is not called gone", async () => {
  const server = fakeHome({ "plan.svg": "old" });
  const { provider, at, root, messages } = openWindow(server);
  await provider.readDirectory(root);
  server.state.after = (command) => {
    if (command !== "change") return;
    server.state.after = undefined;
    lostAnswer();
  };
  await provider.delete(at("plan.svg"), { recursive: false });
  server.answers.write = () => ({ refused: "no_space" });
  await assert.rejects(
    provider.writeFile(at("plan.svg"), bytes("new"), overwrite),
    /not enough space/,
  );
  await settle();
  assert.deepEqual(messages(), [
    "The new plan.svg did not arrive on Canal House. The old one can come back by itself within two minutes.",
  ]);
  server.timeIsUp();
  assert.equal(server.text("plan.svg"), "old");
});

test("a deleted file comes back next to a folder that has its name", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "floor.svg": "old" });
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("floor.svg"), { recursive: false });
  const [old] = server.kept.keys();
  // The home did not hear that the name arrived.
  for (const file of server.kept.values()) file.received = false;
  server.put("floor.svg/new.txt", "new");
  server.timeIsUp();
  later += 3_000;
  assert.deepEqual(await provider.readDirectory(root), [
    ["floor.svg", 2],
    [old, 1],
  ]);
  assert.equal(server.text("floor.svg/new.txt"), "new");
  assert.equal(server.text(old), "old");
});

test("another window that puts a file there takes nothing", async (t) => {
  for (const first of ["the restore", "the other file"])
    await t.test(first + " goes first", async () => {
      const server = fakeHome({ "plan.svg": "old" });
      const { provider, at, root } = openWindow(server);
      await provider.readDirectory(root);
      await provider.delete(at("plan.svg"), { recursive: false });
      const theirs = () =>
        server.answers.write({
          path: "plan.svg",
          data: Buffer.from("other").toString("base64"),
          expected: { nothing: true },
        });
      server.state.before = (command) => {
        if (command !== "write") return;
        server.state.before = undefined;
        if (first === "the other file") theirs();
        lostAnswer();
      };
      await assert.rejects(
        provider.writeFile(at("plan.svg"), bytes("new"), overwrite),
      );
      await settle();
      if (first === "the restore")
        assert.deepEqual(theirs(), { refused: "exists" });

      const texts = [...server.files.values()].map(({ data }) => String(data));
      assert.deepEqual(
        texts.sort(),
        first === "the restore" ? ["old"] : ["old", "other"],
      );
    });
});

test("a deletion that nobody heard about comes back", async () => {
  for (const lost of [false, true]) {
    const server = fakeHome({ "a.yaml": "a: 1\n" });
    const { provider, at, root } = openWindow(server);
    await provider.readDirectory(root);
    server.state.after = (command) => {
      if (lost && command === "change") lostAnswer();
    };
    await provider.delete(at("a.yaml"), { recursive: false });
    await settle();
    server.timeIsUp();
    assert.equal(server.text("a.yaml"), lost ? "a: 1\n" : undefined);
  }
});

test("what takes the place of a deleted file ends that one", async (t) => {
  const large = new Uint8Array(2 * part);
  type Window = ReturnType<typeof openWindow>;
  const ways: Record<string, (view: Window) => Promise<unknown>> = {
    "a small upload": ({ provider, at }) =>
      provider.writeFile(at("plan.svg"), bytes("new"), overwrite),
    "a large upload": ({ provider, at }) =>
      provider.writeFile(at("plan.svg"), large, overwrite),
    "a rename": ({ provider, at }) =>
      provider.rename(at("a.svg"), at("plan.svg"), { overwrite: true }),
    "a copy": ({ provider, at }) =>
      provider.copy(at("a.svg"), at("plan.svg"), { overwrite: true }),
  };
  for (const [way, replace] of Object.entries(ways))
    await t.test(way, async () => {
      const server = fakeHome({ "a.svg": "a", "plan.svg": "old" });
      const view = openWindow(server);
      const { provider, at, root } = view;
      await provider.readDirectory(root);
      await provider.delete(at("plan.svg"), { recursive: false });
      const [old] = server.kept.keys();
      await replace(view);
      assert.equal(server.kept.size, 0);

      const now = [...server.files];
      server.answers.upload({ step: { restore: old } });
      assert.deepEqual([...server.files], now);
      assert.notEqual(server.text("plan.svg"), "old");
    });
});

test("an upload that fails asks for its own old file, not for a later one", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "video.mp4": "first" });
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("video.mp4"), { recursive: false });
  const [first] = server.kept.keys();
  server.state.before = async (command, { step }) => {
    if (command !== "upload" || !step.finish) return;
    server.state.before = undefined;
    server.put("video.mp4", "second");
    // The person gets to see it, and deletes it too.
    later += 3_000;
    await provider.readDirectory(root);
    await provider.delete(at("video.mp4"), { recursive: false });
    lostAnswer();
  };
  await assert.rejects(
    provider.writeFile(at("video.mp4"), new Uint8Array(2 * part), overwrite),
  );
  await settle();
  const asked = server
    .sent("upload")
    .flatMap(({ fields }) => fields.step.restore ?? []);
  assert.deepEqual(asked, [first]);
  assert.equal(server.kept.size, 1);
  assert.equal(server.text("video.mp4"), "first");
});

test("a replacement that Spook cannot check is not called lost", async (t) => {
  for (const known of [true, false])
    await t.test(known ? "with a name" : "without a name", async () => {
      const server = fakeHome({ "plan.svg": "old" });
      const { provider, at, root, messages } = openWindow(server);
      await provider.readDirectory(root);
      if (!known)
        server.state.after = (command) => {
          if (command === "change") lostAnswer();
        };
      await provider.delete(at("plan.svg"), { recursive: false });
      const [old] = server.kept.keys();

      // It arrives, and nothing that says so does.
      server.state.after = lostAnswer;
      await assert.rejects(
        provider.writeFile(at("plan.svg"), bytes("new"), overwrite),
        /may or may not be done/,
      );
      await settle();
      assert.equal(server.text("plan.svg"), "new");
      const said =
        "VS Code deleted plan.svg to replace it, and Spook could not check whether the new file arrived on Canal House. Look there before you try again.";
      assert.deepEqual(messages(), [
        known ? `${said} The old one can still be there, as ${old}.` : said,
      ]);
    });
});

test("a move over a file that went without an answer leaves nothing behind", async () => {
  const server = fakeHome({ "a.svg": "new", "plan.svg": "old" });
  const { provider, at, root, messages } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("plan.svg"), { recursive: false });
  server.state.after = (command) => {
    if (command !== "change") return;
    server.state.after = undefined;
    lostAnswer();
  };
  await assert.rejects(
    provider.rename(at("a.svg"), at("plan.svg"), { overwrite: true }),
    /may or may not be done/,
  );
  await settle();
  assert.deepEqual([...server.files.keys()], ["plan.svg"]);
  assert.equal(server.text("plan.svg"), "new");
  assert.deepEqual(messages(), []);
});

test("a file somebody deleted stays deleted", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n", "b.yaml": "b: 1\n" });
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("a.yaml"), { recursive: false });
  await provider.writeFile(at("c.yaml"), bytes("c: 1\n"), overwrite);
  await provider.rename(at("b.yaml"), at("a.yaml"), { overwrite: false });
  await provider.delete(at("a.yaml"), { recursive: false });
  await settle();
  assert.deepEqual([...server.files.keys()], ["c.yaml"]);
});

test("a set of files that did not all arrive says which ones", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = fakeHome({});
  const view = openWindow(server);
  server.state.before = (command, { path }) => {
    if (command === "write" && path === "two.png")
      server.answers.write = () => ({ refused: "no_space" });
    else if (command === "write") server.answers.write = write;
  };
  const write = server.answers.write;
  await view.provider.writeFile(view.at("one.png"), bytes("1"), overwrite);
  await assert.rejects(
    view.provider.writeFile(view.at("two.png"), bytes("2"), overwrite),
    /not enough space/,
  );
  t.mock.timers.tick(2_000);
  assert.deepEqual(view.messages(), [
    "1 file did not arrive on Canal House: two.png. 1 file did.",
  ]);
});

test("the hash of an open file is its base, also after a window reload", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const first = openWindow(server);
  await first.provider.readFile(first.at("a.yaml"));
  first.show(first.open("a.yaml", "a: 1\n"), "a: 2\n");
  const kept = () => [...first.stored.values()].filter(Boolean);
  await waitFor("the base to be stored", () => kept().length);
  assert.deepEqual(kept(), [sha("a: 1\n")], "a hash, and never the text");

  const next = openWindow(server, first);
  const doc = next.open("a.yaml", "a: 2\n", true);
  await next.provider.readFile(next.at("a.yaml"));
  await next.save(doc);
  assert.equal(server.text("a.yaml"), "a: 2\n");

  next.show(doc, "a: 3\n");
  server.put("a.yaml", "a: 9\n");
  const last = openWindow(server, next);
  await last.provider.readFile(last.at("a.yaml"));
  await assert.rejects(
    last.save(last.open("a.yaml", "a: 3\n", true)),
    /changed on Canal House/,
  );
});

test("a save starts from the version on the screen, whatever else was read", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n", "b.yaml": "b: 1\n" });
  const { provider, at, open, show, save } = openWindow(server);
  // VS Code reads it, and an extension reads a newer one before it opens.
  await provider.readFile(at("a.yaml"));
  server.put("a.yaml", "a: 2\n");
  await provider.readFile(at("a.yaml"));
  const doc = open("a.yaml", "a: 1\n");
  show(doc, "a: mine\n");
  await assert.rejects(save(doc), /changed on Canal House after you opened it/);
  assert.equal(server.text("a.yaml"), "a: 2\n");

  // A text that no version has is of nobody knows when.
  await provider.readFile(at("b.yaml"));
  const other = open("b.yaml", "b: 0\n");
  show(other, "b: mine\n");
  await assert.rejects(save(other), /changed on Canal House after you opened/);
  assert.equal(server.text("b.yaml"), "b: 1\n");
});

test("a comparison is a yes to the version on the screen, not to one that came after", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  const { provider, at, open, show, save, compare, events } = view;
  await provider.readFile(at("a.yaml"));
  const doc = open("a.yaml", "a: 1\n");
  show(doc, "a: mine\n");
  server.put("a.yaml", "a: 2\n");
  await assert.rejects(save(doc), /changed on Canal House/);
  const shown = compare(doc, "a: 2\n");

  // Somebody writes a third one, and an extension reads it in the background.
  server.put("a.yaml", "a: 3\n");
  await provider.readFile(at("a.yaml"));
  events.length = 0;
  await assert.rejects(save(doc), /changed on Canal House/);
  assert.equal(server.text("a.yaml"), "a: 3\n");
  // VS Code reads the other side again because of this.
  assert.ok(events.some(({ uri }) => uri.path === doc.uri.path));

  // Behind another tab, nobody sees which version it is about.
  shown.text = "a: 3\n";
  const [tab] = view.window.tabGroups.all[0].tabs;
  tab.isActive = false;
  await assert.rejects(save(doc), /changed on Canal House/);
  assert.equal(server.text("a.yaml"), "a: 3\n");

  // Auto Save chooses nothing, also with both versions on the screen.
  tab.isActive = true;
  const { AfterDelay } = vscode.TextDocumentSaveReason;
  await assert.rejects(
    save(doc, undefined, AfterDelay),
    /changed on Canal House/,
  );
  assert.equal(server.text("a.yaml"), "a: 3\n");

  await save(doc);
  assert.equal(server.text("a.yaml"), "a: mine\n");
});

test("a comparison works in another encoding too", async () => {
  const server = fakeHome({ "notes.txt": "one\n" });
  const { provider, at, open, show, save, compare } = openWindow(server);
  await provider.readFile(at("notes.txt"));
  const doc = open("notes.txt", "one\n");
  doc.encoding = "windows1252";
  show(doc, "café ✓\n");
  server.files.set("notes.txt", {
    data: Buffer.from("thé\n", "latin1"),
    version: 99,
  });
  // What this encoding has no letter for becomes a question mark.
  const bytes = Buffer.from("café ?\n", "latin1");
  await assert.rejects(save(doc, bytes), /changed on Canal House/);
  compare(doc, "thé\n");
  await save(doc, bytes);
  assert.deepEqual(server.files.get("notes.txt")!.data, bytes);
});

test("an upload never takes the place of unsaved text, nor the other way around", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const { provider, at, open, show, save } = openWindow(server);
  await provider.readFile(at("a.yaml"));
  const doc = open("a.yaml", "a: 1\n");
  show(doc, "a: mine\n");
  await assert.rejects(
    provider.writeFile(at("a.yaml"), bytes("a: upload\n"), overwrite),
    /a\.yaml has unsaved changes in an editor, so nothing was replaced or deleted/,
  );
  assert.equal(server.text("a.yaml"), "a: 1\n");
  await save(doc);
  assert.equal(server.text("a.yaml"), "a: mine\n");

  // Without unsaved text it goes through. The editor does not show it yet when
  // somebody types on, and that is no yes to losing the upload.
  await provider.writeFile(at("a.yaml"), bytes("a: upload\n"), overwrite);
  show(doc, "a: mine too\n");
  await assert.rejects(save(doc), /changed on Canal House/);
  assert.equal(server.text("a.yaml"), "a: upload\n");
});

test("unsaved text that VS Code drops before a delete is still unsaved after it", async (t) => {
  const refused =
    /a\.yaml has unsaved changes in an editor, so nothing was replaced or deleted/;
  const open = async () => {
    const server = fakeHome({ "www/a.yaml": "a: 1\n", "b.yaml": "b" });
    const view = openWindow(server);
    await view.provider.readDirectory(view.root);
    await view.provider.readDirectory(view.at("www"));
    await view.provider.readFile(view.at("www/a.yaml"));
    const doc = view.open("www/a.yaml", "a: 1\n");
    view.show(doc, "a: mine\n");
    const { provider, at } = view;
    const target = at("www/a.yaml");
    const work: Record<string, () => Promise<unknown>> = {
      deleting: () => provider.writeFile(target, bytes("new"), overwrite),
      renaming: () => provider.rename(at("b.yaml"), target, overwrite),
      creating: () => provider.copy(at("b.yaml"), target, overwrite),
    };
    return { server, view, doc, work };
  };

  for (const how of ["deleting", "renaming", "creating"])
    await t.test(how, async () => {
      const { server, view, doc, work } = await open();
      await assert.rejects(view.over("www/a.yaml", work[how], how), refused);
      assert.equal(server.sent("change").length, 0);
      assert.equal(server.text("www/a.yaml"), "a: 1\n");
      assert.deepEqual([doc.text, doc.isDirty], ["a: mine\n", true]);

      // Once it is saved there is nothing left to lose.
      await view.save(doc);
      assert.equal(server.text("www/a.yaml"), "a: mine\n");
      await view.over("www/a.yaml", work[how], how);
      assert.notEqual(server.text("www/a.yaml"), "a: mine\n");
    });

  await t.test("text of only empty lines", async () => {
    const { server, view, doc, work } = await open();
    view.show(doc, "\n\n");
    await assert.rejects(view.over("www/a.yaml", work.deleting), refused);
    assert.equal(server.text("www/a.yaml"), "a: 1\n");
    assert.deepEqual([doc.text, doc.isDirty], ["\n\n", true]);
  });

  await t.test("no text at all is nothing to lose", async () => {
    const { server, view, doc, work } = await open();
    view.show(doc, "");
    await view.over("www/a.yaml", work.deleting);
    assert.equal(server.text("www/a.yaml"), "new");
  });

  await t.test("somebody types on at that moment", async () => {
    const { server, view, doc, work } = await open();
    view.show(doc, "\n\n😀: mine\n");
    const { edit } = view.state;
    const seen: string[] = [];
    view.state.edit = (edits: unknown) => {
      const applied = edit(edits);
      view.show(doc, doc.text + "more");
      seen.push(doc.text);
      return applied;
    };
    await assert.rejects(view.over("www/a.yaml", work.deleting), refused);
    assert.equal(server.text("www/a.yaml"), "a: 1\n");
    assert.deepEqual(seen, ["\n\n😀: mine\nmore"]);
    assert.deepEqual([doc.text, doc.isDirty], ["\n\n😀: mine\nmore", true]);
  });

  await t.test("the folder it is in", async () => {
    const { server, view, doc } = await open();
    await assert.rejects(
      view.over("www", async () => undefined),
      refused,
    );
    assert.equal(server.text("www/a.yaml"), "a: 1\n");
    assert.equal(doc.isDirty, true);
    view.show(doc, "a: 1\n", false);
    await view.over("www", async () => undefined);
    assert.equal(server.text("www/a.yaml"), undefined);
  });

  await t.test("while the home is away", async () => {
    const { view, doc, work } = await open();
    view.disconnect("reconnecting");
    await assert.rejects(view.over("www/a.yaml", work.deleting), refused);
    assert.equal(doc.isDirty, true);
  });
});

test("an editor that shows an upload goes on from there", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const { provider, at, open, show, save } = openWindow(server);
  await provider.readFile(at("a.yaml"));
  const doc = open("a.yaml", "a: 1\n");
  // Twice, faster than VS Code reads it again.
  await provider.writeFile(at("a.yaml"), bytes("a: 2\n"), overwrite);
  await provider.writeFile(at("a.yaml"), bytes("a: 3\n"), overwrite);
  show(doc, "a: 3\n", false);
  show(doc, "a: 4\n");
  await save(doc);
  assert.equal(server.text("a.yaml"), "a: 4\n");
});

test("somebody who types on while it saves still saves", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\r\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\r\n");
  view.show(doc, "a: 2\r\n");
  view.state.handlers.saving.forEach((tell: (event: object) => void) =>
    tell({ document: doc }),
  );
  // Formatted on the way out, and then the next letters.
  view.show(doc, "a:  2\r\n");
  view.show(doc, "a:  23\r\n");
  view.show(doc, "a:  234\r\n");
  await view.provider.writeFile(doc.uri, bytes("a:  2\r\n"), overwrite);
  assert.equal(server.text("a.yaml"), "a:  2\r\n");
  await view.save(doc);
  assert.equal(server.text("a.yaml"), "a:  234\r\n");
});

test("a save that never came does not lend its text to a later upload", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");
  view.show(doc, "a: 2\n");
  for (const tell of view.state.handlers.saving) tell({ document: doc });
  doc.text = "a: 3\n";
  later = 31_000;
  await assert.rejects(
    view.provider.writeFile(doc.uri, bytes("a: 2\n"), overwrite),
    /a\.yaml has unsaved changes in an editor/,
  );
  assert.equal(server.text("a.yaml"), "a: 1\n");
});

test("a save after an upload with a lost answer does not go over that upload", async () => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  const view = openWindow(server);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");
  // It arrives, and nobody can say so.
  server.state.after = (command) => {
    if (command === "write")
      server.state.before = (next) => {
        if (next === "look") throw new Error("Not now");
      };
    if (command === "write") lostAnswer();
  };
  await assert.rejects(
    view.provider.writeFile(view.at("a.yaml"), bytes("a: upload\n"), overwrite),
    /may or may not be done/,
  );
  server.state.before = server.state.after = undefined;
  view.show(doc, "a: mine\n");
  await assert.rejects(view.save(doc), /changed on Canal House/);
  assert.equal(server.text("a.yaml"), "a: upload\n");
});

test("a file that moves over unsaved text does not make that text its own", async () => {
  const server = fakeHome({ "a.yaml": "a\n", "b.yaml": "b\n" });
  const { provider, at, root, open, show, save } = openWindow(server);
  await provider.readDirectory(root);
  await provider.readFile(at("a.yaml"));
  await provider.readFile(at("b.yaml"));
  open("a.yaml", "a\n");
  const doc = open("b.yaml", "b\n");
  await provider.delete(at("b.yaml"), { recursive: false });
  show(doc, "b: mine\n");
  await provider.rename(at("a.yaml"), at("b.yaml"), { overwrite: false });
  await assert.rejects(save(doc), /changed on Canal House/);
  assert.equal(server.text("b.yaml"), "a\n");
});

test("a renamed file stays when the home goes away while Spook looks", async () => {
  const view = openWindow(fakeHome({ "a.yaml": "a: 1\n" }));
  const { provider, at, root } = view;
  await provider.readDirectory(root);
  await provider.rename(at("a.yaml"), at("b.yaml"), { overwrite: false });

  const looking = provider.stat(at("b.yaml"));
  view.disconnect("reconnecting");
  assert.equal((await looking).size, "a: 1\n".length);
});

test("a delete that nothing announced leaves a file with unsaved changes", async (t) => {
  const refused =
    /a\.yaml has unsaved changes in an editor, so nothing was replaced or deleted/;
  const open = async () => {
    const server = fakeHome({ "www/a.yaml": "a: 1\n" });
    const view = openWindow(server);
    await view.provider.readDirectory(view.root);
    await view.provider.readDirectory(view.at("www"));
    await view.provider.readFile(view.at("www/a.yaml"));
    const doc = view.open("www/a.yaml", "a: 1\n");
    return { server, view, doc };
  };

  await t.test("typed before", async () => {
    const { server, view, doc } = await open();
    view.show(doc, "a: mine\n");
    for (const path of ["www/a.yaml", "www"])
      await assert.rejects(
        view.provider.delete(view.at(path), { recursive: true }),
        refused,
      );
    assert.equal(server.sent("change").length, 0);

    view.show(doc, "a: 1\n", false);
    await view.provider.delete(view.at("www"), { recursive: true });
    assert.equal(server.text("www/a.yaml"), undefined);
  });

  await t.test("typed while Spook looks", async (sub) => {
    const { server, view, doc } = await open();
    const now = Date.now;
    sub.mock.method(Date, "now", () => now() + 60_000);
    server.state.after = (command) => {
      if (command === "list") view.show(doc, "a: mine\n");
    };
    await assert.rejects(
      view.provider.delete(view.at("www"), { recursive: true }),
      refused,
    );
    assert.equal(server.sent("change").length, 0);
  });
});

test("a delete leaves a file that somebody replaced in the meantime", async (t) => {
  const changed = /changed on Canal House in the meantime/;
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "a.yaml": "a: 1\n", "home.log": "one\n" });
  const view = openWindow(server);
  const { provider, at, root } = view;
  const gone = (path: string) =>
    provider.delete(at(path), { recursive: false });
  await provider.readDirectory(root);

  // Spook hears about it when the home is back, and nobody looked again.
  server.put("a.yaml", "a: somebody else\n");
  view.disconnect("reconnecting");
  view.reconnect();
  await settle();
  await assert.rejects(gone("a.yaml"), changed);
  assert.equal(server.text("a.yaml"), "a: somebody else\n");
  assert.equal(server.sent("change").length, 0);
  await gone("a.yaml");
  assert.equal(server.text("a.yaml"), undefined);

  // One that never stays the same can still go, after saying so once.
  for (const line of ["two\n", "three\n"]) {
    server.put("home.log", line);
    later += 10_000;
    if (line === "two\n") await assert.rejects(gone("home.log"), changed);
    else await gone("home.log");
  }
  assert.equal(server.text("home.log"), undefined);

  // Also when the Explorer looks more than once before the person tries again,
  // and when it was the home that said so.
  for (const says of ["Spook", "the home"]) {
    server.put("home.log", "one\n");
    later += 10_000;
    await provider.readDirectory(root);
    server.put("home.log", "two\n");
    if (says === "Spook") later += 10_000;
    await assert.rejects(gone("home.log"), changed);
    await settle();
    for (const line of ["three\n", "four\n"]) {
      server.put("home.log", line);
      later += 10_000;
      await provider.readDirectory(root);
    }
    await gone("home.log");
    assert.equal(server.text("home.log"), undefined);
  }

  // That is for one time. When it fails for another reason, the next version
  // is a new one again.
  server.put("home.log", "one\n");
  later += 10_000;
  await provider.readDirectory(root);
  server.put("home.log", "two\n");
  later += 10_000;
  await assert.rejects(gone("home.log"), changed);
  const { change } = server.answers;
  server.answers.change = () => ({ refused: "denied" });
  later += 10_000;
  await assert.rejects(gone("home.log"), /has no permission/);
  server.answers.change = change;
  server.put("home.log", "three\n");
  later += 10_000;
  await assert.rejects(gone("home.log"), changed);
  await gone("home.log");

  // The question can still be on the screen while the Explorer shows the new
  // one. That is no yes to it, however often it looks.
  server.put("c.yaml", "c: 1\n");
  later += 10_000;
  await view.provider.readDirectory(root);
  server.put("c.yaml", "c: somebody else\n");
  for (let looks = 0; looks < 2; looks++) {
    later += 10_000;
    await provider.readDirectory(root);
  }
  await assert.rejects(gone("c.yaml"), changed);
  assert.equal(server.text("c.yaml"), "c: somebody else\n");
  await gone("c.yaml");

  // Another one with the name of what the person deleted is a new one.
  server.put("c.yaml", "c: 3\n");
  later += 10_000;
  await provider.readDirectory(root);
  await gone("c.yaml");
  assert.equal(server.text("c.yaml"), undefined);

  // What this window wrote itself is no surprise.
  await provider.writeFile(at("b.yaml"), bytes("b: 1\n"), overwrite);
  await provider.writeFile(at("b.yaml"), bytes("b: 2\n"), overwrite);
  await gone("b.yaml");
  assert.equal(server.text("b.yaml"), undefined);
});

test("a delete is about what somebody saw, and nothing else in that place", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ thing: "a file", "full/one": "x" });
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  const become = () => {
    server.files.delete("thing");
    server.put("thing/years/of.work", "x");
  };

  // Right after the listing: only the home can know.
  become();
  await assert.rejects(
    provider.delete(at("thing"), { recursive: true }),
    /changed on Canal House in the meantime, so nothing was changed there/,
  );
  await settle();
  // VS Code looks once more before it deletes. That is no yes either.
  assert.equal((await provider.stat(at("thing"))).type, 2);
  const sent = server.sent("change").length;
  await assert.rejects(
    provider.delete(at("thing"), { recursive: true }),
    /changed on Canal House in the meantime/,
  );
  assert.equal(server.sent("change").length, sent);
  assert.equal(server.text("thing/years/of.work"), "x");

  // Now somebody was told, so the next yes is about the folder.
  await provider.delete(at("thing"), { recursive: true });
  assert.equal(server.text("thing/years/of.work"), undefined);

  // Somebody can take a while to answer the question of VS Code. The Explorer
  // hears about the folder in the meantime, or first that the file is gone.
  for (const between of [false, true]) {
    server.put("thing", "a file");
    later += 60_000;
    await provider.readDirectory(root);
    if (between) {
      server.files.delete("thing");
      later += 60_000;
      await assert.rejects(provider.stat(at("thing")), {
        code: "FileNotFound",
      });
    }
    become();
    later += 60_000;
    await provider.stat(at("thing"));
    later += 60_000;
    const before = server.sent("change").length;
    await assert.rejects(
      provider.delete(at("thing"), { recursive: true }),
      /changed on Canal House in the meantime/,
    );
    assert.equal(server.sent("change").length, before);
    assert.equal(server.text("thing/years/of.work"), "x");
    await provider.delete(at("thing"), { recursive: true });
  }

  // The home has the last word about what is empty.
  server.folders.add("new");
  later += 11_000;
  await provider.readDirectory(root);
  assert.deepEqual(await provider.readDirectory(at("new")), []);
  server.put("new/late", "x");
  await assert.rejects(
    provider.delete(at("new"), { recursive: false }),
    /This folder is not empty/,
  );
  assert.equal(server.text("new/late"), "x");
});

test("a delete is about that folder, and not about another one with its name", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const server = fakeHome({ "packages/hall.yaml": "a: 1\n" });
  const { provider, at, root } = openWindow(server);
  const gone = () => provider.delete(at("packages"), { recursive: true });
  const changed = /changed on Canal House in the meantime/;
  const replaceIt = () => {
    server.folders.delete("packages");
    server.folders.add("packages");
    server.put("packages/new.yaml", "b: 1\n");
  };

  // Right after the listing, only the home can know.
  await provider.readDirectory(root);
  replaceIt();
  await assert.rejects(gone(), changed);
  assert.equal(server.sent("change").length, 1);

  // Or the Explorer hears about it before the person answers.
  await settle();
  await provider.readDirectory(root);
  replaceIt();
  later += 10_000;
  await provider.readDirectory(root);
  await assert.rejects(gone(), changed);
  assert.equal(server.sent("change").length, 1);
  assert.equal(server.text("packages/new.yaml"), "b: 1\n");

  // A file that comes in it does not make it another folder.
  server.put("packages/late.yaml", "c: 1\n");
  later += 10_000;
  await gone();
  assert.ok(!server.folders.has("packages"));

  // One that this window put there a moment ago has to be that one too, whether
  // the Explorer looked since or not.
  const ways: Record<string, () => Promise<unknown>> = {
    make: () => provider.createDirectory(at("packages")),
    rename: () =>
      provider.rename(at("a"), at("packages"), { overwrite: false }),
    copy: () => provider.copy(at("a"), at("packages"), { overwrite: false }),
  };
  for (const [way, put] of Object.entries(ways))
    await t.test(way, async () => {
      server.put("a/one.yaml", "a: 1\n");
      later += 10_000;
      await provider.readDirectory(root);
      await put();
      await gone();
      assert.ok(!server.folders.has("packages"));

      server.put("a/one.yaml", "a: 1\n");
      later += 10_000;
      await provider.readDirectory(root);
      await put();
      replaceIt();
      later += 10_000;
      await assert.rejects(gone(), changed);
      assert.equal(server.text("packages/new.yaml"), "b: 1\n");
      await gone();
    });

  // A no for another reason is no yes to the next one, and neither is a yes to
  // the second one a yes to the third.
  server.put("packages/hall.yaml", "a: 1\n");
  later += 10_000;
  await provider.readDirectory(root);
  const { change } = server.answers;
  server.answers.change = () => ({ refused: "denied" });
  await assert.rejects(gone(), /has no permission/);
  server.answers.change = change;
  for (let another = 0; another < 2; another++) {
    replaceIt();
    later += 10_000;
    await assert.rejects(gone(), changed);
    assert.equal(server.text("packages/new.yaml"), "b: 1\n");
  }
});

test("a folder that changed once takes two tries to delete, not three", async () => {
  const server = fakeHome({ "packages/hall.yaml": "a: 1\n" });
  const { provider, at, root } = openWindow(server);
  const gone = () => provider.delete(at("packages"), { recursive: true });
  await provider.readDirectory(root);
  server.folders.delete("packages");
  server.put("packages/new.yaml", "b: 1\n");

  await assert.rejects(gone(), /changed on Canal House in the meantime/);
  await settle();
  await gone();
  assert.ok(!server.folders.has("packages"));
});

test("something without a marker is never the same thing", async () => {
  const server = fakeHome({ "packages/hall.yaml": "a: 1\n" });
  const { list } = server.answers;
  server.answers.list = (fields) => {
    const answer: any = list(fields);
    for (const { entries = [] } of answer.folders)
      for (const entry of entries) delete entry.marker;
    return answer;
  };
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  await assert.rejects(
    provider.delete(at("packages"), { recursive: true }),
    /changed on Canal House in the meantime/,
  );
  assert.equal(server.sent("change").length, 0);
});

test("a new folder without an answer is not called made, nor deleted unseen", async (t) => {
  for (const [way, name] of [
    ["before", "other.yaml"],
    ["after", undefined],
  ] as const)
    await t.test("lost " + way, async () => {
      const server = fakeHome();
      const { provider, at, root } = openWindow(server);
      await provider.readDirectory(root);
      server.state[way] = () => {
        server.state[way] = undefined;
        // Another person is faster, while the home does not hear this one.
        if (name) server.put("packages/" + name, "a: 1\n");
        lostAnswer();
      };
      await assert.rejects(
        provider.createDirectory(at("packages")),
        /may or may not be done/,
      );
      await assert.rejects(
        provider.delete(at("packages"), { recursive: true }),
      );
      assert.ok(server.folders.has("packages"));
      assert.equal(server.sent("change").length, 1);
    });

  // When there is nothing, that is known.
  const server = fakeHome();
  const { provider, at } = openWindow(server);
  await settle();
  server.state.before = () => {
    server.state.before = undefined;
    lostAnswer();
  };
  await assert.rejects(
    provider.createDirectory(at("packages")),
    /nothing changed on Canal House/,
  );
});

test("looking in a lot of other folders does not make somebody forget what was here", async (t) => {
  const now = Date.now;
  let later = 0;
  t.mock.method(Date, "now", () => now() + later);
  const others = Array.from({ length: 201 }, (_, index) => "other/" + index);
  const server = fakeHome({
    thing: "a file",
    ...Object.fromEntries(others.map((path) => [path + "/x", ""])),
  });
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  server.files.delete("thing");
  server.put("thing/years/of.work", "x");
  await provider.readDirectory(at("other"));
  for (const path of others) await provider.readDirectory(at(path));

  // The question of VS Code is still open while the Explorer shows the folder.
  later = 60_000;
  await provider.readDirectory(root);
  await provider.stat(at("thing"));
  await assert.rejects(
    provider.delete(at("thing"), { recursive: true }),
    /changed on Canal House in the meantime/,
  );
  assert.equal(server.text("thing/years/of.work"), "x");
});

test("what nobody saw is not deleted before somebody did", async () => {
  const server = fakeHome({ "photos/one.jpg": "x" });
  const { provider, at } = openWindow(server);
  // VS Code looks by itself. That is not somebody.
  await provider.stat(at("photos"));
  await assert.rejects(
    provider.delete(at("photos"), { recursive: true }),
    /cannot tell whether you have seen what photos is now on Canal House/,
  );
  assert.equal(server.sent("change").length, 0);
  await provider.delete(at("photos"), { recursive: true });
  assert.equal(server.text("photos/one.jpg"), undefined);
});

test("a link stays a link after a save", async (t) => {
  const server = fakeHome({ "a.yaml": "a: 1\n" });
  server.links.add("a.yaml");
  const view = openWindow(server);
  await view.provider.readDirectory(view.root);
  await view.provider.readFile(view.at("a.yaml"));
  const doc = view.open("a.yaml", "a: 1\n");
  view.show(doc, "a: 2\n");
  view.events.length = 0;
  await view.save(doc);
  await view.provider.stat(view.at("a.yaml"));
  server.put("b.yaml", "");
  view.focus(false);
  const watching = view.provider.watch(view.root, { recursive: true });
  t.after(() => watching.dispose());
  view.focus(true);
  const about = (name: string) =>
    view.events.filter(({ uri }) => uri.path.endsWith(name));
  await waitFor("the other file to show up", () => about("b.yaml").length);
  // An editor closes when VS Code hears that its file is gone.
  assert.ok(
    about("a.yaml").every(({ type }) => type === FileChangeType.Changed),
  );
});

test("one answer can leave folders for the next question", async (t) => {
  const server = fakeHome({ "one/a": "", "two/b": "", "three/c": "" });
  server.state.most = 3;
  const view = openWindow(server);
  for (const path of ["one", "two", "three"])
    await view.provider.readDirectory(view.at(path));
  for (const path of ["one", "two", "three"]) server.put(path + "/new", "");
  view.events.length = 0;
  view.focus(false);
  const watching = view.provider.watch(view.root, { recursive: true });
  t.after(() => watching.dispose());
  view.focus(true);
  await waitFor("news of all three", () => view.events.length >= 3);
  assert.deepEqual(
    view.events.map(({ uri }) => uri.path.split("House/")[1]).sort(),
    ["one/new", "three/new", "two/new"],
  );
});

test("a link that became a folder is not deleted as that link", async () => {
  const server = fakeHome({ "photos/one.jpg": "x" });
  server.links.add("photos");
  const { provider, at, root } = openWindow(server);
  await provider.readDirectory(root);
  server.links.delete("photos");
  await assert.rejects(
    provider.delete(at("photos"), { recursive: true }),
    /changed on Canal House in the meantime/,
  );
  const { change } = server.sent("change")[0].fields;
  assert.deepEqual([change.delete.folder, change.delete.link], [true, true]);
  // Also when the Explorer hears about it on the way to the delete.
  await settle();
  await assert.rejects(
    provider.delete(at("photos"), { recursive: true }),
    /changed on Canal House in the meantime/,
  );
  assert.equal(server.sent("change").length, 1);
  assert.equal(server.text("photos/one.jpg"), "x");
});

test("a write that waits is not sent over the next connection", async (t) => {
  await t.test("behind a question", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { env, UIKind } = vscode;
    env.uiKind = UIKind.Web;
    t.after(() => (env.uiKind = UIKind.Desktop));
    const server = fakeHome({ "a.txt": "old" });
    const view = openWindow(server);
    let answer: ((choice: string) => void) | undefined;
    view.state.answer = () => new Promise((resolve) => (answer = resolve));
    const sending = view.provider.writeFile(
      view.at("a.txt"),
      bytes("new"),
      overwrite,
    );
    const result = assert.rejects(sending, /The connection dropped before/);
    await waitFor("the question", () => {
      t.mock.timers.tick(300);
      return answer;
    });
    view.disconnect("reconnecting");
    view.reconnect();
    answer!("Replace");
    await result;
    assert.equal(server.sent("write").length, 0);
    assert.equal(server.text("a.txt"), "old");
  });

  await t.test("before it did anything", async () => {
    const server = fakeHome({ "a.yaml": "a" });
    const view = openWindow(server);
    await view.provider.readDirectory(view.root);
    const { provider, at } = view;
    for (const work of [
      () => provider.delete(at("a.yaml"), { recursive: false }),
      () => provider.writeFile(at("a.yaml"), bytes("b"), overwrite),
      () => provider.rename(at("a.yaml"), at("b.yaml"), {}),
      () => provider.copy(at("a.yaml"), at("b.yaml"), {}),
      () => provider.createDirectory(at("new")),
    ]) {
      const result = assert.rejects(work(), /The connection dropped before/);
      view.disconnect("reconnecting");
      view.reconnect();
      await result;
    }
    // An open editor takes longer to tell a save from an upload.
    await provider.readFile(at("a.yaml"));
    const doc = view.open("a.yaml", "a");
    const saving = assert.rejects(view.save(doc), /connection dropped before/);
    view.disconnect("reconnecting");
    view.reconnect();
    await saving;
    assert.equal(server.sent("change").length, 0);
    assert.equal(server.sent("write").length, 0);
  });

  await t.test("for its turn", async () => {
    const server = fakeHome({});
    const view = openWindow(server);
    await settle();
    const release: (() => void)[] = [];
    server.state.before = (command) =>
      command === "write" &&
      new Promise<void>((resolve) => release.push(resolve));
    const names = ["1", "2", "3", "4"];
    const sending = Promise.allSettled(
      names.map((name) =>
        view.provider.writeFile(view.at(name), bytes(name), overwrite),
      ),
    );
    await waitFor("all three files", () => release.length === 3);
    await settle();
    assert.equal(server.sent("write").length, 3);
    view.disconnect("reconnecting");
    view.reconnect();
    server.state.before = undefined;
    for (const go of release) go();
    const [, , , last] = await sending;
    assert.equal(last.status, "rejected");
    assert.equal(server.sent("write").length, 3);
    assert.equal(server.text("4"), undefined);
  });

  await t.test("for the list", async () => {
    const server = fakeHome({ "a.yaml": "a", "b/c": "c" });
    const view = openWindow(server);
    await settle();
    for (const work of [
      () => view.provider.delete(view.at("b/c"), { recursive: false }),
      () => view.provider.rename(view.at("b/c"), view.at("d"), {}),
      () => view.provider.copy(view.at("b/c"), view.at("d"), {}),
    ]) {
      let next: (() => void) | undefined;
      server.state.after = (command) =>
        command === "list" && new Promise<void>((resolve) => (next = resolve));
      const result = assert.rejects(work(), { code: "Unavailable" });
      await waitFor("the request", () => next);
      server.state.after = undefined;
      view.disconnect();
      view.reconnect();
      next!();
      await result;
    }
    assert.equal(server.sent("change").length, 0);
  });

  await t.test("until the moment it goes", async (sub) => {
    const server = fakeHome({ "b/c": "c" });
    const view = openWindow(server);
    await view.provider.readDirectory(view.at("b"));
    const now = Date.now;
    let later = 0;
    sub.mock.method(Date, "now", () => now() + later);
    for (const [index, work] of [
      () => view.provider.delete(view.at("b/c"), { recursive: false }),
      () => view.provider.rename(view.at("b/c"), view.at("d"), {}),
      () => view.provider.copy(view.at("b/c"), view.at("d"), {}),
    ].entries()) {
      // The answer is in, and VS Code hears about it right before the change.
      server.put(`b/new-${index}`, "");
      later += 3_000;
      const listener = view.provider.onDidChangeFile(() => {
        listener.dispose();
        view.disconnect("reconnecting");
        view.reconnect();
      });
      await assert.rejects(work(), /The connection dropped before/);
      await settle();
    }
    assert.equal(server.sent("change").length, 0);
    assert.equal(server.text("b/c"), "c");
  });
});

test("a copy or a move without an answer is only done when it is that one", async (t) => {
  const large = "x".repeat(20);
  const lost = (way: "before" | "after", server: ReturnType<typeof fakeHome>) =>
    (server.state[way] = (command) => {
      if (command !== "change") return;
      server.state[way] = undefined;
      // Somebody else is faster, while nobody is listening.
      if (way === "before" && !server.files.has("to"))
        server.put("to", "other");
      lostAnswer();
    });
  for (const [job, way, from, said] of [
    ["copy", "after", "a", undefined],
    ["copy", "before", "a", /may or may not be done/],
    ["copy", "after", "folder", /may or may not be done/],
    ["rename", "after", "a", /may or may not be done/],
    ["rename", "after", "folder", /may or may not be done/],
    ["rename", "before", "a", /may or may not be done/],
  ] as const)
    await t.test(`${job} ${from}, lost ${way}`, async () => {
      const server = fakeHome({ a: large, "folder/b": "b" });
      const { provider, at } = openWindow(server);
      await settle();
      lost(way, server);
      const work = provider[job](at(from), at("to"), { overwrite: false });
      if (said) await assert.rejects(work, said);
      else await work;
      assert.equal(server.sent("change").length, 1);
    });

  // Gone from here, and a folder there that looks the same: still nobody knows.
  const server = fakeHome({ "a/one": "x" });
  const { provider, at } = openWindow(server);
  await settle();
  server.state.before = (command) => {
    if (command !== "change") return;
    server.state.before = undefined;
    server.folders.delete("a");
    server.files.delete("a/one");
    server.put("to/two", "other");
    lostAnswer();
  };
  await assert.rejects(
    provider.rename(at("a"), at("to"), { overwrite: false }),
    /may or may not be done/,
  );
});

test("a file that is replaced comes back without any room on the home", async () => {
  const server = fakeHome({ "video.mp4": "old" });
  const { provider, at, root, messages } = openWindow(server);
  await provider.readDirectory(root);
  await provider.delete(at("video.mp4"), { recursive: false });
  const { upload } = server.answers;
  // Every new file is one too many, the empty one as well.
  server.answers.upload = (fields) =>
    fields.step.start ? { refused: "no_space" } : upload(fields);
  await assert.rejects(
    provider.writeFile(at("video.mp4"), new Uint8Array(2 * part), overwrite),
    /not enough space/,
  );
  await settle();
  assert.equal(server.text("video.mp4"), "old");
  assert.deepEqual(messages(), []);
});
