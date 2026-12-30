import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { get } from "node:http";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import { fingerprint } from "../../src/connection/account.ts";
import type { Away } from "../../src/connection/away.ts";
import type { Address, Home } from "../../src/connection/home.ts";
import { knowSavedHomes } from "../../src/connection/home-name.ts";
import type { Remote } from "../../src/connection/session.ts";
import type { ConnectionDeps } from "../../src/desktop/connections/manage.ts";
import type { SavedHome } from "../../src/desktop/homes.ts";
import { fakeModule, fakeVscode } from "../fake-vscode.ts";
import { fakeMemento } from "../storage.ts";
import { turns as flush, waitFor } from "../wait-for.ts";
import {
  at,
  contract,
  dialogs,
  house,
  impostor,
  line,
  secretStorage,
  street,
  user,
} from "./street.ts";

// The real controller with the real sign-in, on a street with fake homes.
const { commands, env, workspace, window } = fakeVscode({
  commands: {
    ran: [],
    executeCommand: (...call) => void commands.ran.push(call),
  },
  window: { onDidChangeWindowState() {} },
  Uri: { parse: String, joinPath: (_, name) => ({ path: name }) },
});
// The lock between windows is a real file, which takes real time. The clock of
// these tests does not wait for that, and other tests can hold the lock.
fakeModule("./home-lock.ts", { withHomeLock: (change) => change() });
const { connectionController } =
  await import("../../src/connection/controller.ts");
const { manageAddresses } =
  await import("../../src/desktop/connections/addresses.ts");
const { Homes } = await import("../../src/desktop/homes.ts");
const { sessionWatch } = await import("../../src/desktop/session-watch.ts");
const { savedSignIn } = await import("../../src/desktop/sign-in.ts");

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const token = "refresh-token";

