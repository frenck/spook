import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext, Uri, WorkspaceFolder } from "vscode";

import { fakeMemento } from "../../storage.ts";
import { linkOffer, window, workspace } from "./configuration-host.ts";
import { workspaceFolder } from "./files.ts";

function host(...roots: WorkspaceFolder[]) {
  const stats: string[] = [];
  const prompts: string[] = [];
  const choices: string[][] = [];
  const opened: string[] = [];
  const linked = new Set<string>();
  const context = {
    globalState: fakeMemento(),
    workspaceState: fakeMemento(),
  } as unknown as ExtensionContext;
  let answer!: (value?: string) => void;
  workspace.isTrusted = true;
  workspace.workspaceFolders = roots;
  workspace.fs = {
    readFile: async () => new TextEncoder().encode("homeassistant: {}"),
    async stat({ path }: Uri) {
      stats.push(path);
      if (path.includes("absent")) throw Error("missing");
      return { size: 20, type: path.includes("symlink") ? 65 : 1 };
    },
  };
  window.showInformationMessage = (
    message: string,
    ...options: { title: string }[]
  ) => {
    prompts.push(message);
    choices.push(options.map((item) => item.title));
    return new Promise((resolve) => {
      answer = (title) => resolve(options.find((item) => item.title === title));
    });
  };
  const start = () => {
    const offer = linkOffer(
      context,
      (folder) => linked.has(folder.name),
      async (folder) => {
        opened.push(folder.name);
      },
    );
    offer.refresh();
    return offer;
  };
  return {
    context,
    stats,
    prompts,
    choices,
    opened,
    linked,
    start,
    choose: (value?: string) => answer(value),
  };
}

test("only trusted local roots with a regular configuration file get an offer", async () => {
  const h = host(
    workspaceFolder("home", "spook"),
    workspaceFolder("query", "file", "x"),
    workspaceFolder("absent"),
    workspaceFolder("symlink"),
    workspaceFolder("bound"),
    workspaceFolder("away", "vscode-remote"),
    workspaceFolder("remote-home", "spook-config"),
    workspaceFolder("virtual", "memfs"),
    workspaceFolder("local"),
  );
  h.linked.add("bound");
  workspace.isTrusted = false;
  const offer = h.start();
  assert.deepEqual(h.stats, []);
  workspace.isTrusted = true;
  offer.refresh();
  await setImmediate();
  assert.deepEqual(h.stats, [
    "/absent/configuration.yaml",
    "/symlink/configuration.yaml",
    "/local/configuration.yaml",
  ]);
  assert.equal(h.prompts.length, 1);
  assert.match(h.prompts[0], /local/);
  assert.deepEqual(h.choices[0], ["Link Folder…", "Keep Offline"]);
  assert.deepEqual(h.opened, []);
  h.choose("Link Folder…");
  await setImmediate();
  assert.deepEqual(h.opened, ["local"]);
  offer.dispose();
});

test("serialize offers and distinguish a session dismissal from Keep Offline", async () => {
  const h = host(workspaceFolder("one"), workspaceFolder("two"));
  const offer = h.start();
  offer.refresh();
  await setImmediate();
  assert.equal(h.prompts.length, 1);
  h.choose("Keep Offline");
  await setImmediate();
  assert.match(h.prompts[1], /two/);
  h.choose();
  await setImmediate();
  offer.refresh();
  await setImmediate();
  assert.equal(h.prompts.length, 2);
  assert.equal(h.stats.length, 3);
  offer.dispose();
  const next = h.start();
  await setImmediate();
  assert.match(h.prompts[2], /two/);
  next.dispose();
  h.choose();
});

test("late answers cannot link a stale, suppressed or already linked root", async () => {
  for (const reason of [
    "trust",
    "removed",
    "bound",
    "manual",
    "disposed",
    "missing",
  ]) {
    const root = workspaceFolder(reason);
    const h = host(root);
    const offer = h.start();
    await setImmediate();
    if (reason === "trust") workspace.isTrusted = false;
    if (reason === "removed") workspace.workspaceFolders = [];
    if (reason === "bound") h.linked.add(reason);
    if (reason === "manual") offer.suppress(root);
    if (reason === "disposed") offer.dispose();
    if (reason === "missing") workspace.fs.stat = async () => ({ type: 2 });
    h.choose("Link Folder…");
    await setImmediate();
    assert.deepEqual(h.opened, [], reason);
    offer.dispose();
  }
});

test("creating configuration.yaml retries only the missing root and respects earlier decisions", async () => {
  const root = workspaceFolder("absent");
  const suppressed = workspaceFolder("absent-suppressed");
  const other = workspaceFolder("absent-other");
  const bound = workspaceFolder("bound");
  const h = host(root, suppressed, other, bound);
  h.linked.add("bound");
  const offer = h.start();
  await setImmediate();
  assert.equal(h.stats.length, 3);
  assert.equal(h.prompts.length, 0);
  offer.suppress(suppressed);
  h.linked.clear();
  workspace.fs.stat = async ({ path }: Uri) => {
    h.stats.push(path);
    return { size: 20, type: 1 };
  };
  offer.refresh();
  offer.refresh(suppressed);
  offer.refresh(bound);
  await setImmediate();
  assert.equal(h.stats.length, 3);
  offer.refresh(root);
  await setImmediate();
  assert.equal(h.stats.length, 4);
  assert.equal(h.stats.at(-1), "/absent/configuration.yaml");
  assert.equal(h.prompts.length, 1);
  h.choose();
  await setImmediate();
  offer.refresh(root);
  await setImmediate();
  assert.equal(h.prompts.length, 1);
  assert.equal(h.stats.length, 4);
  offer.dispose();
});

