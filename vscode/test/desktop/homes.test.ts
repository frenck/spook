import "./own-lock.ts";

import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../src/connection/home.ts";
import { allowsHTTP, Homes, sessionKey } from "../../src/desktop/homes.ts";
import { passAt, passOptions } from "../../src/desktop/pass.ts";
import { fakeSecrets } from "../storage.ts";

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return { values, ...fakeSecrets(values) };
}

const kitchen = { clientId: "client", refreshToken: "kitchen-token" };
const garage = { clientId: "client", refreshToken: "garage-token" };

test("rename keeps the session and its place", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  await homes.update("https://garage.example/", { ...garage, name: "Garage" });
  await homes.update("https://kitchen.example/", kitchen);

  assert.equal(
    await homes.rename(
      "https://garage.example/",
      " Workshop ",
      garage.refreshToken,
    ),
    true,
  );
  assert.deepEqual(await homes.list(), [
    {
      home: "https://kitchen.example/",
      name: undefined,
      chosenName: undefined,
      addresses: ["https://kitchen.example/"],
    },
    {
      home: "https://garage.example/",
      name: "Garage",
      chosenName: "Workshop",
      addresses: ["https://garage.example/"],
    },
  ]);
  assert.equal(
    (await homes.get("https://garage.example/"))?.refreshToken,
    "garage-token",
  );

  assert.equal(
    await homes.rename("https://garage.example/", "", garage.refreshToken),
    true,
  );
  const garageHome = await homes.get("https://garage.example/");
  assert.equal(garageHome?.name, "Garage");
  assert.equal(garageHome?.chosenName, undefined);
  assert.equal(
    await homes.rename("https://missing.example/", "Nope", garage.refreshToken),
    false,
  );
});

test("forget removes one session and leaves drafts alone", async () => {
  const secrets = storage({ "spook.draft.abc": "{}" });
  const homes = new Homes(secrets);
  await homes.update("https://garage.example/", garage);
  await homes.update("https://kitchen.example/", kitchen);

  const forgotten = await homes.forget(
    "https://kitchen.example/",
    kitchen.refreshToken,
  );
  assert.equal(forgotten?.refreshToken, "kitchen-token");
  assert.deepEqual(
    (await homes.list()).map((entry) => entry.home),
    ["https://garage.example/"],
  );
  assert.equal(
    await homes.forget("https://kitchen.example/", kitchen.refreshToken),
    undefined,
  );

  await homes.forget("https://garage.example/", garage.refreshToken);
  assert.equal(secrets.values.has("spook.session"), false);
  assert.equal(secrets.values.get("spook.draft.abc"), "{}");
});

test("concurrent changes to different homes keep all updates in order", async () => {
  const secrets = storage();
  const first = new Homes(secrets);
  const second = new Homes(secrets);
  const a = "https://kitchen.example/";
  const b = "https://garage.example/";
  await Promise.all([
    first.update(a, kitchen),
    second.update(b, garage),
    first.rename(a, "Kitchen", kitchen.refreshToken),
    second.forget(b, garage.refreshToken),
  ]);
  assert.deepEqual(await first.list(), [
    { home: a, name: undefined, chosenName: "Kitchen", addresses: [a] },
  ]);
});

test("the plain HTTP choice lives and dies with the sign-in", async () => {
  const homes = new Homes(storage());
  const home = "http://homeassistant.local:8123/" as Address;
  await homes.update(home, kitchen);
  await homes.allowHTTP(home, "another-token", home);
  assert.equal((await homes.get(home))?.allowsHTTP, undefined);
  await homes.allowHTTP(home, kitchen.refreshToken, home);
  await homes.rename(home, "Kitchen", kitchen.refreshToken);
  assert.deepEqual((await homes.get(home))?.allowsHTTP, [home]);
  // Pickers only need to know what a home is called.
  assert.deepEqual(await homes.list(), [
    { home, name: undefined, chosenName: "Kitchen", addresses: [home] },
  ]);

  await homes.forget(home, kitchen.refreshToken);
  await homes.update(home, kitchen);
  assert.equal((await homes.get(home))?.allowsHTTP, undefined);
});

test("an old yes for a whole home is not one for its address", async () => {
  const home = "http://homeassistant.local:8123/" as Address;
  const saved = [{ home, ...kitchen, allowsHTTP: true }];
  const homes = new Homes(storage({ [sessionKey]: JSON.stringify(saved) }));
  const entry = await homes.get(home);
  assert.ok(entry);
  assert.equal(allowsHTTP(entry, home), false);
});