function setup(
  t: TestContext,
  neighbours: Parameters<typeof street>[1],
  saved: Partial<SavedHome> = {},
  others: Partial<SavedHome>[] = [],
  // The home this window had the last time.
  last?: string,
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // Node makes a fingerprint on another thread, and this clock does not wait
  // for that either.
  t.mock.method(
    crypto.subtle,
    "digest",
    async (_: string, data: Uint8Array) =>
      Uint8Array.from(hash("sha256", data, "buffer")).buffer,
  );
  const outdoors = street(t, neighbours);
  const secrets = secretStorage([
    {
      home: local,
      addresses: [local, outside],
      allowsHTTP: [local],
      clientId: "client",
      refreshToken: token,
      ...saved,
    },
    ...others.map((other) => ({
      clientId: "client",
      ...other,
    })),
  ]);
  const homes = new Homes(secrets);
  workspace.isTrusted = true;
  workspace.workspaceFolders = [
    { uri: { scheme: "file", toString: () => "file:///1" } },
  ];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };
  const titles: string[] = [];
  window.withProgress = async (
    { title }: { title: string },
    work: (progress: object, token: object) => Promise<void>,
  ) => {
    titles.push(title);
    return work({}, { onCancellationRequested: () => ({ dispose() {} }) });
  };
  // Somebody signs in, in the browser.
  let answered: Promise<void> | undefined;
  env.openExternal = async (login: string) => {
    const { searchParams } = new URL(login);
    const callback = new URL(searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "one");
    callback.searchParams.set("state", searchParams.get("state")!);
    answered = new Promise((resolve, reject) => {
      const signal = AbortSignal.timeout(10_000);
      get(callback, { agent: false, signal }, (response) =>
        response.on("end", resolve).on("error", reject).resume(),
      ).on("error", reject);
    });
    return true;
  };
  const versions: string[] = [];
  const hidden: string[] = [];
  const screen = dialogs(window);
  commands.ran.length = 0;

  const signIn = savedSignIn({
    homes,
    joined: () => ({}),
    probe: outdoors.probe,
    watchSaved: (home, refreshToken) =>
      sessionWatch(secrets, homes, home, refreshToken),
    forgetVersions: async (home) => void versions.push(home),
    hideVersions: async (home) => void hidden.push(home),
    open: async ({ home, address }) => outdoors.remote(home, address),
  });
  const sockets: ReturnType<typeof line>[] = [];
  const shown: { remote?: Remote; away?: Away }[] = [];
  const controller = connectionController(
    {
      extension: { packageJSON: { version: "1.2.3" } },
      extensionUri: {},
      subscriptions: [],
      globalState: fakeMemento(),
      workspaceState: { get: () => last, update() {} },
    } as unknown as ExtensionContext,
    {
      desktop: true,
      socket(url) {
        const socket = line(neighbours, url);
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      pick: async () => undefined,
      probe: outdoors.probe,
      place: signIn.place,
      signIn: signIn.signIn,
      refresh: signIn.renew,
      recognise: signIn.recognise,
      savedHomes: () => homes.list(),
      mayResume: signIn.mayResume,
    },
    undefined,
    (remote, away) => void shown.push({ remote, away }),
    {
      signInEnded: (home, certain) =>
        void (certain ? versions : hidden).push(home),
    },
  );
  controller.start();
  async function wait(ms: number) {
    for (let passed = 0; passed < ms; passed += 250) {
      t.mock.timers.tick(250);
      await flush();
    }
  }
  return {
    ...outdoors,
    ...screen,
    homes,
    secrets,
    disconnect: controller.disconnect,
    versions,
    hidden,
    titles,
    wait,
    // With a browser in it, which takes real time. The clock waits for its page,
    // or the time to sign in is over before it is there.
    async signInAgain(home: string) {
      const pending = controller.select({ home });
      let done = false;
      const end = () => (done = true);
      pending.then(end, end);
      await waitFor("the sign-in in the browser", async () => {
        await wait(250);
        await answered;
        return done;
      });
      return pending;
    },
    // The clock stands still, so give the attempt the time it needs.
    async select(home: string) {
      const pending = controller.select({ home });
      await wait(3000);
      return pending;
    },
    // Remove This Address, in Manage Saved Homes.
    async remove(address: Address) {
      const [choice] = await homes.choices();
      const steps = [{ address }];
      const removing = manageAddresses(
        {
          homes,
          ui: {
            pickAddress: async () => steps.pop(),
            pickAddressAction: async () => "remove",
            warn: (message: string) => void screen.told.push(message),
          },
          current: () => controller.session.current,
          connect: (home: Home) => controller.select(home),
          suggestions: () => [],
        } as unknown as ConnectionDeps,
        choice,
      );
      await wait(3000);
      return removing;
    },
    sockets,
    shown,
    current: () => controller.session.current,
    drop: () => sockets.at(-1)!.onclose!(),
  };
}

test("moving from home to outside is a connection that dropped and came back", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  const first = await h.select(local);
  assert.equal(first?.address, local);

  delete h.neighbours[local];
  commands.ran.length = 0;
  h.shown.length = 0;
  h.drop();
  assert.equal(h.current(), undefined);
  await h.wait(3000);

  // The same home for every draft, tab and folder, along another way.
  assert.equal(h.current()?.home, local);
  assert.equal(h.current()?.address, outside);
  assert.ok(h.shown.slice(0, -1).every(({ away }) => away?.home === local));
  assert.equal(h.shown.at(-1)?.remote, h.current());
  assert.deepEqual([h.asked, h.told], [[], []]);
  const moved = commands.ran.filter(
    ([name]: string[]) => name !== "setContext",
  );
  assert.deepEqual(moved, []);
});

const further = at("https://further.example/");

