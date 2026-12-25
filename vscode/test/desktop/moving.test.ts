import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { get } from "node:http";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type { Away } from "../../src/connection/away.ts";
import type { Address, Home } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";
import { waitFor } from "../wait-for.ts";
import { fingerprint } from "../../src/connection/account.ts";
import { knowSavedHomes } from "../../src/connection/home-name.ts";
import type { ConnectionDeps } from "../../src/desktop/connections/manage.ts";
import type { Saved } from "../../src/desktop/homes.ts";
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
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { ran: [], registerCommand() {}, executeCommand(...args) { commands.ran.push(args); } };
  export const env = {}, window = { onDidChangeWindowState() {} }, workspace = {};
  export const FileSystemError = {};
  export const FileType = { File: 1 }, ProgressLocation = { Notification: 15 };
  export const Uri = { parse: value => value, joinPath: (uri, name) => ({ path: name }) };
  export const withHomeLock = change => change();
`);
const { commands, env, workspace, window } = await import(api);
// The lock between windows is a real file, which takes real time. The clock of
// these tests does not wait for that, and other tests can hold the lock.
const hooks = registerHooks({
  resolve: (name, context, next) =>
    ["vscode", "./home-lock.ts"].includes(name)
      ? { shortCircuit: true, url: api }
      : next(name, context),
});
const { connectionController } =
  await import("../../src/connection/controller.ts");
const { manageAddresses } =
  await import("../../src/desktop/connections/addresses.ts");
const { Homes } = await import("../../src/desktop/homes.ts");
const { savedSignIn } = await import("../../src/desktop/sign-in.ts");
hooks.deregister();

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const token = "refresh-token";

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};

function setup(
  t: TestContext,
  neighbours: Parameters<typeof street>[1],
  saved: Partial<Saved> = {},
  others: Partial<Saved>[] = [],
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
  const homes = new Homes(
    secretStorage([
      {
        home: local,
        addresses: [local, outside],
        allowsHTTP: [local],
        clientId: "client",
        refreshToken: token,
        proves: true,
        ...saved,
      },
      ...others.map((other) => ({
        clientId: "client",
        proves: true,
        ...other,
      })),
    ]),
  );
  workspace.isTrusted = true;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };
  window.withProgress = async (
    _: object,
    work: (progress: object, token: object) => Promise<void>,
  ) => work({}, { onCancellationRequested: () => ({ dispose() {} }) });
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
    watchSaved: () => async () => ({ dispose() {} }),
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
      workspaceState: { get: () => undefined, update() {} },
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
      mayResume: signIn.mayResume,
    },
    undefined,
    (remote, away) => void shown.push({ remote, away }),
    undefined,
    (home, certain) => void (certain ? versions : hidden).push(home),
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
    versions,
    hidden,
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
    h.neighbours[moved] = home;
    await h.homes.addAddress(address, token, at(moved));
    assert.equal((await h.select(address))?.address, moved);
  });

test("a home that ended the sign-in itself stays one home, without its history", async (t) => {
  const home = house({ id: first });
  const h = setup(
    t,
    { [outside]: home },
    { home: outside, addresses: undefined, ...(await known(first, outside)) },
  );
  assert.equal((await h.signInAgain(outside))?.home, outside);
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
