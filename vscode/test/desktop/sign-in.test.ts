import "./own-lock.ts";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { GoOnWith } from "../../src/connection/home-problem.ts";
import type { JoinedHomes } from "../../src/connection/joined.ts";
import type { Remote } from "../../src/connection/session.ts";
import { Homes, type SavedHome } from "../../src/desktop/homes.ts";
import { fakeVscode } from "../fake-vscode.ts";
import {
  at,
  dialogs,
  type House,
  house,
  impostor,
  secretStorage,
  street,
} from "./street.ts";

const { window } = fakeVscode();

const { savedSignIn } = await import("../../src/desktop/sign-in.ts");

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const token = "refresh-token";

function setup(
  t: TestContext,
  neighbours: Parameters<typeof street>[1],
  saved: Partial<SavedHome>[] = [{}],
  joined: JoinedHomes = {},
) {
  const outdoors = street(t, neighbours);
  const homes = new Homes(
    secretStorage(
      saved.map((entry) => ({
        home: local,
        addresses: [local, outside],
        clientId: "client",
        refreshToken: token,
        ...entry,
      })),
    ),
  );
  const versions: string[] = [];
  const hidden: string[] = [];
  const browsed: string[] = [];
  // The browser is another test. Here it only counts where somebody signs in.
  window.withProgress = async () => void browsed.push("browser");
  const screen = dialogs(window);
  const signIn = savedSignIn({
    homes,
    joined: () => joined,
    probe: (address) => outdoors.probe(address),
    watchSaved: () => async () => ({ dispose() {} }),
    forgetVersions: async (home) => void versions.push(home),
    hideVersions: async (home) => void hidden.push(home),
    open: async ({ home, address }) => outdoors.remote(home, address),
  });

  const attempt = () => new AbortController().signal;
  return {
    ...outdoors,
    ...screen,
    outdoors,
    homes,
    versions,
    hidden,
    browsed,
    signIn,
    // What the controller does for somebody who asks for a home.
    async connect(home: string, only = undefined as typeof local | undefined) {
      const signal = attempt();
      const placed = await signIn.place({ home, only });
      const access = await signIn.signIn(placed, signal, () => {});
      if (typeof access !== "object" || !access.address) return undefined;
      const remote = outdoors.remote(placed.home, access.address);
      await signIn.recognise(remote, { login: false, asked: true, signal });
      return remote;
    },
    // And what it does when nobody asked.
    async resume(home: string) {
      const signal = attempt();
      const access = await signIn.renew(home, signal);
      if (typeof access !== "object" || !access.address) return undefined;
      const remote = outdoors.remote(home, access.address);
      await signIn.recognise(remote, { login: false, asked: false, signal });
      return remote;
    },
    async freshLogin(remote: Remote, asked = true) {
      await signIn.recognise(remote, {
        login: true,
        asked,
        signal: attempt(),
      });
    },
    entry: async (home: string = local) => (await homes.get(home))!,
  };
}

function known(home: House, ...tokens: string[]) {
  for (const item of tokens.length ? tokens : [token]) home.tokens.add(item);
  return home;
}

const allowsBoth = { allowsHTTP: [local] };

test("at home, away and home again is one home with one sign-in", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  assert.equal((await h.connect(local))?.address, local);
  const first = await h.entry();
  assert.equal(first.told?.address, local);

  delete h.neighbours[local];
  const away = await h.resume(local);
  assert.deepEqual([away?.home, away?.address], [local, outside]);

  h.neighbours[local] = home;
  home.restart();
  assert.equal((await h.resume(local))?.address, local);
  // Only what the home said about itself is another one.
  const { told, ...rest } = await h.entry();
  assert.equal(told?.start, home.start);
  assert.deepEqual({ ...rest, told: first.told }, first);
  assert.deepEqual([h.asked, h.told, h.browsed], [[], [], []]);
});

