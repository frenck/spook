import "./own-lock.ts";

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import type { ConnectionHost } from "../../src/connection/controller.ts";
import { sessionKey } from "../../src/desktop/homes.ts";
import { historyKey } from "../../src/desktop/version-files.ts";
import type { HistoryItem } from "../../src/editor/drafts/history/versions.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeMemento, fakeSecrets } from "../storage.ts";
import { Uri } from "../vscode.ts";
import { desktopEntry } from "./entry.ts";

// The real desktop entry, sign-out, history and files on disk. Only the parts
// of VS Code and the screens are replaced.
const { commands, env, window } = fakeVscode({
  workspace: {
    isTrusted: true,
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
});
let host: ConnectionHost;
let keeper: ReturnType<typeof versionKeeper>;
const connectionUI: Record<string, unknown> = {};
const { activate } = await desktopEntry(
  (_: unknown, desktop: ConnectionHost) => {
    host = desktop;
    return {
      disconnect() {},
      connect() {},
      current() {},
      forgetVersions: (home: string) => keeper.forget(home),
      depart: (_home: string, _action: string, leave: () => unknown) => leave(),
    };
  },
  { "./desktop/connections/ui.ts": { connectionUI } },
);
const { versionKeeper } =
  await import("../../src/editor/drafts/history/keeper.ts");

const home = "https://home.example/";
const item: HistoryItem = {
  home,
  ref: { kind: "script", id: "script.hall" },
  key: "hall",
};

const signal = new AbortController().signal;

async function start(
  t: TestContext,
  { remoteName, uiKind = 1 }: { remoteName?: string; uiKind?: number } = {},
) {
  const storage = await mkdtemp(join(tmpdir(), "spook-sign-out-"));
  t.after(() => rm(storage, { recursive: true, force: true }));
  const login = { home, clientId: "client", refreshToken: "private" };
  const secrets = new Map([[sessionKey, JSON.stringify([login])]]);
  Object.assign(env, { remoteName, uiKind });
  connectionUI.info = connectionUI.warn = () => {};
  connectionUI.pickHome = async (homes: unknown[]) => homes[0];

  activate({
    subscriptions: [],
    globalState: fakeMemento(),
    workspaceState: fakeMemento(),
    globalStorageUri: Uri.file(storage),
    secrets: fakeSecrets(secrets),
  } as unknown as ExtensionContext);
  keeper = versionKeeper(host.versions!);

  keeper.signedIn(home, "lee");
  assert.equal(
    await keeper.saved(item, {
      text: "alias: Hall\n",
      revision: "r1",
      config: { alias: "Hall" },
    }),
    true,
  );
  return {
    host,
    keeper,
    secrets,
    files: async () =>
      (await readdir(storage, { recursive: true, withFileTypes: true })).filter(
        (entry) => entry.isFile(),
      ).length,
  };
}

test("signing out deletes the history of that home from the disk, and its key", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const { files, secrets, keeper } = await start(t);
  assert.equal(await files(), 1);
  assert.ok(secrets.has(historyKey));

  await commands["spook.signOut"]();
  assert.equal(secrets.has(sessionKey), false);
  assert.equal(await files(), 0);
  assert.equal(secrets.has(historyKey), false);
  assert.deepEqual((await keeper.list(item)).versions, []);
});

test("forgetting a home does the same", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("Nothing to send"));
  const { files, secrets } = await start(t);
  connectionUI.pickAction = async () => "forget";
  await commands["spook.manageHomes"]();
  assert.equal(await files(), 0);
  assert.equal(secrets.has(historyKey), false);
});

test("a sign-in that Home Assistant ended takes the history along", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 }),
  );
  window.withProgress = async () => undefined;
  const { host, files, secrets } = await start(t);
  assert.equal(await host.signIn({ home }, signal, () => {}), undefined);
  assert.equal(await files(), 0);
  assert.equal(secrets.has(historyKey), false);
});

test("a home that does not answer keeps its history", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  const { host, files } = await start(t);
  await host
    .signIn({ home }, signal, () => {})
    .then(undefined, () => undefined);
  await host.refresh(home, new AbortController().signal).catch(() => undefined);
  assert.equal(await files(), 1);
});

test("a remote window and a browser write no history", async (t) => {
  for (const where of [{ remoteName: "ssh-remote" }, { uiKind: 2 }]) {
    const { files, keeper } = await start(t, where);
    assert.equal(keeper.lasting, false);
    assert.equal(await files(), 0);
    assert.equal((await keeper.list(item)).versions.length, 1);
  }
});