test("a home that refuses the addresses from outside is there at the local one", async (t) => {
  const home = house();
  home.tokens.add(token);
  home.refusesAt = [outside, further];
  const all = { [outside]: home, [further]: home, [local]: home };
  const h = setup(t, all, { addresses: [outside, further, local] });
  assert.equal((await h.select(local))?.address, local);
  assert.deepEqual([h.asked, h.told], [[], []]);

  // By itself as well, after a drop.
  h.drop();
  await h.wait(3000);
  assert.equal(h.current()?.address, local);
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("after a refusal, an address that hangs up is no reason to stop", async (t) => {
  const home = house();
  home.tokens.add(token);
  home.refusesAt = [outside];
  home.hangsUpAt = [further];
  const all = { [outside]: home, [further]: home, [local]: home };
  const h = setup(t, all, { addresses: [outside, further, local] });
  assert.equal((await h.select(local))?.address, local);

  // By itself as well, after a drop.
  h.drop();
  await h.wait(3000);
  assert.equal(h.current()?.address, local);
  assert.deepEqual([h.asked, h.told], [[], []]);

  // Nowhere left: the refusal is what to hear, once each time.
  home.hangsUpAt = [further, local];
  h.drop();
  await h.wait(3000);
  await h.select(local);
  assert.equal(h.current(), undefined);
  const said = [...h.asked.map(({ message }) => message), ...h.told];
  assert.equal(said.length, 2);
  for (const message of said)
    assert.match(message, /only accepts VS Code from its own network/);
});

test("a new sign-in at an address that is refused does not stay behind", async (t) => {
  // The saved sign-in ended, so each address asks for a new one.
  const home = house();
  home.refusesAt = [outside];
  const h = setup(
    t,
    { [outside]: home, [further]: home },
    { home: outside, addresses: [outside, further], allowsHTTP: undefined },
  );
  h.answers.push("Sign In Again", "Sign In Again");
  assert.equal((await h.signInAgain(outside))?.address, further);

  const [saved] = await h.homes.saved();
  assert.deepEqual([...home.tokens], [saved.refreshToken]);
});

test("away from a home that only takes its own network, the person hears why", async (t) => {
  const home = house();
  home.tokens.add(token);
  home.refusesAt = [outside];
  const h = setup(t, { [outside]: home, [local]: home });
  await h.select(local);
  delete h.neighbours[local];
  h.drop();
  await h.wait(3000);
  assert.equal(h.current(), undefined);

  await h.select(local);
  assert.equal(h.current(), undefined);
  const said = [...h.asked.map(({ message }) => message), ...h.told];
  assert.equal(said.length, 2);
  for (const message of said)
    assert.match(message, /only accepts VS Code from its own network/);
});

test("a home with several addresses comes back after nobody answered anywhere", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  await h.select(local);

  delete h.neighbours[local];
  delete h.neighbours[outside];
  h.drop();
  await h.wait(20_000);
  assert.equal(h.shown.at(-1)?.away?.state, "reconnecting");

  h.neighbours[local] = home;
  h.neighbours[outside] = home;
  await h.wait(40_000);
  assert.equal(h.current()?.address, local);
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("coming home changes nothing until the connection drops", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [outside]: home });
  assert.equal((await h.select(local))?.address, outside);

  h.neighbours[local] = home;
  h.looked.length = 0;
  await h.wait(120_000);
  assert.deepEqual(h.looked, []);
  assert.equal(h.current()?.address, outside);

  h.drop();
  await h.wait(3000);
  assert.equal(h.current()?.address, local);
});

test("a copy that answers while somebody is away gets nothing, and is told once", async (t) => {
  const home = house();
  home.tokens.add(token);
  const copy = house();
  copy.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  await h.select(local);

  delete h.neighbours[local];
  h.neighbours[outside] = copy;
  h.drop();
  await h.wait(10_000);
  assert.equal(h.current(), undefined);
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].message, /does not remember your last connection/);
  assert.equal(h.shown.at(-1)?.away?.state, "stopped");
  assert.ok(h.shown.every(({ remote }) => !remote || remote.address === local));
});

test("a stranger on the way is told once after a minute, and never signed in to", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [local]: home }, { addresses: undefined });
  await h.select(local);

  h.neighbours[local] = impostor;
  h.arrived.length = 0;
  h.drop();
  await h.wait(30_000);
  assert.equal(h.asked.length, 0);
  await h.wait(120_000);
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].message, /could not prove that it is your home/);
  assert.equal(h.got(local, token), false);

  // The home is back, and needs nobody for that.
  h.neighbours[local] = home;
  await h.wait(120_000);
  assert.equal(h.current()?.address, local);
});

test("removing an address while a question is open goes on with the rest", async (t) => {
  const home = house();
  home.tokens.add(token);
  const other = house({ id: "2".repeat(32) });
  other.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  await h.select(local);
  h.neighbours[local] = other;

  h.answers.push("Remove This Address");
  assert.equal((await h.select(local))?.address, outside);
  assert.deepEqual((await h.homes.get(local))?.addresses, [outside]);
  assert.equal(h.current()?.home, local);
});