test("a create event during the initial stat survives a stale negative result", async () => {
  const root = workspaceFolder("race");
  const h = host(root);
  let resolve!: (stat: { type: number }) => void;
  workspace.fs.stat = () =>
    new Promise((done) => {
      resolve = done;
    });
  const offer = h.start();
  offer.refresh(root);
  workspace.fs.stat = async () => ({ size: 20, type: 1 });
  resolve({ type: 2 });
  await setImmediate();
  assert.equal(h.prompts.length, 1);
  offer.dispose();
  h.choose();
});

test("re-adding a dismissed folder offers linking again while Keep Offline persists", async () => {
  const offline = workspaceFolder("offline");
  const dismissed = workspaceFolder("dismissed");
  const h = host(offline, dismissed);
  const offer = h.start();
  await setImmediate();
  h.choose("Keep Offline");
  await setImmediate();
  h.choose();
  await setImmediate();
  workspace.workspaceFolders = [];
  offer.refresh();
  workspace.workspaceFolders = [offline, dismissed];
  offer.refresh();
  await setImmediate();
  assert.equal(h.prompts.length, 3);
  assert.match(h.prompts[2], /dismissed/);
  offer.dispose();
  h.choose();
});

test("replacing a root at the same URI invalidates pending decisions even before a debounced refresh", async () => {
  for (const choice of ["Link Folder…", "Keep Offline"]) {
    const h = host(workspaceFolder("home"));
    const offer = h.start();
    await setImmediate();
    workspace.workspaceFolders = [workspaceFolder("home")];
    h.choose(choice);
    await setImmediate();
    offer.refresh();
    await setImmediate();
    assert.deepEqual(h.opened, []);
    assert.equal(h.prompts.length, 2);
    h.choose("Link Folder…");
    await setImmediate();
    assert.deepEqual(h.opened, ["home"]);
    offer.dispose();
  }
});

test("a late file check cannot mark a re-added root as scanned", async () => {
  const root = workspaceFolder("home");
  const h = host(root);
  let resolve!: (stat: { type: number }) => void;
  workspace.fs.stat = () =>
    new Promise((done) => {
      resolve = done;
    });
  const offer = h.start();
  workspace.workspaceFolders = [];
  offer.refresh();
  workspace.workspaceFolders = [root];
  workspace.fs.stat = async () => ({ type: 2 });
  offer.refresh();
  resolve({ type: 1 });
  await setImmediate();
  assert.equal(h.prompts.length, 0);
  workspace.fs.stat = async () => ({ size: 20, type: 1 });
  offer.refresh(root);
  await setImmediate();
  assert.equal(h.prompts.length, 1);
  offer.dispose();
  h.choose();
});

test("Keep Offline persists for that folder and never links it", async () => {
  const home = workspaceFolder("home");
  const h = host(home);
  const first = h.start();
  await setImmediate();
  h.choose("Keep Offline");
  await setImmediate();
  assert.deepEqual(h.opened, []);
  first.dispose();

  const second = h.start();
  await setImmediate();
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(h.opened, []);
  second.dispose();
});

for (const [kept, other] of [
  ["globalState", "workspaceState"],
  // From before it counted in every workspace.
  ["workspaceState", "globalState"],
] as const)
  test(`Keep Offline counts when only the ${kept} has it`, async () => {
    const home = workspaceFolder("home");
    const h = host(home);
    const key = "spook.configurationOffline:" + home.uri.toString();
    await h.context[kept].update(key, true);
    const offer = h.start();
    await setImmediate();
    assert.deepEqual(h.prompts, []);
    assert.deepEqual(h.context[other].keys(), []);
    offer.dispose();
  });

test("Keep Offline is kept for every workspace", async () => {
  const h = host(workspaceFolder("home"));
  const offer = h.start();
  await setImmediate();
  h.choose("Keep Offline");
  await setImmediate();
  assert.equal(h.context.globalState.keys().length, 1);
  assert.deepEqual(h.context.workspaceState.keys(), []);
  offer.dispose();
});

for (const text of [
  "services: {}",
  "homeassistant: true",
  "homeassistant:\n  enabled: true\nmqtt:\n  server: mqtt://localhost",
  "homeassistant: {discovery_topic: ha, status_topic: ha/status}",
])
  test(
    "skip linking unrelated configuration.yaml with " + text.split("\n")[0],
    async () => {
      const h = host(workspaceFolder("service"));
      workspace.fs.readFile = async () => new TextEncoder().encode(text);
      workspace.fs.stat = async (path: string) => ({
        size: text.length,
        type: path.endsWith(".HA_VERSION") ? 0 : 1,
      });
      const offer = h.start();
      await setImmediate();
      assert.deepEqual(h.prompts, []);
      offer.dispose();
    },
  );