test("plain HTTP asks only when nothing else of the home answers", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home });
  assert.equal((await h.connect(local))?.address, outside);
  assert.equal(h.asked.length, 0);

  delete h.neighbours[outside];
  h.answers.push("Connect");
  assert.equal((await h.connect(local))?.address, local);
  assert.match(h.asked[0].message, /over unencrypted HTTP/);
  // Without somebody there, it does not go there at all.
  h.arrived.length = 0;
  await assert.rejects(h.resume(local), { code: "disconnected" });
  assert.deepEqual(h.arrived, []);

  h.answers.push("Connect and Remember for This Home");
  assert.equal((await h.connect(local))?.address, local);
  assert.deepEqual((await h.entry()).allowsHTTP, [local]);
  assert.equal((await h.resume(local))?.address, local);
});

test("a stranger on the local address gets no part of the sign-in", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: impostor, [outside]: home }, [allowsBoth]);
  // The other address still works, so there is nothing to ask.
  assert.equal((await h.connect(local))?.address, outside);
  assert.equal((await h.resume(local))?.address, outside);
  assert.equal(h.got(local, token), false);
  assert.ok(h.arrived.some(({ address }) => address === local));

  // Away from everything but the stranger.
  delete h.neighbours[outside];
  await assert.rejects(h.resume(local), { code: "unproven" });
  assert.equal(h.asked.length, 0);
  assert.equal(await h.connect(local), undefined);
  assert.deepEqual(h.asked[0].buttons, ["Sign In Again"]);
  assert.match(h.asked[0].message, /could not prove that it is your home/);
  assert.match(h.asked[0].detail, /nothing wrong with your password/);
  assert.deepEqual(h.browsed, []);
  assert.equal(h.got(local, token), false);
  assert.ok(await h.entry());
});