test("removing the address in use goes on through another one of the same home", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  await h.select(local);
  await h.remove(local);
  assert.equal(h.current()?.address, outside);
  assert.deepEqual((await h.homes.get(local))?.addresses, [outside]);
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("removing the address in use in another window moves this one as well", async (t) => {
  const home = house();
  home.tokens.add(token);
  // Plain HTTP was fine for once, and is nothing to come back with.
  const h = setup(
    t,
    { [local]: home },
    { addresses: [local], allowsHTTP: undefined },
  );
  h.answers.push("Connect");
  assert.equal((await h.select(local))?.address, local);
  h.asked.length = h.shown.length = commands.ran.length = 0;

  h.neighbours[outside] = home;
  await h.homes.addAddress(local, token, outside);
  await h.homes.removeAddress(local, token, local);
  await h.wait(3000);
  assert.equal(h.current()?.home, local);
  assert.equal(h.current()?.address, outside);
  // Never without the home in between, so what is open stays.
  assert.ok(h.shown.slice(0, -1).every(({ away }) => away?.home === local));
  assert.deepEqual([h.asked, h.told], [[], []]);
  const ran = commands.ran.filter(([name]: string[]) => name !== "setContext");
  assert.deepEqual(ran, []);
});

test("a window waits for its home when the address that is left does not answer", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(t, { [local]: home });
  await h.select(local);
  await h.homes.removeAddress(local, token, local);
  await h.wait(3000);
  assert.equal(h.current(), undefined);
  assert.equal(h.shown.at(-1)?.away?.state, "reconnecting");

  h.neighbours[outside] = home;
  await h.wait(30_000);
  assert.equal(h.current()?.address, outside);
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("a window never moves to a copy by itself when its address is removed elsewhere", async (t) => {
  const home = house();
  home.tokens.add(token);
  const copy = house();
  copy.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: copy });
  await h.select(local);
  const { told } = (await h.homes.get(local))!;

  await h.homes.removeAddress(local, token, local);
  await h.wait(5000);
  assert.equal(h.current(), undefined);
  assert.equal(h.shown.at(-1)?.away?.state, "stopped");
  assert.match(h.asked[0].message, /does not remember your last connection/);
  assert.deepEqual((await h.homes.get(local))?.told, told);

  // Somebody who asks for it decides. There is no other address to go on with.
  assert.equal(await h.select(local), undefined);
  assert.deepEqual(h.asked.at(-1)?.buttons, ["Connect"]);
  h.answers.push("Connect");
  assert.equal((await h.select(local))?.address, outside);
  assert.equal((await h.homes.get(local))?.told?.start, copy.start);
});

for (const key of [local, outside])
  test(`a window with only plain HTTP left keeps ${key} on the screen, and says why it waits`, async (t) => {
    const home = house();
    home.tokens.add(token);
    const h = setup(
      t,
      { [outside]: home },
      { home: key, addresses: [outside, local], allowsHTTP: undefined },
    );
    assert.equal((await h.select(key))?.address, outside);
    h.neighbours[local] = home;
    h.arrived.length = h.shown.length = 0;

    await h.homes.removeAddress(key, token, outside);
    await h.wait(5000);
    assert.equal(h.shown.at(-1)?.away?.state, "stopped");
    assert.ok(h.shown.every(({ away }) => away?.home === key));
    assert.deepEqual(h.arrived, []);
    assert.equal(h.asked.length, 1);
    assert.match(
      h.asked[0].message,
      /asks before it connects to .* over unencrypted HTTP/,
    );
    assert.deepEqual(h.asked[0].buttons, ["Reconnect"]);

    h.answers.push("Connect");
    assert.equal((await h.select(key))?.address, local);
  });

test("a window that starts says nothing about a home that waits for the person", async (t) => {
  const home = house();
  home.tokens.add(token);
  const h = setup(
    t,
    { [local]: home },
    { home: outside, addresses: [local], allowsHTTP: undefined },
    [],
    outside,
  );
  await h.wait(5000);
  assert.equal(h.current(), undefined);
  assert.deepEqual([h.asked, h.told, h.arrived], [[], [], []]);
});

