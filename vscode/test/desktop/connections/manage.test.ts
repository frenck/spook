import "../own-lock.ts";

import assert from "node:assert/strict";
import test from "node:test";

import type { Address, Home } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import {
  type Action,
  type ConnectionDeps,
  forgetHome,
  manageHomes,
  renameHome,
  renameSavedHome,
  signOutForRemote,
  signOutHome,
} from "../../../src/desktop/connections/manage.ts";
import { Homes } from "../../../src/desktop/homes.ts";
import { sessionWatch } from "../../../src/desktop/session-watch.ts";
import { fakeSecrets } from "../../storage.ts";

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
  const homes = new Homes(fakeSecrets(values));
  await homes.update(address, { ...session, name: "Home" });

  const log: string[] = [];
  const revoked: string[] = [];
  const disconnected: string[] = [];
  const cleared: string[] = [];
  const versions: string[] = [];
  const deps: ConnectionDeps = {
    homes,
    ui: {
      async pickHome(list: Home[]) {
        return list.find((entry) => entry.home === (answers.home ?? address));
      },
      async pickAction() {
        return answers.action;
      },
      async askName() {
        return answers.name;
      },
      pickAddress: async () => undefined,
      pickAddressAction: async () => undefined,
      askAddress: async () => undefined,
      confirmAddress: async () => false,
      confirmUnseen: async () => false,
      offerWayPast: async () => false,
      looking: async (_, work) => work(),
      info: (message) => void log.push("info: " + message),
      warn: (message) => void log.push("warn: " + message),
    },
    async revoke(saved) {
      revoked.push(saved.home + " " + saved.refreshToken);
      if (answers.revokeFails) throw new Error("offline");
    },
    getPast: async () => false,
    confirmNetwork: async () => ((answers.network ?? true) ? {} : undefined),
    async depart(_, action, leave) {
      if (action === "signOut" || answers.forget) await leave();
    },
    disconnect: (home) => void disconnected.push(home),
    clearPins: async (home) => void cleared.push(home),
    forgetVersions: async (home) => void versions.push(home),
    current: () => undefined,
    connect: async () => undefined,
    suggestions: () => [],
    prove: async () => {},
  };
  return {
    deps,
    homes,
    values,
    log,
    revoked,
    disconnected,
    cleared,
    versions,
  };
}

test("rename keeps the session connected", async () => {
  const { deps, homes, log, disconnected, cleared } = await setup({
    name: "Beach house",
  });
  await renameHome(deps);
  assert.equal((await homes.get(address))?.chosenName, "Beach house");
  assert.equal((await homes.get(address))?.name, "Home");
  assert.equal((await homes.get(address))?.refreshToken, "secret-token");
  assert.deepEqual(disconnected, []);
  assert.deepEqual(cleared, []);
  assert.deepEqual(log, [
    "info: Spook calls this home Beach house on this device. Its name in Home Assistant is still the same.",
  ]);
});

for (const name of ["", " \n ", "Home"])
  test(`the name ${JSON.stringify(name)} goes back to the one of the home`, async () => {
    const { deps, homes, log } = await setup({ name });
    await homes.rename(address, "Beach house", session.refreshToken);
    await renameHome(deps);
    assert.equal((await homes.get(address))?.chosenName, undefined);
    assert.deepEqual(log, [
      "info: This home has its name from Home Assistant again: Home.",
    ]);
  });

test("a rename from a message is about that home only", async () => {
  const { deps, homes, log } = await setup({ name: "Cabin" });
  deps.ui.pickHome = async () => assert.fail("unexpected picker");
  const cabin = "https://cabin.example/";
  await homes.update(cabin, { ...session, name: "Home" });
  await renameSavedHome(deps, cabin);
  assert.equal((await homes.get(cabin))?.chosenName, "Cabin");
  assert.equal((await homes.get(address))?.chosenName, undefined);

  log.length = 0;
  await homes.forget(cabin, session.refreshToken);
  await renameSavedHome(deps, cabin);
  assert.match(log[0], /session .*changed/);
});

test("cancelled rename changes nothing", async () => {
  const { deps, homes, log } = await setup();
  await renameHome(deps);
  assert.equal((await homes.get(address))?.name, "Home");
  assert.deepEqual(log, []);
});

test("sign out revokes, disconnects and forgets", async () => {
  const { deps, homes, values, revoked, disconnected, cleared, versions } =
    await setup({
      action: "signOut",
    });
  await manageHomes(deps);
  assert.deepEqual(revoked, [address + " secret-token"]);
  assert.deepEqual(disconnected, [address]);
  assert.deepEqual(cleared, [address]);
  assert.deepEqual(versions, [address]);
  assert.equal(await homes.get(address), undefined);
  assert.equal(values.get("spook.draft.one"), "{}");
});