test("a home with one address asks for the proof as well", async (t) => {
  const h = setup(t, { [local]: impostor }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await assert.rejects(h.resume(local), { code: "unproven" });
  assert.equal(await h.connect(local), undefined);
  assert.equal(h.got(local, token), false);
  assert.ok(await h.entry());
  assert.deepEqual(h.versions, []);

  // Somebody who is sure signs in again, and that is a new sign-in.
  h.answers.push("Sign In Again");
  assert.equal(await h.connect(local), undefined);
  assert.deepEqual(h.browsed, ["browser"]);
  assert.equal(h.got(local, token), false);
});

test("Spook that is gone or not there yet reads the same, until it is back", async (t) => {
  const home = known(house({ spook: false }));
  const h = setup(t, { [local]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await assert.rejects(h.resume(local), { code: "unproven" });
  home.spook = true;
  assert.equal((await h.resume(local))?.address, local);
});

test("a home that never could prove itself asks the person, and says why", async (t) => {
  const home = known(house({ spook: false }));
  const h = setup(t, { [local]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await assert.rejects(h.resume(local), { code: "unproven" });
  assert.equal(h.asked.length, 0);

  h.answers.push("Sign In Again");
  await h.connect(local);
  assert.match(h.asked[0].message, /Spook may not be running/);
  assert.deepEqual(h.browsed, ["browser"]);
  assert.equal(h.got(local, token), false);
});

test("a refused sign-in at one of more addresses forgets nothing", async (t) => {
  const other = house({ id: "2".repeat(32) });
  const h = setup(t, { [outside]: other });
  await assert.rejects(h.resume(local), { code: "not_accepted" });
  assert.equal(await h.connect(local), undefined);
  assert.match(h.asked[0].message, /did not accept the sign-in/);
  assert.match(h.asked[0].detail, /Your drafts and earlier versions stay/);
  assert.ok(await h.entry());
  assert.deepEqual(h.versions, []);

  // With one address, and nothing to tell another home by, it ends here.
  const single = setup(t, { [outside]: other }, [
    { home: outside, addresses: undefined },
  ]);
  await single.connect(outside);
  assert.deepEqual(single.versions, [outside]);
  assert.equal(await single.homes.get(outside), undefined);
  assert.deepEqual(single.browsed, ["browser"]);
});

test("a refused sign-in without a new one stays until Spook can tell the home", async (t) => {
  const home = known(house());
  const h = setup(t, { [outside]: home }, [
    { home: outside, addresses: undefined },
  ]);
  await h.connect(outside);
  assert.ok((await h.entry(outside)).told);

  h.neighbours[outside] = house({ id: "2".repeat(32) });
  assert.equal(await h.connect(outside), undefined);
  assert.deepEqual(h.browsed, ["browser"]);
  assert.deepEqual([h.versions, h.hidden], [[], [outside]]);
  assert.equal((await h.entry(outside)).refreshToken, token);
});

test("an address that became another home never continues by itself", async (t) => {
  // Another home that takes the sign-in, like one that started as a copy.
  const home = known(house());
  const other = known(house({ id: "2".repeat(32) }));
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  await h.connect(local);
  delete h.neighbours[local];
  h.neighbours[outside] = other;

  await assert.rejects(h.resume(local), { code: "other_home" });
  await assert.rejects(h.connect(local), { code: "account_cancelled" });
  assert.match(h.asked[0].message, /is the address of another home now/);
  assert.deepEqual((await h.entry()).addresses, [local, outside]);

  h.answers.push("Remove This Address");
  await assert.rejects(h.connect(local), (error) => {
    assert.ok(error instanceof GoOnWith);
    assert.deepEqual(error.home, { home: local });
    return true;
  });
  assert.deepEqual((await h.entry()).addresses, [local]);
});

test("another home at the only address is not taken for the one that was there", async (t) => {
  const home = known(house());
  const h = setup(t, { [outside]: home }, [
    { home: outside, addresses: undefined },
  ]);
  await h.connect(outside);
  const before = await h.entry(outside);

  // It takes the sign-in, like a copy with an ID of its own.
  h.neighbours[outside] = known(house({ id: "2".repeat(32) }));
  await assert.rejects(h.resume(outside), { code: "other_home" });
  assert.equal(h.asked.length, 0);
  await assert.rejects(h.connect(outside), { code: "account_cancelled" });
  assert.match(h.asked[0].message, /is the address of another home now/);
  assert.match(h.asked[0].detail, /keeps its drafts/);
  assert.deepEqual(h.asked[0].buttons, ["Sign In Again"]);
  assert.deepEqual(await h.entry(outside), before);
});

test("a home with one address that was restored from its own backup needs no question", async (t) => {
  const h = setup(t, { [outside]: known(house()) }, [
    { home: outside, addresses: undefined },
  ]);
  await h.connect(outside);
  const restored = known(house());
  h.neighbours[outside] = restored;
  assert.equal((await h.resume(outside))?.address, outside);
  assert.equal((await h.connect(outside))?.address, outside);
  assert.equal((await h.entry(outside)).told?.start, restored.start);
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("a copy with the same ID asks before it takes over", async (t) => {
  const home = known(house());
  const copy = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  await h.connect(local);
  delete h.neighbours[local];
  h.neighbours[outside] = copy;

  await assert.rejects(h.resume(local), { code: "unsure_home" });
  await assert.rejects(h.connect(local), { code: "account_cancelled" });
  assert.deepEqual(h.asked[0].buttons, ["Connect", "Remove This Address"]);
  assert.match(h.asked[0].detail, /a copy of your home/);
  assert.match(h.asked[0].detail, /restored a backup/);

  // It was a restored backup. From now on this is the home.
  h.answers.push("Connect");
  assert.equal((await h.connect(local))?.address, outside);
  assert.equal((await h.entry()).told?.start, copy.start);
  assert.equal((await h.resume(local))?.address, outside);
});

test("signing in to a home that is here already asks to use one home", async (t) => {
  const home = known(house(), token, "fresh-login");
  const h = setup(t, { [local]: home, [outside]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);

  const fresh = () => h.remote(outside, outside);
  h.answers.push("Use One Home");
  await assert.rejects(h.freshLogin(fresh()), (error) => {
    assert.ok(error instanceof GoOnWith);
    assert.deepEqual(error.home, { home: local, only: outside });
    return true;
  });
  const [question] = h.asked;
  assert.match(question.message, /Use both addresses for one home\?/);
  assert.match(question.detail, /cannot split them again/);
  assert.doesNotMatch(question.detail, /could not reach the other address/);
  assert.deepEqual((await h.entry()).addresses, [local, outside]);
});

test("a new sign-in at a home that only says it is one here joins nothing", async (t) => {
  const home = known(house());
  // The other home is away, so nobody can compare. This one says all the right
  // things, over HTTPS, and does not know the sign-in it would get.
  const liar = known({ ...house(), start: home.start }, "fresh-login");
  liar.starts.push(home.start);
  const h = setup(t, { [local]: home, [outside]: liar }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  delete h.neighbours[local];
  h.heard.length = 0;

  await h.freshLogin(h.remote(outside, outside));
  assert.deepEqual([h.asked, h.told, h.heard], [[], [], []]);
  assert.equal(h.got(outside, token), false);
  assert.equal((await h.entry()).addresses, undefined);
});

test("after a new sign-in, a home with another ID only says that it remembers", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  await h.connect(local);
  const before = await h.entry();

  const liar = known(house({ id: "2".repeat(32) }));
  liar.starts.push(home.start);
  h.neighbours[outside] = liar;
  await assert.rejects(h.freshLogin(h.remote(local, outside)), {
    code: "account_cancelled",
  });
  assert.match(h.asked[0].message, /is the address of another home now/);
  assert.deepEqual(await h.entry(), before);
});

test("only two homes that both answered are said to be one for sure", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  delete h.neighbours[local];
  await assert.rejects(h.freshLogin(h.remote(outside, outside)));
  assert.match(h.asked[0].detail, /could not reach the other address/);
});

test("an address nobody saw yet proves itself once, also over HTTPS", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: impostor }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  // Somebody added it while nobody answered there, with a typing mistake.
  await h.homes.addAddress(local, token, outside);
  delete h.neighbours[local];
  await assert.rejects(h.resume(local), { code: "unproven" });
  h.neighbours[outside] = known(house({ id: "2".repeat(32) }), "another");
  await assert.rejects(h.resume(local), { code: "unproven" });
  assert.equal(await h.connect(local), undefined);
  assert.match(h.asked[0].message, /could not prove/);
  assert.equal(h.got(outside, token), false);

  // The real one shows it once, and is like any other address after that.
  const proofs = () => h.arrived.filter(({ path }) => /proof$/.test(path));
  h.neighbours[outside] = home;
  h.arrived.length = 0;
  assert.equal((await h.resume(local))?.address, outside);
  assert.equal(proofs().length, 1);
  assert.equal((await h.entry()).unproven, undefined);
  assert.equal((await h.resume(local))?.address, outside);
  assert.equal(proofs().length, 1);
});

test("why a home could not prove itself starts with the sign-in", async (t) => {
  // Home Assistant dropped it, so it is a stranger to its own home.
  const h = setup(t, { [local]: house() }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  const [{ message, detail }] = h.asked;
  assert.match(
    message,
    /sign-in may have ended.*Spook may not be running.*another device/,
  );
  assert.match(detail, /^A sign-in ends after 90 days without use/);
  assert.match(detail, /no administrator any more.*restored backup/);
});

test("closing that question connects nothing, and Keep Apart is remembered", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  await assert.rejects(h.freshLogin(h.remote(outside, outside)), {
    code: "account_cancelled",
  });
  assert.equal((await h.entry()).addresses, undefined);

  h.answers.push("Keep Apart");
  await h.freshLogin(h.remote(outside, outside));
  await h.freshLogin(h.remote(outside, outside));
  assert.equal(h.asked.length, 2);
  assert.equal((await h.entry()).addresses, undefined);
});

test("a copy that runs next to the home is told, and never joined", async (t) => {
  const home = known(house());
  const copy = known(house());
  const h = setup(t, { [local]: home, [outside]: copy }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  await h.freshLogin(h.remote(outside, outside));
  assert.equal(h.asked.length, 0);
  assert.match(h.told[0], /both are running. One is a copy of the other/);
  assert.equal((await h.entry()).addresses, undefined);
  assert.deepEqual((await h.entry()).apart, [outside]);
});

test("without the other one to compare with, the question says so", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  delete h.neighbours[local];
  home.restart();
  await assert.rejects(h.freshLogin(h.remote(outside, outside)), {
    code: "account_cancelled",
  });
  assert.match(h.asked[0].detail, /could not reach the other address/);

  // One that does not remember the other either is not the same home.
  home.starts.length = 0;
  h.asked.length = 0;
  await h.freshLogin(h.remote(outside, outside));
  assert.deepEqual([h.asked, h.told], [[], []]);
});

test("another account, or another home, is never the same home", async (t) => {
  const home = known(house());
  for (const other of [
    { ...house(), start: home.start, user: "b".repeat(32) },
    house({ id: "2".repeat(32) }),
  ]) {
    const h = setup(t, { [local]: home, [outside]: other }, [
      { addresses: undefined, allowsHTTP: [local] },
    ]);
    await h.connect(local);
    await h.freshLogin(h.remote(outside, outside));
    assert.deepEqual([h.asked, h.told], [[], []]);
    t.mock.restoreAll();
  }
});

test("an address leads to the home that has it, also after homes were joined", async (t) => {
  const third = at("https://third.example/");
  const h = setup(
    t,
    {},
    [{}, { home: third, addresses: [third], refreshToken: "third" }],
    { [outside]: local },
  );
  const { place } = h.signIn;
  assert.equal((await place({ home: outside, only: outside })).home, local);
  // A key from before the homes were joined.
  assert.equal((await place({ home: outside })).home, local);
  assert.deepEqual((await place({ home: local })).addresses, [local, outside]);

  // An address that was let go of can belong to another home by now, while its
  // text still is the key of the first one.
  await h.homes.removeAddress(local, token, local);
  const fresh = await place({ home: local, only: local });
  assert.notEqual(fresh.home, local);
  assert.match(fresh.home, /^https:\/\/[\da-f-]{36}\.invalid\/$/);
  assert.deepEqual(fresh.addresses, [local]);
  await assert.rejects(place({ home: fresh.home }), { code: "by_hand" });
});

test("asking for one address tries no other one", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  assert.equal((await h.connect(outside, outside))?.address, outside);
  delete h.neighbours[outside];
  h.arrived.length = 0;
  await assert.rejects(h.connect(outside, outside));
  assert.deepEqual(h.arrived, []);
});

test("signing out revokes the one sign-in at an address that answers", async (t) => {
  const home = known(house());
  const h = setup(t, { [outside]: home }, [allowsBoth]);
  assert.deepEqual(await h.signIn.confirmNetwork(local), {});
  await h.signIn.revokeSaved(await h.entry());
  assert.equal(home.tokens.size, 0);
  assert.deepEqual(
    h.arrived.map(({ address }) => address),
    [outside],
  );

  // A stranger is not told what the sign-in was, also not to end it.
  const strange = setup(t, { [local]: impostor }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await assert.rejects(
    async () => strange.signIn.revokeSaved(await strange.entry()),
    { code: "unproven" },
  );
  assert.equal(strange.got(local, token), false);
});

test("a no to plain HTTP is no yes for the next time", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home }, [{ addresses: undefined }]);
  assert.equal(await h.signIn.confirmNetwork(local), undefined);
  assert.equal(h.asked.length, 1);

  // With HTTPS there is nothing to ask, and plain HTTP stays out of it.
  await h.homes.addAddress(local, token, outside, { proven: true });
  const consent = await h.signIn.confirmNetwork(local);
  assert.deepEqual(consent, {});
  assert.equal(h.asked.length, 1);
  await assert.rejects(
    h.signIn.revokeSaved(await h.entry(), consent?.plainHTTP),
  );
  assert.deepEqual(h.arrived, []);
});

test("a yes to plain HTTP is for that one time", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home }, [{ addresses: undefined }]);
  h.answers.push("Connect");
  const consent = await h.signIn.confirmNetwork(local);
  assert.deepEqual(consent, { plainHTTP: local });
  await assert.rejects(h.signIn.revokeSaved(await h.entry()));
  assert.deepEqual(h.arrived, []);

  await h.signIn.revokeSaved(await h.entry(), consent?.plainHTTP);
  assert.equal(home.tokens.size, 0);
});