test("an address that is removed while a question is open is the reason to stop", async (t) => {
  const home = house();
  home.tokens.add(token);
  const copy = house();
  copy.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: home });
  await h.select(local);
  const { told } = (await h.homes.get(local))!;
  delete h.neighbours[local];
  h.neighbours[outside] = copy;
  h.drop();

  const ask = window.showWarningMessage;
  window.showWarningMessage = async (...question: unknown[]) => {
    await h.homes.removeAddress(local, token, outside);
    return ask(...question);
  };
  h.answers.push("Connect");
  assert.equal(await h.select(local), undefined);
  assert.equal(h.told.length, 1);
  assert.match(h.told[0], /The saved session for .* changed/);
  // What was there says nothing about the home.
  assert.deepEqual((await h.homes.get(local))?.told, told);

  // By itself, this window still goes on trying.
  h.neighbours[local] = home;
  await h.wait(10_000);
  assert.equal(h.current()?.address, local);
});

test("an address that was removed while Spook was set up is not used", async (t) => {
  const home = house({ spook: false });
  home.tokens.add(token);
  const h = setup(t, { [outside]: home });
  const ask = window.showInformationMessage;
  window.showInformationMessage = async (...question: unknown[]) => {
    await h.homes.removeAddress(local, token, outside);
    home.spook = true;
    return ask(...question);
  };
  h.answers.push("Retry Connection");
  assert.equal(await h.select(local), undefined);
  assert.match(h.asked[0].message, /Spook isn’t running/);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.told.length, 1);
  assert.match(h.told[0], /The saved session for .* changed/);
});

test("removing the address in use never moves this window to a copy by itself", async (t) => {
  const home = house();
  home.tokens.add(token);
  const copy = house();
  copy.tokens.add(token);
  const h = setup(t, { [local]: home, [outside]: copy });
  await h.select(local);

  await h.remove(local);
  assert.match(h.asked[0].message, /does not remember your last connection/);
  assert.equal(h.current()?.address, local);
  assert.deepEqual((await h.homes.get(local))?.addresses, [local, outside]);
  assert.match(h.told[0], /does not answer at another address now/);

  // Letting go of the copy leaves only the address that was to go.
  h.answers.push("Remove This Address");
  await h.remove(local);
  assert.equal(h.current()?.address, local);
  assert.deepEqual((await h.homes.get(local))?.addresses, [local]);
});

const first = "1".repeat(32);
const second = "2".repeat(32);
// What this device knows of a home it connected to before.
const known = async (id: string, address: string) => ({
  told: {
    id,
    who: await fingerprint(id, user),
    start: "3".repeat(32),
    address: at(address),
  },
});

for (const [address, how] of [
  [local, "cannot prove itself"],
  [outside, "refuses the sign-in"],
] as const)
  test(`another home where one was gets a place of its own when it ${how}`, async (t) => {
    const other = house({ id: second });
    const h = setup(
      t,
      { [address]: other },
      {
        home: address,
        addresses: undefined,
        allowsHTTP: [address],
        name: "Canal House",
        chosenName: "Cabin",
        ...(await known(first, address)),
      },
    );
    knowSavedHomes(await h.homes.list());
    t.after(() => knowSavedHomes([]));
    h.answers.push("Sign In Again");
    const remote = await h.signInAgain(address);

    const [fresh, old] = await h.homes.saved();
    assert.match(fresh.home, /\.invalid\/$/);
    assert.equal(remote?.home, fresh.home);
    assert.deepEqual(fresh.addresses, [address]);
    assert.equal(fresh.told?.id, second);
    assert.equal(fresh.chosenName, undefined);
    // The sign-in of the browser is the one that is saved, and still works.
    assert.deepEqual([...other.tokens], [fresh.refreshToken]);

    // The old home has everything, and no address.
    assert.equal(old.home, address);
    assert.deepEqual(old.addresses, []);
    assert.deepEqual([old.refreshToken, old.chosenName], [token, "Cabin"]);
    assert.equal(old.told?.id, first);
    assert.deepEqual(h.versions, []);
    const told = h.asked.at(-1)!;
    assert.match(told.message, /Cabin has no address any more/);
    assert.match(told.message, /When it moved.*When you set it up again/);
    assert.deepEqual(told.buttons, ["Manage Homes…"]);

    // Asking for it says so, and does not end up at the other one.
    h.arrived.length = 0;
    await h.select(address);
    assert.match(h.told.at(-1)!, /has no address any more. Add one/);
    assert.deepEqual(h.arrived, []);
    // It moved. With its new address it is the home it was.
    const moved = "https://moved.example/";
    const home = house({ id: first });
    home.tokens.add(token);
    home.starts.push("3".repeat(32));
    h.neighbours[moved] = home;
    await h.homes.addAddress(address, token, at(moved));
    assert.equal((await h.select(address))?.address, moved);
  });

