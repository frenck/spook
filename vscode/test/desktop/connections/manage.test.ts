import assert from "node:assert/strict";
import test from "node:test";
import type { Home } from "../../../src/connection/home.ts";
import { Homes } from "../../../src/desktop/homes.ts";
import {
  forgetHome,
  homeLabel,
  manageHomes,
  renameHome,
  signOutHome,
  validateName,
  type Action,
  type ConnectionDeps,
} from "../../../src/desktop/connections/manage.ts";

const address = "https://home.example/";
const session = { clientId: "client", refreshToken: "secret-token" };

async function setup(
  answers: {
    home?: string;
    action?: Action;
    name?: string;
    forget?: boolean;
    network?: boolean;
    revokeFails?: boolean;
  } = {},
) {
  const values = new Map<string, string>([["spook.draft.one", "{}"]]);
  const homes = new Homes({
    get: async (key) => values.get(key),
    store: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  });
  await homes.update(address, { ...session, name: "Home" });

  const log: string[] = [];
  const revoked: string[] = [];
  const disconnected: string[] = [];
  const cleared: string[] = [];
  const deps: ConnectionDeps = {
    homes,
    ui: {
      async pickHome(list: Home[]) {
        return list.find((entry) => entry.home === (answers.home ?? address));
      },
      async pickAction() {
        return answers.action;
      },
      async askName(_, validate) {
        if (answers.name !== undefined)
          assert.equal(validate(answers.name), undefined);
        return answers.name;
      },
      async confirmForget() {
        return answers.forget ?? false;
      },
      info: (message) => void log.push("info: " + message),
      warn: (message) => void log.push("warn: " + message),
    },
    async revoke(home, saved) {
      revoked.push(home + " " + saved.refreshToken);
      if (answers.revokeFails) throw new Error("offline");
    },
    confirmNetwork: async () => answers.network ?? true,
    disconnect: (home) => void disconnected.push(home),
    clearPins: async (home) => void cleared.push(home),
  };
  return { deps, homes, values, log, revoked, disconnected, cleared };
}

test("label homes by name, else host", () => {
  assert.equal(homeLabel({ home: address, name: "Beach" }), "Beach");
  assert.equal(homeLabel({ home: address }), "home.example");
  assert.match(validateName("x".repeat(65)) ?? "", /64/);
});

test("rename keeps the session connected", async () => {
  const { deps, homes, log, disconnected, cleared } = await setup({
    name: "Beach house",
  });
  await renameHome(deps);
  assert.equal((await homes.get(address))?.name, "Beach house");
  assert.equal((await homes.get(address))?.refreshToken, "secret-token");
  assert.deepEqual(disconnected, []);
  assert.deepEqual(cleared, []);
  assert.deepEqual(log, [`info: Renamed ${address} to Beach house.`]);
});

test("cancelled rename changes nothing", async () => {
  const { deps, homes, log } = await setup();
  await renameHome(deps);
  assert.equal((await homes.get(address))?.name, "Home");
  assert.deepEqual(log, []);
});

test("sign out revokes, disconnects and forgets", async () => {
  const { deps, homes, values, revoked, disconnected, cleared } = await setup({
    action: "signOut",
  });
  await manageHomes(deps);
  assert.deepEqual(revoked, [address + " secret-token"]);
  assert.deepEqual(disconnected, [address]);
  assert.deepEqual(cleared, [address]);
  assert.equal(await homes.get(address), undefined);
  assert.equal(values.get("spook.draft.one"), "{}");
});

test("sign out still forgets when revoking fails, and says so", async () => {
  const { deps, homes, log } = await setup({ revokeFails: true });
  await signOutHome(deps);
  assert.equal(await homes.get(address), undefined);
  assert.match(log[0], /^warn: Signed out locally/);
});

test("declining plain HTTP keeps the session", async () => {
  const { deps, homes, revoked, cleared } = await setup({ network: false });

  await signOutHome(deps);
  assert.deepEqual(cleared, []);
  assert.deepEqual(revoked, []);
  assert.ok(await homes.get(address));
});

test("forget never revokes and keeps drafts", async () => {
  const { deps, homes, values, revoked, disconnected, log, cleared } =
    await setup({
      action: "forget",
      forget: true,
    });
  await manageHomes(deps);
  assert.deepEqual(revoked, []);
  assert.deepEqual(disconnected, [address]);
  assert.deepEqual(cleared, [address]);
  assert.equal(await homes.get(address), undefined);
  assert.equal(values.get("spook.draft.one"), "{}");
  assert.match(log[0], /stays valid/);
  assert.ok(log.every((line) => !line.includes("secret-token")));
});

test("forget needs confirmation", async () => {
  const { deps, homes, disconnected, cleared } = await setup({ forget: false });
  await forgetHome(deps);
  assert.ok(await homes.get(address));
  assert.deepEqual(disconnected, []);
  assert.deepEqual(cleared, []);
});

test("nothing remembered says so", async () => {
  const { deps, homes, log } = await setup();
  await homes.forget(address);
  await manageHomes(deps);
  assert.match(log[0], /No Home Assistant homes are remembered/);
});

test("pin storage errors warn without undoing sign out", async () => {
  const { deps, homes, log } = await setup();
  deps.clearPins = async () => {
    throw new Error("private storage details");
  };
  await signOutHome(deps);
  assert.equal(await homes.get(address), undefined);
  assert.match(log[0], /^warn: .*pinned documents/);
  assert.doesNotMatch(log.join(" "), /private storage details/);
});