test("signing out leaves an address alone that is removed while Spook looks around", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [
    { ...allowsBoth, addresses: [outside, local] },
  ]);
  const entry = await h.entry();
  const { probe } = h.outdoors;
  t.mock.method(h.outdoors, "probe", async (address: string) => {
    await h.homes.removeAddress(local, token, outside);
    return probe(address);
  });
  await h.signIn.revokeSaved(entry);
  assert.equal(home.tokens.size, 0);
  assert.equal(h.got(outside, token), false);
});

test("what a home says about itself is only a suggestion", async (t) => {
  const home = known(house());
  home.says = ["https://elsewhere.example", "javascript:alert(1)", outside];
  const h = setup(t, { [local]: home }, [
    { addresses: undefined, allowsHTTP: [local] },
  ]);
  await h.connect(local);
  assert.deepEqual(h.signIn.suggestions(local), [
    "https://elsewhere.example/",
    outside,
  ]);
  assert.equal((await h.entry()).addresses, undefined);
  assert.ok(h.looked.every((address) => address === local));
  assert.ok(h.arrived.every(({ address }) => address === local));
});

test("a sign-in never goes to an address that was removed while Spook looked around", async (t) => {
  for (const replaced of [true, false]) {
    const home = known(house(), token, "fresh");
    const h = setup(t, { [local]: home, [outside]: home }, [
      { ...allowsBoth, addresses: [outside, local] },
    ]);
    const now = replaced ? "fresh" : token;
    const { probe } = h.outdoors;
    t.mock.method(
      h.outdoors,
      "probe",
      async (address: string) => {
        // Another window, right before the first one gets its answer.
        if (replaced)
          await h.homes.update(local, {
            clientId: "client",
            refreshToken: now,
          });
        await h.homes.removeAddress(local, now, outside);
        return probe(address);
      },
      { times: 1 },
    );
    assert.equal((await h.resume(local))?.address, local);
    assert.deepEqual(
      [h.got(outside, token), h.got(outside, now)],
      [false, false],
    );
    assert.ok(h.got(local, now));
    t.mock.restoreAll();
  }
});