for (const address of [local, outside])
  test(`another home that takes the sign-in at ${address} gets a place of its own after signing in`, async (t) => {
    const home = house({ id: first });
    home.tokens.add(token);
    const other = house({ id: second });
    other.tokens.add(token);
    const h = setup(
      t,
      { [address]: home },
      {
        home: address,
        addresses: undefined,
        allowsHTTP: [address],
        ...(await known(first, address)),
      },
    );
    await h.select(address);

    h.neighbours[address] = other;
    h.drop();
    await h.wait(5000);
    assert.equal(h.current(), undefined);
    assert.match(h.asked[0].message, /is the address of another home now/);
    assert.deepEqual(h.asked[0].buttons, ["Reconnect"]);

    // What was allowed over plain HTTP was for the old home.
    h.answers.push("Sign In Again", "Connect");
    const remote = await h.signInAgain(address);
    const [fresh, old] = await h.homes.saved();
    assert.equal(remote?.home, fresh.home);
    assert.notEqual(fresh.home, address);
    // One time in the browser, and no session that nobody knows of.
    assert.equal(h.titles.length, 1);
    assert.deepEqual([...other.tokens], [token, fresh.refreshToken]);
    assert.deepEqual([fresh.told?.id, fresh.addresses], [second, [address]]);
    assert.notEqual(fresh.refreshToken, token);
    assert.equal(fresh.allowsHTTP, undefined);
    assert.deepEqual([old.home, old.told?.id], [address, first]);
    assert.deepEqual([old.refreshToken, old.addresses], [token, []]);
    assert.deepEqual([h.versions, h.hidden], [[], []]);
  });

test("another home that takes the sign-in can be one that is here already", async (t) => {
  const third = "https://third.example/";
  const other = house({ id: second });
  other.tokens.add(token).add("other-token");
  // It remembers the last connection to itself, and not the one to the old home.
  const { told } = await known(second, third);
  told.start = "4".repeat(32);
  other.starts.push(told.start);
  const h = setup(
    t,
    { [outside]: other, [third]: other },
    { home: outside, addresses: undefined, ...(await known(first, outside)) },
    [
      {
        home: third,
        refreshToken: "other-token",
        told,
      },
    ],
  );
  h.answers.push("Sign In Again", "Use One Home");
  const remote = await h.signInAgain(outside);
  assert.deepEqual([remote?.home, remote?.address], [third, outside]);
  await h.wait(250);
  assert.equal(h.titles.length, 1);
  assert.deepEqual([...other.tokens], [token, "other-token"]);
});

for (const addresses of [undefined, [local, outside]])
  test(`a home that got a new ID just comes back, with ${addresses ? "two addresses" : "one address"}`, async (t) => {
    const home = house({ id: first });
    home.tokens.add(token);
    const h = setup(t, { [local]: home }, { addresses });
    await h.select(local);
    const before = (await h.homes.get(local))!;
    assert.equal(before.told?.id, first);

    // The repair in Home Assistant for two homes with one ID restarts it.
    home.id = second;
    home.restart();
    h.shown.length = 0;
    h.drop();
    await h.wait(3000);
    assert.equal(h.current()?.home, local);
    assert.ok(h.shown.slice(0, -1).every(({ away }) => away?.home === local));

    // Only what the home says about itself is another one.
    const saved = await h.homes.saved();
    assert.deepEqual(saved, [{ ...before, told: saved[0].told }]);
    assert.deepEqual(
      [saved[0].told?.id, saved[0].told?.start],
      [second, home.start],
    );

    // Its old ID is of another home from now on.
    home.restart();
    h.drop();
    await h.wait(3000);
    assert.equal(h.current()?.home, local);
    assert.deepEqual([h.asked, h.told], [[], []]);
    assert.deepEqual([h.versions, h.hidden], [[], []]);
    const old = house({ id: first });
    old.tokens.add(token);
    h.neighbours[local] = old;
    h.drop();
    await h.wait(10_000);
    assert.equal(h.current(), undefined);
    assert.match(h.asked[0].message, /is the address of another home now/);
  });