test("sign out still forgets when revoking fails, and says only that", async () => {
  const { deps, homes, log } = await setup({ revokeFails: true });
  await signOutHome(deps);
  assert.equal(await homes.get(address), undefined);
  assert.equal(log.length, 1);
  assert.match(log[0], /^warn: Signed out locally/);
});

test("sign out goes to the addresses the home has after the question about drafts", async () => {
  const { deps, homes } = await setup();
  const other = "https://other.example/" as Address;
  await homes.addAddress(address, session.refreshToken, other);
  const asked: unknown[] = [];
  deps.confirmNetwork = async () => ({ plainHTTP: other });
  deps.depart = async (_, __, leave) => {
    await homes.removeAddress(
      address,
      session.refreshToken,
      address as Address,
    );
    await leave();
  };
  deps.revoke = async ({ addresses }, plainHTTP) =>
    void asked.push(addresses, plainHTTP);
  await signOutHome(deps);
  assert.deepEqual(asked, [[other], other]);
});

test("declining plain HTTP keeps the session", async () => {
  const { deps, homes, revoked, cleared } = await setup({ network: false });

  await signOutHome(deps);
  assert.deepEqual(cleared, []);
  assert.deepEqual(revoked, []);
  assert.ok(await homes.get(address));
});

test("forget never revokes and keeps drafts", async () => {
  const { deps, homes, values, revoked, disconnected, log, cleared, versions } =
    await setup({
      action: "forget",
      forget: true,
    });
  await manageHomes(deps);
  assert.deepEqual(versions, [address]);
  assert.deepEqual(revoked, []);
  assert.deepEqual(disconnected, [address]);
  assert.deepEqual(cleared, [address]);
  assert.equal(await homes.get(address), undefined);
  assert.equal(values.get("spook.draft.one"), "{}");
  assert.match(log[0], /stays valid/);
  assert.ok(log.every((line) => !line.includes("secret-token")));
});

test("forget needs confirmation", async () => {
  const { deps, homes, disconnected, cleared, versions } = await setup({
    forget: false,
  });
  await forgetHome(deps);
  assert.deepEqual(versions, []);
  assert.ok(await homes.get(address));
  assert.deepEqual(disconnected, []);
  assert.deepEqual(cleared, []);
});

test("nothing remembered says so", async () => {
  const { deps, homes, log } = await setup();
  await homes.forget(address, session.refreshToken);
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
  assert.match(log[0], /^warn: .*pinned items/);
  assert.doesNotMatch(log.join(" "), /private storage details/);
});

for (const action of ["signOut", "forget"] as const) {
  test(
    action + " waits for draft confirmation before changing the home",
    async () => {
      const { deps, homes, revoked, cleared, disconnected } = await setup({
        action,
      });
      const prompts: string[] = [];
      deps.depart = async (home, operation) => {
        prompts.push(home + " " + operation);
      };
      await manageHomes(deps);
      assert.deepEqual(prompts, [address + " " + action]);
      assert.deepEqual(revoked, []);
      assert.deepEqual(cleared, []);
      assert.deepEqual(disconnected, []);
      assert.equal(
        (await homes.get(address))?.refreshToken,
        session.refreshToken,
      );
    },
  );

  test(
    action + " preserves a replacement session while confirmation is open",
    async () => {
      const { deps, homes, revoked, cleared, disconnected, log } = await setup({
        action,
      });
      deps.depart = async (home, _, leave) => {
        await homes.update(home, {
          ...session,
          refreshToken: "replacement",
        });
        await leave();
      };
      await manageHomes(deps);
      assert.deepEqual(revoked, []);
      assert.deepEqual(cleared, []);
      assert.deepEqual(disconnected, []);
      assert.equal((await homes.get(address))?.refreshToken, "replacement");
      assert.match(log[0], /session .*changed/);
      assert.doesNotMatch(log.join(" "), /replacement|secret-token/);
    },
  );
}

test("sign out leaves a new login intact when revocation completes", async () => {
  const { deps, homes, cleared, disconnected, log } = await setup();
  deps.revoke = async (saved) => {
    assert.equal(saved.refreshToken, session.refreshToken);
    await homes.update(saved.home, { ...session, refreshToken: "replacement" });
  };
  await signOutHome(deps);
  assert.deepEqual(cleared, []);
  assert.deepEqual(disconnected, []);
  assert.equal((await homes.get(address))?.refreshToken, "replacement");
  assert.doesNotMatch(log.join(" "), /Signed out/);
});

test("a replacement just before removal keeps its live connection and pins", async () => {
  const { deps, homes, disconnected, cleared } = await setup({ forget: true });
  const forget = homes.forget.bind(homes);
  homes.forget = async (home, expected) => {
    await homes.update(home, { ...session, refreshToken: "replacement" });
    return forget(home, expected);
  };
  await forgetHome(deps);
  assert.equal((await homes.get(address))?.refreshToken, "replacement");
  assert.deepEqual(disconnected, []);
  assert.deepEqual(cleared, []);
});