test("connecting yourself does not go to an address that was just removed either", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [
    { ...allowsBoth, addresses: [outside, local] },
  ]);
  const { probe } = h.outdoors;
  t.mock.method(h.outdoors, "probe", async (address: string) => {
    await h.homes.removeAddress(local, token, outside);
    return probe(address);
  });
  assert.equal((await h.connect(local))?.address, local);
  assert.equal(h.got(outside, token), false);
});

test("something in the way is only told when no address works, and to a person who asked", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  const { probe } = h.outdoors;
  t.mock.method(h.outdoors, "probe", async (address: string) =>
    address === outside ? "guarded" : probe(address),
  );
  assert.equal((await h.connect(local))?.address, local);

  // Away from home, nobody answers at the other one.
  delete h.neighbours[local];
  await assert.rejects(h.connect(local), { code: "in_the_way" });
  // This one keeps trying, as before.
  await assert.rejects(h.resume(local), { code: "EHOSTUNREACH" });
  assert.deepEqual([h.browsed, h.asked], [[], []]);
  assert.equal((await h.entry()).refreshToken, token);
});

test("the one address that was asked for can be gone after the question", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home });
  const ask = window.showWarningMessage;
  window.showWarningMessage = async (...question: unknown[]) => {
    await h.homes.removeAddress(local, token, local);
    return ask(...question);
  };
  h.answers.push("Connect");
  await assert.rejects(h.connect(local, local), { code: "by_hand" });
  assert.deepEqual(h.arrived, []);
});

test("a home that is forgotten while it changes address stays forgotten", async (t) => {
  const home = known(house());
  const h = setup(t, { [local]: home, [outside]: home }, [allowsBoth]);
  await h.connect(local);
  delete h.neighbours[local];

  // Right after the home took the sign-in at the other address.
  const answer = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const response = await answer(url, init);
    if (url.href === outside + "auth/token") await h.homes.forget(local, token);
    return response;
  });
  assert.equal(await h.resume(local), undefined);
  assert.deepEqual(await h.homes.list(), []);
  assert.equal(await h.resume(local), undefined);
});