test("a damaged home keeps the sign-in that is still to be revoked", async () => {
  const home = "https://kitchen.example/";
  const joining = [{ home: "https://garage.example/", ...garage }];
  const homes = new Homes(
    storage({ [sessionKey]: JSON.stringify([{ home, joining }]) }),
  );
  await homes.update("https://attic.example/", kitchen);
  assert.deepEqual((await homes.get(home))?.joining, joining);
});

test("conditional forget checks the token after a queued replacement", async () => {
  const homes = new Homes(storage());
  const home = "https://kitchen.example/";
  await homes.update(home, kitchen);
  const replacement = { ...kitchen, refreshToken: "new" };
  const [, forgotten] = await Promise.all([
    homes.update(home, replacement),
    homes.forget(home, kitchen.refreshToken),
  ]);
  assert.equal(forgotten, undefined);
  assert.equal((await homes.get(home))?.refreshToken, "new");
  assert.equal((await homes.forget(home, "new"))?.refreshToken, "new");
});

test("failed storage writes surface to the caller without blocking later changes", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  const store = secrets.store;
  secrets.store = async () => {
    throw new Error("offline");
  };
  const home = "https://kitchen.example/";
  await assert.rejects(homes.update(home, kitchen), /offline/);
  secrets.store = store;
  await homes.update(home, kitchen);
  assert.equal((await homes.get(home))?.refreshToken, kitchen.refreshToken);
});

test("picker choices use one read and track the chosen session independently of names and order", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  const a = "https://kitchen.example/";
  const b = "https://garage.example/";
  await homes.update(a, kitchen);
  await homes.update(b, garage);
  let reads = 0;
  const get = secrets.get;
  secrets.get = async (key) => {
    reads++;
    return get(key);
  };
  const [first, second] = await homes.choices();
  assert.equal(reads, 1);
  assert.deepEqual(first.entry, {
    home: b,
    name: undefined,
    chosenName: undefined,
    addresses: [b],
  });
  assert.deepEqual(second.entry, {
    home: a,
    name: undefined,
    chosenName: undefined,
    addresses: [a],
  });
  await homes.rename(b, "Workshop", garage.refreshToken);
  await homes.update(a, { ...kitchen, refreshToken: "new" });
  assert.equal((await first.current())?.chosenName, "Workshop");
  assert.equal(await second.current(), undefined);
  assert.equal(await second.rename("Stale"), false);
  assert.equal((await homes.get(a))?.chosenName, undefined);
});

test("the name of the home itself is kept next to the chosen one", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  const home = "https://kitchen.example/";
  await homes.update(home, kitchen);
  await homes.rename(home, "Cabin", kitchen.refreshToken);
  await homes.learn(home, "Old login", "another-token");
  assert.equal((await homes.get(home))?.name, undefined);

  await homes.learn(home, "Kitchen\n", kitchen.refreshToken);
  let saved = await homes.get(home);
  assert.deepEqual([saved?.name, saved?.chosenName], ["Kitchen", "Cabin"]);

  // Other windows read the list again for every write, so nothing new is none.
  secrets.store = async () => assert.fail("unexpected write");
  await homes.learn(home, "Kitchen", kitchen.refreshToken);
  await homes.learn(home, undefined, kitchen.refreshToken);
  saved = await homes.get(home);
  assert.equal(saved?.name, "Kitchen");
});

test("sharing a name is told once for each home", async () => {
  const homes = new Homes(storage());
  const [a, b, c] = ["a", "b", "c"].map((name) => `https://${name}.example/`);
  await homes.update(a, kitchen);
  assert.equal(await homes.tellSharedName(b, [a]), false);

  await homes.update(b, garage);
  assert.equal(await homes.tellSharedName(b, [a]), true);
  assert.equal(await homes.tellSharedName(b, [a]), false);
  assert.equal(await homes.tellSharedName(a, [b]), false);

  await homes.update(c, garage);
  assert.equal(await homes.tellSharedName(c, [a, b]), true);
});

test("different storage wrappers preserve a legacy login and both additions", async () => {
  const legacy = { ...garage, home: "https://original.example/" };
  const secrets = storage({ "spook.session": JSON.stringify(legacy) });
  const first = new Homes({ ...secrets });
  const second = new Homes({ ...secrets });
  await Promise.all([
    first.update("https://kitchen.example/", kitchen),
    second.update("https://garage.example/", garage),
  ]);
  assert.equal((await first.list()).length, 3);
  assert.deepEqual(await second.get(legacy.home), legacy);
});