test("the departure guard covers revocation through local cleanup", async () => {
  const { deps, homes, revoked, cleared, disconnected } = await setup();
  deps.depart = async (_, action, leave) => {
    assert.equal(action, "signOut");
    assert.deepEqual(revoked, []);
    await leave();
    assert.equal(await homes.get(address), undefined);
    assert.deepEqual(revoked, [address + " secret-token"]);
    assert.deepEqual(cleared, [address]);
    assert.deepEqual(disconnected, [address]);
  };
  await signOutHome(deps);
});

for (const action of ["signOut", "forget"] as const) {
  for (const prompt of ["home", "action"] as const) {
    test(`${action} keeps a replacement login during the ${prompt} picker`, async () => {
      const { deps, homes, revoked, cleared, disconnected, log } = await setup({
        action,
        forget: true,
      });
      const replace = () =>
        homes.update(address, { ...session, refreshToken: "replacement" });
      const entry = {
        home: address,
        name: "Home",
        chosenName: undefined,
        addresses: [address],
      };
      deps.ui.pickHome = async (list) => {
        assert.deepEqual(list, [entry]);
        if (prompt === "home") await replace();
        return list[0];
      };
      deps.ui.pickAction = async (selected) => {
        assert.deepEqual(selected, entry);
        await replace();
        return action;
      };
      deps.depart = async () =>
        assert.fail("stale selection reached confirmation");
      deps.confirmNetwork = async () =>
        assert.fail("stale selection reached network prompt");
      if (prompt === "action") await manageHomes(deps);
      else if (action === "signOut") await signOutHome(deps);
      else await forgetHome(deps);
      assert.equal((await homes.get(address))?.refreshToken, "replacement");
      assert.deepEqual(revoked, []);
      assert.deepEqual(disconnected, []);
      assert.deepEqual(cleared, []);
      assert.match(log[0], /session .*changed/);
      assert.doesNotMatch(log.join(" "), /replacement|secret-token/);
    });
  }
}

test("a replacement login keeps its name when the rename prompt is open", async () => {
  const { deps, homes, log } = await setup({ action: "rename" });
  deps.ui.askName = async (entry) => {
    assert.deepEqual(entry, {
      home: address,
      name: "Home",
      chosenName: undefined,
      addresses: [address],
    });
    await homes.update(address, {
      ...session,
      refreshToken: "replacement",
      name: "New",
    });
    return "Old";
  };
  await manageHomes(deps);
  assert.equal((await homes.get(address))?.name, "New");
  assert.match(log[0], /session .*changed/);
});

async function connected(t: import("node:test").TestContext) {
  const fixture = await setup();
  const { deps, homes } = fixture;
  const remote = { home: address, address, name: "Home" } as Remote;
  deps.ui.pickHome = async () => assert.fail("unexpected picker");
  assert.equal(signOutForRemote(deps, remote), undefined);
  const watch = await sessionWatch(
    { onDidChange: () => ({ dispose() {} }) },
    homes,
    address,
    session.refreshToken,
  )(remote);
  t.after(() => watch.dispose());
  return { ...fixture, signOut: signOutForRemote(deps, remote)! };
}

test("sign out only the watched desktop login, never another saved home", async (t) => {
  const { homes, signOut, revoked, disconnected } = await connected(t);
  await homes.update("https://other.example/", {
    ...session,
    refreshToken: "other",
  });
  await signOut(() => true);
  assert.deepEqual(revoked, [address + " secret-token"]);
  assert.deepEqual(disconnected, [address]);
  assert.equal(await homes.get(address), undefined);
  assert.ok(await homes.get("https://other.example/"));
});

test("a replacement login at the same address before clicking sign out stays intact", async (t) => {
  const { homes, signOut, revoked, disconnected } = await connected(t);
  await homes.update(address, { ...session, refreshToken: "other" });
  await signOut(() => true);
  assert.deepEqual(revoked, []);
  assert.deepEqual(disconnected, []);
  assert.equal((await homes.get(address))?.refreshToken, "other");
});

for (const phase of ["network", "drafts", "revoke"]) {
  test(
    "switching homes during " + phase + " never disconnects the new session",
    async (t) => {
      const { deps, homes, signOut, revoked, disconnected } =
        await connected(t);
      let active = true;
      if (phase === "network")
        deps.confirmNetwork = async () => {
          active = false;
          return {};
        };
      if (phase === "drafts")
        deps.depart = async (_, __, leave) => {
          active = false;
          await leave();
        };
      if (phase === "revoke") {
        const revoke = deps.revoke;
        deps.revoke = async (saved) => {
          active = false;
          await revoke(saved);
        };
      }
      await signOut(() => active);
      // Only the revoked address, never the home that was switched to.
      assert.deepEqual(disconnected, phase === "revoke" ? [address] : []);
      assert.deepEqual(
        revoked,
        phase === "revoke" ? [address + " secret-token"] : [],
      );
      assert.equal(!!(await homes.get(address)), phase !== "revoke");
    },
  );
}
