import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { ExtensionContext, WorkspaceFolder } from "vscode";

import { folder, linkOffer, window, workspace } from "./configuration-host.ts";

function host(...roots: WorkspaceFolder[]) {
  const stats: string[] = [];
  const prompts: string[] = [];
  const choices: string[][] = [];
  const opened: string[] = [];
  const linked = new Set<string>();
  const state = new Map<string, boolean>();
  const context = {
    workspaceState: {
      get: (key: string) => state.get(key),
      update: (key: string, value: boolean) => state.set(key, value),
    },
  } as unknown as ExtensionContext;
  let answer!: (value?: string) => void;
  workspace.isTrusted = true;
  workspace.workspaceFolders = roots;
  workspace.fs = {
    readFile: async () => new TextEncoder().encode("homeassistant: {}"),
    async stat(path: string) {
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
    folder("home", "spook"),
    folder("query", "file", "x"),
    folder("absent"),
    folder("symlink"),
    folder("bound"),
    folder("away", "vscode-remote"),
    folder("remote-home", "spook-config"),
    folder("virtual", "memfs"),
    folder("local"),
  );
  h.linked.add("bound");
  workspace.isTrusted = false;
  const offer = h.start();
  assert.deepEqual(h.stats, []);
  workspace.isTrusted = true;
  offer.refresh();
  await tick();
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
  await tick();
  assert.deepEqual(h.opened, ["local"]);
  offer.dispose();
});

test("serialize offers and distinguish a session dismissal from Keep Offline", async () => {
  const h = host(folder("one"), folder("two"));
  const offer = h.start();
  offer.refresh();
  await tick();
  assert.equal(h.prompts.length, 1);
  h.choose("Keep Offline");
  await tick();
  assert.match(h.prompts[1], /two/);
  h.choose();
  await tick();
  offer.refresh();
  await tick();
  assert.equal(h.prompts.length, 2);
  assert.equal(h.stats.length, 3);
  offer.dispose();
  const next = h.start();
  await tick();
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
    const root = folder(reason);
    const h = host(root);
    const offer = h.start();
    await tick();
    if (reason === "trust") workspace.isTrusted = false;
    if (reason === "removed") workspace.workspaceFolders = [];
    if (reason === "bound") h.linked.add(reason);
    if (reason === "manual") offer.suppress(root);
    if (reason === "disposed") offer.dispose();
    if (reason === "missing") workspace.fs.stat = async () => ({ type: 2 });
    h.choose("Link Folder…");
    await tick();
    assert.deepEqual(h.opened, [], reason);
    offer.dispose();
  }
});

test("creating configuration.yaml retries only the missing root and respects earlier decisions", async () => {
  const root = folder("absent");
  const suppressed = folder("absent-suppressed");
  const other = folder("absent-other");
  const bound = folder("bound");
  const h = host(root, suppressed, other, bound);
  h.linked.add("bound");
  const offer = h.start();
  await tick();
  assert.equal(h.stats.length, 3);
  assert.equal(h.prompts.length, 0);
  offer.suppress(suppressed);
  h.linked.clear();
  workspace.fs.stat = async (path: string) => {
    h.stats.push(path);
    return { size: 20, type: 1 };
  };
  offer.refresh();
  offer.refresh(suppressed);
  offer.refresh(bound);
  await tick();
  assert.equal(h.stats.length, 3);
  offer.refresh(root);
  await tick();
  assert.equal(h.stats.length, 4);
  assert.equal(h.stats.at(-1), "/absent/configuration.yaml");
  assert.equal(h.prompts.length, 1);
  h.choose();
  await tick();
  offer.refresh(root);
  await tick();
  assert.equal(h.prompts.length, 1);
  assert.equal(h.stats.length, 4);
  offer.dispose();
});

test("a create event during the initial stat survives a stale negative result", async () => {
  const root = folder("race");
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
  await tick();
  assert.equal(h.prompts.length, 1);
  offer.dispose();
  h.choose();
});

test("re-adding a dismissed folder offers linking again while Keep Offline persists", async () => {
  const offline = folder("offline");
  const dismissed = folder("dismissed");
  const h = host(offline, dismissed);
  const offer = h.start();
  await tick();
  h.choose("Keep Offline");
  await tick();
  h.choose();
  await tick();
  workspace.workspaceFolders = [];
  offer.refresh();
  workspace.workspaceFolders = [offline, dismissed];
  offer.refresh();
  await tick();
  assert.equal(h.prompts.length, 3);
  assert.match(h.prompts[2], /dismissed/);
  offer.dispose();
  h.choose();
});

test("replacing a root at the same URI invalidates pending decisions even before a debounced refresh", async () => {
  for (const choice of ["Link Folder…", "Keep Offline"]) {
    const h = host(folder("home"));
    const offer = h.start();
    await tick();
    workspace.workspaceFolders = [folder("home")];
    h.choose(choice);
    await tick();
    offer.refresh();
    await tick();
    assert.deepEqual(h.opened, []);
    assert.equal(h.prompts.length, 2);
    h.choose("Link Folder…");
    await tick();
    assert.deepEqual(h.opened, ["home"]);
    offer.dispose();
  }
});

test("a late file check cannot mark a re-added root as scanned", async () => {
  const root = folder("home");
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
  await tick();
  assert.equal(h.prompts.length, 0);
  workspace.fs.stat = async () => ({ size: 20, type: 1 });
  offer.refresh(root);
  await tick();
  assert.equal(h.prompts.length, 1);
  offer.dispose();
  h.choose();
});

test("Keep Offline persists for that folder and never links it", async () => {
  const home = folder("home");
  const h = host(home);
  const first = h.start();
  await tick();
  h.choose("Keep Offline");
  await tick();
  assert.deepEqual(h.opened, []);
  first.dispose();

  const second = h.start();
  await tick();
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(h.opened, []);
  second.dispose();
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
      const h = host(folder("service"));
      workspace.fs.readFile = async () => new TextEncoder().encode(text);
      workspace.fs.stat = async (path: string) => ({
        size: text.length,
        type: path.endsWith(".HA_VERSION") ? 0 : 1,
      });
      const offer = h.start();
      await tick();
      assert.deepEqual(h.prompts, []);
      offer.dispose();
    },
  );