test("separate extension hosts serialize credential updates", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { mkdtemp, readFile, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "spook-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "sessions");
  await writeFile(file, "[]");
  const module = new URL("../../src/desktop/homes.ts", import.meta.url);
  const script = `
    import {Homes} from ${JSON.stringify(module.href)};
    import {readFile,writeFile} from "node:fs/promises";
    import {setTimeout} from "node:timers/promises";
    const [file,home] = process.argv.slice(1);
    const homes = new Homes({
      get: () => readFile(file,"utf8"),
      async store(_,value) {
        if (home === "crash") process.exit(0);
        await setTimeout(100);
        await writeFile(file,value);
      },
    });
    await homes.update(home,{clientId:"client",refreshToken:home});
  `;
  const addresses = ["https://garage.example/", "https://kitchen.example/"];
  const run = (home: string) =>
    promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", script, file, home],
      {
        env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
      },
    );
  // An interrupted write leaves a lock whose owner is no longer alive.
  await run("crash");
  await Promise.all(addresses.map(run));
  const sessions = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(
    sessions.map((s: { home: string }) => s.home).sort(),
    addresses,
  );
});

const near = "http://homeassistant.local:8123/" as Address;
const far = "https://home.example/" as Address;
const third = "https://third.example/" as Address;

test("an address that goes takes what was allowed there along", async () => {
  const homes = new Homes(storage());
  const token = kitchen.refreshToken;
  await homes.update(near, { ...kitchen, addresses: [near, far] });
  await homes.allowHTTP(near, token, near);
  assert.equal(await homes.removeAddress(near, "another", near), false);
  assert.equal(await homes.removeAddress(near, token, near), true);
  // There is always one left.
  assert.equal(await homes.removeAddress(near, token, far), false);
  const saved = await homes.get(near);
  assert.deepEqual([saved?.addresses, saved?.allowsHTTP], [[far], undefined]);

  await homes.addAddress(near, token, near);
  const back = await homes.get(near);
  assert.deepEqual(
    [back?.addresses, back?.allowsHTTP],
    [[far, near], undefined],
  );
  // It is new here again, so it has to prove itself.
  assert.deepEqual(back?.unproven, [near]);
  await homes.proved(near, token, near);
  assert.equal((await homes.get(near))?.unproven, undefined);
});

test("two windows that change the addresses both get what they changed", async () => {
  const [token, shared] = [kitchen.refreshToken, storage()];
  const [here, there] = [new Homes(shared), new Homes(shared)];
  await here.update(near, { ...kitchen, addresses: [near, far] });
  await Promise.all([
    here.addAddress(near, token, third),
    there.removeAddress(near, token, far),
    here.moveAddress(near, token, near, 1),
  ]);
  assert.deepEqual((await here.get(near))?.addresses, [third, near]);

  // An address that went in the meantime does not come back by moving it.
  assert.equal(await there.moveAddress(near, token, far, -1), true);
  assert.deepEqual((await here.get(near))?.addresses, [third, near]);
});

test("a new sign-in keeps what changed while somebody was in the browser", async () => {
  const homes = new Homes(storage());
  await homes.update(near, { ...kitchen, addresses: [near, far] });
  await homes.addAddress(near, kitchen.refreshToken, third);
  await homes.rename(near, "Cabin", kitchen.refreshToken);
  await homes.update(near, { ...garage, name: "Home" }, far);
  const saved = await homes.get(near);
  assert.deepEqual(saved, {
    ...kitchen,
    ...garage,
    home: near,
    name: "Home",
    chosenName: "Cabin",
    addresses: [near, far, third],
    unproven: [third],
  });
});

test("an address is of one home, also when two windows add it", async () => {
  const homes = new Homes(storage());
  await homes.update(near, kitchen);
  await homes.update(far, garage);
  assert.equal(await homes.addAddress(near, kitchen.refreshToken, third), true);
  assert.equal(await homes.addAddress(far, garage.refreshToken, third), false);
  assert.equal((await homes.get(far))?.addresses, undefined);
});

test("a new home never gets an address that another one took in the meantime", async () => {
  const homes = new Homes(storage());
  await homes.update(near, kitchen);
  // Somebody is in the browser for a new home, and adds its address here.
  await homes.addAddress(near, kitchen.refreshToken, far);
  await assert.rejects(homes.update(far, garage));
  const list = await homes.list();
  assert.deepEqual(
    list.map(({ home, addresses }) => [home, addresses]),
    [[near, [near, far]]],
  );
});