test("a home that ended the sign-in itself stays one home, without its history", async (t) => {
  const home = house({ id: first });
  const h = setup(
    t,
    { [outside]: home },
    { home: outside, addresses: undefined, ...(await known(first, outside)) },
  );
  assert.equal((await h.signInAgain(outside))?.home, outside);
  assert.match(
    h.titles.at(-1)!,
    /^Sign in to https:\/\/home\.example\/ .*another address, do not sign in/,
  );
  const [saved, ...rest] = await h.homes.saved();
  assert.deepEqual(rest, []);
  assert.equal(saved.home, outside);
  assert.notEqual(saved.refreshToken, token);
  assert.deepEqual(h.versions, [outside]);
});

test("a home that took over the address while this was away gets nothing of it", async (t) => {
  const home = house({ id: first });
  home.tokens.add(token);
  const h = setup(
    t,
    { [outside]: home },
    { home: outside, addresses: undefined, ...(await known(first, outside)) },
  );
  assert.equal((await h.select(outside))?.home, outside);

  // The router gave the address to another one, and nobody is there to see it.
  h.neighbours[outside] = house({ id: second });
  h.drop();
  await h.wait(5000);
  assert.equal(h.current(), undefined);
  assert.deepEqual([h.versions, h.hidden], [[], [outside]]);

  // Signing in tells them apart. The old one keeps what it had.
  const remote = await h.signInAgain(outside);
  assert.notEqual(remote?.home, outside);
  assert.equal((await h.homes.saved()).length, 2);
  assert.deepEqual(h.versions, []);
});

for (const fails of [false, true])
  test(`cancelling while the home that took over an address is saved ${fails ? "and that fails, revokes" : "keeps"} its sign-in`, async (t) => {
    // Every read and write of the keychain is a moment to cancel at.
    let last = false;
    for (let moment = 1; !last; moment++)
      await t.test(`at moment ${moment}`, async (t) => {
        const home = house({ id: second });
        const h = setup(
          t,
          { [outside]: home },
          {
            home: outside,
            addresses: undefined,
            ...(await known(first, outside)),
          },
        );
        const { get, store } = h.secrets;
        let moments = 0;
        const next = async () => {
          if (++moments !== moment) return;
          void h.disconnect();
          await flush();
        };
        h.secrets.get = async (key) => {
          await next();
          return get(key);
        };
        h.secrets.store = async (key, value) => {
          await next();
          if (fails) throw new Error("The keychain is locked");
          await store(key, value);
          await next();
        };

        await h.signInAgain(outside);
        await h.wait(3000);
        last = moments < moment;
        const here = (await h.homes.saved()).map((saved) => saved.refreshToken);
        assert.deepEqual(
          [...home.tokens],
          here.filter((saved) => saved !== token),
        );
        if (last) assert.equal(here.length, fails ? 1 : 2);
      });
  });

test("a home that took over the address can be one that is here already", async (t) => {
  const third = "https://third.example/";
  const other = house({ id: second });
  other.tokens.add("other-token");
  other.starts.push("3".repeat(32));
  const h = setup(
    t,
    { [outside]: other, [third]: other },
    { home: outside, addresses: undefined, ...(await known(first, outside)) },
    [
      {
        home: third,
        refreshToken: "other-token",
        ...(await known(second, third)),
      },
    ],
  );
  h.answers.push("Use One Home");
  const remote = await h.signInAgain(outside);
  assert.deepEqual([remote?.home, remote?.address], [third, outside]);
  assert.deepEqual((await h.homes.get(third))?.addresses, [third, outside]);
  assert.deepEqual((await h.homes.get(outside))?.addresses, []);
  await h.wait(250);
  // Its own sign-in works at both, so the new one is not kept.
  assert.deepEqual([...other.tokens], ["other-token"]);
});