const inside = "https://kitchen.lan/" as Address;
const outside = "https://kitchen.example/" as Address;
const certificate = { file: "a", password: "b", expires: 1 };
const headers = { "X-Example": "secret" };

test("what gets past something in front lives and dies with its address", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  const { refreshToken } = kitchen;
  await homes.update(inside, kitchen);
  await homes.addAddress(inside, refreshToken, outside, { proven: true });
  await homes.changePass(outside, () => ({ certificate }));
  await homes.changePass(outside, (pass) => ({ ...pass, headers }));
  assert.deepEqual(passAt(outside), { certificate, headers });
  assert.deepEqual(passAt(inside), {});
  const written = secrets.values.get(sessionKey)!;

  // Nothing of it is in what the rest of Spook gets to see.
  assert.doesNotMatch(JSON.stringify(await homes.list()), /secret|X-Example/);

  await homes.changePass(outside, () => ({ headers: {} }));
  assert.doesNotMatch(secrets.values.get(sessionKey)!, /passes/);

  // Another window put it back.
  secrets.values.set(sessionKey, written);
  await homes.list();
  assert.deepEqual(passAt(outside), { certificate, headers });
  await homes.removeAddress(inside, refreshToken, outside);
  assert.deepEqual(passAt(outside), {});
  assert.doesNotMatch(secrets.values.get(sessionKey)!, /secret/);

  secrets.values.set(sessionKey, written);
  await homes.forget(inside, refreshToken);
  assert.deepEqual(passAt(outside), {});
});

test("what a first connection needed is saved with the home", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  await homes.changePass(outside, () => ({ headers }));
  assert.deepEqual(passAt(outside), { headers });
  assert.equal(secrets.values.size, 0);

  await homes.update(outside, kitchen);
  assert.deepEqual((await homes.get(outside))?.passes, {
    [outside]: { headers },
  });
  // Without a home there is nothing left of it, in this window either.
  await homes.forget(outside, kitchen.refreshToken);
  assert.deepEqual(passAt(outside), {});

  await homes.update(inside, kitchen);
  await homes.changePass(outside, () => ({ certificate }));
  await homes.addAddress(inside, kitchen.refreshToken, outside);
  assert.deepEqual((await homes.get(inside))?.passes, {
    [outside]: { certificate },
  });
  await homes.forget(inside, kitchen.refreshToken);
});

// An older version removes an address, and knows nothing of what is kept for it.
test("what stayed behind is not sent, and goes with the next change", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  const left = { ...kitchen, passes: { [outside]: { headers } } };
  await homes.update(inside, kitchen);
  await homes.update(outside, garage);
  const [second, first] = await homes.saved();
  Object.assign(first, left);
  secrets.values.set(sessionKey, JSON.stringify([first, second]));

  await homes.list();
  assert.deepEqual(passAt(outside), {});
  assert.equal(passOptions(outside + "auth/token"), undefined);
  await homes.rename(inside, "Kitchen", kitchen.refreshToken);
  assert.doesNotMatch(secrets.values.get(sessionKey)!, /secret/);
});

test("a home below the address of another one gets nothing of it", async () => {
  const homes = new Homes(storage());
  const below = (outside + "two/") as Address;
  await homes.update(outside, kitchen);
  await homes.update(below, garage);
  await homes.changePass(outside, () => ({ headers }));
  assert.deepEqual(passOptions(outside + "auth/token"), { headers });
  assert.equal(passOptions(below + "auth/token"), undefined);
  // The same when the one below has some of its own, and loses them.
  await homes.changePass(below, () => ({ headers: { "X-Two": "2" } }));
  await homes.changePass(below, () => ({}));
  assert.equal(passOptions(below + "auth/token"), undefined);
});

test("an address that goes to another home keeps what gets past it", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  await homes.update(inside, kitchen);
  await homes.update(outside, garage);
  await homes.changePass(outside, () => ({ certificate }));
  await homes.changePass(inside, () => ({ headers }));

  const into = { home: inside, refreshToken: kitchen.refreshToken };
  const from = { home: outside, refreshToken: garage.refreshToken };
  await homes.join(into, from);
  const joined = { [inside]: { headers }, [outside]: { certificate } };
  assert.deepEqual((await homes.get(inside))?.passes, joined);

  const fresh = { ...garage, home: "https://new.invalid/" };
  await homes.makeRoom(into, { ...fresh, addresses: [outside] });
  assert.deepEqual((await homes.get(fresh.home))?.passes, {
    [outside]: { certificate },
  });
  assert.deepEqual((await homes.get(inside))?.passes, {
    [inside]: { headers },
  });
});
