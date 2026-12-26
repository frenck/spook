import "./own-lock.ts";

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import { joinedHomes } from "../../src/connection/joined.ts";
import { Homes, type SavedHome } from "../../src/desktop/homes.ts";
import { versionFiles } from "../../src/desktop/version-files.ts";
import type { VersionStore } from "../../src/editor/drafts/history/versions.ts";
import { templatePins } from "../../src/editor/watch/storage.ts";
import { recentDocuments } from "../../src/editor/workspace/recent.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeMemento } from "../storage.ts";
import {
  at,
  dialogs,
  type House,
  house,
  impostor,
  secretStorage,
  street,
} from "./street.ts";

const { commands, window } = fakeVscode({
  commands: {
    ran: [],
    async executeCommand(name) {
      commands.ran.push(name);
    },
  },
});

const { finishJoins, offerJoin } = await import("../../src/desktop/join.ts");
const { savedSignIn } = await import("../../src/desktop/sign-in.ts");
const { prove } = await import("../../src/desktop/proof.ts");

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const hall = { kind: "automation", id: "automation.hall" } as const;
const night = { kind: "script", id: "script.night" } as const;

const version = (time: number) => ({
  at: 1_700_000_000_000 + time,
  text: "alias: " + time,
  revision: "r" + time,
  origin: "saved" as const,
  name: "Hall",
});
const item = (home: string) => ({ home, ref: hall, key: "42" });

async function setup(
  t: TestContext,
  {
    home = house(),
    other = home,
    limit = 50,
    more = {},
  }: {
    home?: House;
    other?: House;
    limit?: number;
    // Other addresses of the home that goes, and who is there now.
    more?: Record<string, House | typeof impostor | undefined>;
  } = {},
) {
  home.tokens.add("outside-token");
  other.tokens.add("local-token");
  const there = Object.entries(more).filter(([, who]) => who);
  const outdoors = street(t, {
    [local]: other,
    [outside]: home,
    ...(Object.fromEntries(there) as Record<string, House>),
  });
  const secrets = secretStorage([
    { home: outside, clientId: "one", refreshToken: "outside-token" },
    {
      home: local,
      clientId: "two",
      refreshToken: "local-token",
      addresses: [local, ...Object.keys(more).map(at)],
      allowsHTTP: [local],
      chosenName: "Cabin",
    },
  ] satisfies Partial<SavedHome>[]);
  const homes = new Homes(secrets);

  const values = new Map<string, unknown>();
  const globalState = fakeMemento(values);
  const folder = await mkdtemp(join(tmpdir(), "spook-join-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const versions = versionFiles(join(folder, "history"), secrets, {
    versions: limit,
    item: 1_000_000,
    total: 1_000_000,
  });
  for (const address of [local, outside])
    await versions.signedIn(address, "lee");
  await versions.add(item(local), [version(1)]);
  await versions.add(item(local), [version(3)]);
  await versions.add(item(outside), [version(2)]);

  const context = { globalState, secrets } as unknown as ExtensionContext;
  const recent = recentDocuments(context);
  await recent.setPinned(local, hall, true);
  await recent.setPinned(outside, night, true);

  const screen = dialogs(window);
  commands.ran.length = 0;
  const asides: string[][] = [];
  const typing = { fits: true };
  const signIn = savedSignIn({
    homes,
    joined: () => joinedHomes(globalState),
    probe: outdoors.probe,
    watchSaved: () => async () => ({ dispose() {} }),
    forgetVersions: async () => {},
    hideVersions: async () => {},
    open: async (place) => outdoors.remote(place.home, place.address),
  });
  // Both were used before, so both said which home they are.
  for (const address of [local, outside])
    await signIn.recognise(outdoors.remote(address, address), {
      login: false,
      asked: true,
      signal: new AbortController().signal,
    });

  const finishing = {
    context,
    homes,
    versions,
    revoke: signIn.revokeJoined,
  };
  return {
    ...outdoors,
    ...screen,
    // What the next window that starts does.
    async restart() {
      const fresh = { ...context, secrets: { ...secrets } as never };
      await finishJoins({ ...finishing, context: fresh });
      return fresh as ExtensionContext;
    },
    homes,
    home,
    versions,
    recent,
    context,
    secrets,
    globalState,
    signIn,
    asides,
    typing,
    offer: (current = () => true, through = outside) =>
      offerJoin(outdoors.remote(through, through), current, {
        ...finishing,
        twin: signIn.twin,
        async keepBoth(from, into) {
          asides.push([from, into, String(commands.ran.length)]);
          return typing.fits;
        },
        prove: (address, { refreshToken }) =>
          prove(address, refreshToken, AbortSignal.timeout(1000)),
      }),
  };
}

const revisions = async (store: VersionStore, home: string) =>
  (await store.list(item(home))).versions.map(({ revision }) => revision);

async function joined(h: Awaited<ReturnType<typeof setup>>) {
  const saved = await h.homes.saved();
  assert.equal(saved.length, 1);
  const [{ home, addresses, allowsHTTP, chosenName, refreshToken, joining }] =
    saved;
  assert.deepEqual(
    { home, addresses, allowsHTTP, chosenName, refreshToken, joining },
    {
      home: outside,
      addresses: [outside, local],
      allowsHTTP: [local],
      chosenName: "Cabin",
      refreshToken: "outside-token",
      joining: undefined,
    },
  );
  assert.deepEqual(joinedHomes(h.globalState), { [local]: outside });
  assert.deepEqual(h.recent.pins(outside), [night, hall]);
  assert.deepEqual(h.recent.pins(local), []);
  assert.deepEqual(await revisions(h.versions, outside), ["r3", "r2", "r1"]);
  assert.deepEqual(await revisions(h.versions, local), []);
  // The other sign-in ended, and this one did not.
  assert.deepEqual([...h.home.tokens], ["outside-token"]);
}

test("two saved homes that are one become one, with everything of both", async (t) => {
  const h = await setup(t);
  h.answers.push("Use One Home…", "Use One Home");
  await h.offer();

  const [offer, question] = h.asked;
  assert.match(offer.message, /are the same home/);
  assert.deepEqual(offer.buttons, ["Use One Home…", "Keep Apart"]);
  assert.match(question.detail, /This window then reloads/);
  assert.doesNotMatch(question.detail, /more earlier versions/);
  await joined(h);
  // What was typed in both was put aside before the window reloads.
  assert.deepEqual(h.asides, [[local, outside, "0"]]);
  assert.deepEqual(commands.ran, ["workbench.action.reloadWindow"]);
  assert.deepEqual(h.told, []);
});

test("a home that only says it is the same one gets no question and no start", async (t) => {
  const other = house();
  // It heard everything that is not a secret, and has a certificate.
  const liar = { ...house(), id: other.id, start: other.start };
  const h = await setup(t, { home: liar, other });
  h.heard.length = 0;
  await h.offer();
  assert.deepEqual([h.asked, h.told, h.heard], [[], [], []]);
  assert.equal(h.got(outside, "local-token"), false);
  assert.equal((await h.homes.saved()).length, 2);
});

test("an address that is of somebody else by now stops it, before the question", async (t) => {
  const third = "https://third.example/";
  for (const stranger of [impostor, house({ id: "2".repeat(32) })] as const) {
    const h = await setup(t, { more: { [third]: stranger } });
    h.answers.push("Use One Home…", "Use One Home");
    await h.offer();
    assert.equal(h.asked.length, 2);
    assert.match(h.asked[1].message, /cannot be joined yet/);
    assert.match(h.asked[1].detail, /third.example.* could not prove/);
    assert.match(h.asked[1].detail, /remove it in Manage Saved Homes/);
    assert.equal((await h.homes.saved()).length, 2);
    assert.equal(h.got(third, "outside-token"), false);
    t.mock.restoreAll();
  }
});

test("an address where nobody is now proves itself before it gets the sign-in", async (t) => {
  const third = at("https://third.example/");
  const h = await setup(t, { more: { [third]: undefined } });
  h.answers.push("Use One Home…", "Use One Home");
  await h.offer();
  const [saved] = await h.homes.saved();
  assert.deepEqual(saved.addresses, [outside, local, third]);
  assert.deepEqual(saved.unproven, [local, third]);

  h.neighbours[third] = impostor;
  const place = { home: outside, only: third };
  await h.signIn.signIn(place, new AbortController().signal, () => {});
  assert.match(h.asked.at(-1)!.message, /could not prove/);
  assert.equal(h.got(third, "outside-token"), false);
});

// Every step after the decision, stopped by the store it writes to.
type Stage = Awaited<ReturnType<typeof setup>>;
const no = (stop: (key: string, value: unknown) => boolean) => (h: Stage) => {
  const { update } = h.globalState;
  h.globalState.update = async (key, value) => {
    if (stop(key, value)) throw new Error("The disk is full");
    return update(key, value);
  };
  return () => (h.globalState.update = update);
};
const steps: Record<string, (h: Stage) => () => unknown> = {
  "remembering which home it is": no((key) => key === "spook.joinedHomes"),
  "its versions"({ versions }) {
    const { adopt } = versions;
    versions.adopt = () => Promise.reject(new Error("The disk is full"));
    return () => (versions.adopt = adopt);
  },
  "its pins": no((key, value) => key.startsWith("spook.pinned") && !!value),
  "its templates"({ secrets }) {
    const { store } = secrets;
    secrets.store = async (key, value) => {
      if (key.startsWith("spook.templatePins:")) throw new Error("Locked");
      return store(key, value);
    };
    return () => (secrets.store = store);
  },
  "clearing the old pins": no(
    (key, value) => key.startsWith("spook.pinned") && !value,
  ),
};

for (const [step, stop] of Object.entries(steps))
  test(`stopping at ${step} loses nothing, and the next start goes on`, async (t) => {
    const h = await setup(t);
    const templates = [{ template: "{{ states('sun.sun') }}" }];
    await templatePins(h.context.secrets).change(local, () => templates);

    const repair = stop(h);
    h.answers.push("Use One Home…", "Use One Home");
    await h.offer();
    assert.match(h.told[0], /Not everything .* has moved yet/);
    const [half, ...rest] = await h.homes.saved();
    assert.deepEqual([half.home, half.joining?.[0].home], [outside, local]);
    assert.deepEqual(rest, []);

    repair();
    // Once more after that changes nothing.
    for (let start = 0; start < 2; start++) {
      const { secrets } = await h.restart();
      const { pins } = await templatePins(secrets).list(outside);
      assert.deepEqual(pins, templates);
      await joined(h);
    }
  });

test("a window that closes right after the decision leaves the rest for the next", async (t) => {
  const h = await setup(t);
  const [first, second] = await h.homes.saved();
  await h.homes.join(first, second);
  // Until then, the old key leads to the home as well.
  assert.equal((await h.signIn.place({ home: local })).home, outside);
  assert.deepEqual(joinedHomes(h.globalState), {});
  await h.restart();
  await joined(h);
});

for (const back of [true, false])
  test(`an old session that could not end is tried once more, and ${back ? "ends" : "told"}`, async (t) => {
    const h = await setup(t);
    h.answers.push("Use One Home…", "Use One Home");
    const { join } = h.homes;
    const away = { ...h.neighbours };
    // The network goes right after the decision.
    h.homes.join = async (into, from) => {
      const joined = await join.call(h.homes, into, from);
      for (const address of Object.keys(away)) delete h.neighbours[address];
      return joined;
    };
    await h.offer();
    // This window reloads, so a message would be gone at once.
    assert.deepEqual(commands.ran, ["workbench.action.reloadWindow"]);
    assert.deepEqual(h.told, []);
    assert.equal((await h.homes.saved())[0].joining?.length, 1);

    if (back) Object.assign(h.neighbours, away);
    await h.restart();
    if (back) assert.deepEqual(h.told, []);
    else assert.match(h.told[0], /old session .* can still be active.*profile/);
    assert.equal(h.home.tokens.has("local-token"), !back);
    // Everything else is done, so nobody hears it again.
    await h.restart();
    assert.equal(h.told.length, back ? 0 : 1);
    assert.equal((await h.homes.saved())[0].joining, undefined);
  });

test("typing that cannot be put aside stops it, before anything changed", async (t) => {
  const h = await setup(t);
  h.typing.fits = false;
  h.answers.push("Use One Home…", "Use One Home");
  await h.offer();
  assert.match(h.asked[2].message, /cannot be joined yet/);
  assert.match(h.asked[2].detail, /unsaved changes in both homes/);
  assert.equal((await h.homes.saved()).length, 2);
  assert.deepEqual(await revisions(h.versions, local), ["r3", "r1"]);
  assert.deepEqual(joinedHomes(h.globalState), {});
  assert.deepEqual(commands.ran, []);
});

test("closing any of the questions changes nothing", async (t) => {
  for (const answers of [[], ["Use One Home…"]]) {
    const h = await setup(t);
    const before = JSON.stringify(await h.homes.saved());
    h.answers.push(...answers);
    await h.offer();
    assert.equal(JSON.stringify(await h.homes.saved()), before);
    assert.deepEqual(await revisions(h.versions, local), ["r3", "r1"]);
    assert.deepEqual(h.recent.pins(local), [hall]);
    assert.deepEqual(joinedHomes(h.globalState), {});
    assert.deepEqual(commands.ran, []);
    t.mock.restoreAll();
  }
});

test("keeping them apart is asked once", async (t) => {
  const h = await setup(t);
  h.answers.push("Keep Apart");
  await h.offer();
  await h.offer();
  // Also from the other one of the two, which gets no visit for it either.
  h.opened.length = 0;
  await h.offer(undefined, local);
  assert.equal(h.asked.length, 1);
  assert.deepEqual(h.opened, [local]);
  assert.equal((await h.homes.saved()).length, 2);
});

test("a home that is the only one here is not asked who it is", async (t) => {
  const h = await setup(t);
  await h.homes.forget(local, "local-token");
  h.calls.length = 0;
  await h.offer();
  assert.deepEqual(h.calls, []);
});

test("a copy next to its home is never offered", async (t) => {
  // Made after somebody signed in, so it knows that sign-in as well.
  const home = house();
  home.tokens.add("local-token");
  const h = await setup(t, { home, other: house() });
  await h.offer();
  assert.deepEqual(h.asked, []);
  assert.match(h.told[0], /both are running/);
});

test("somebody who went on to another home is not asked any more", async (t) => {
  const h = await setup(t);
  await h.offer(() => false);
  assert.deepEqual(h.asked, []);
});

test("pinned items that do not fit stop it, before anything changed", async (t) => {
  const h = await setup(t);
  for (let number = 0; number < 29; number++)
    for (const home of [local, outside])
      await h.recent.setPinned(
        home,
        { kind: "script", id: `script.${home === local ? "a" : "b"}${number}` },
        true,
      );
  h.answers.push("Use One Home…");
  await h.offer();
  assert.match(h.asked[1].message, /cannot be joined yet/);
  assert.match(h.asked[1].detail, /30 more pinned items than fit/);
  assert.equal((await h.homes.saved()).length, 2);
  assert.equal(h.recent.pins(local).length, 30);
});

test("a template that was allowed for one address is asked for again", async (t) => {
  const h = await setup(t);
  const pins = templatePins(h.context.secrets);
  await pins.change(local, () => [
    { template: "{{ states('sun.sun') }}", accounts: ["lee"] },
  ]);
  h.answers.push("Use One Home…", "Use One Home");
  await h.offer();
  assert.deepEqual((await pins.list(outside)).pins, [
    { template: "{{ states('sun.sun') }}" },
  ]);
});

for (const [which, changes] of [
  ["that stays", outside],
  ["that goes", local],
])
  test(`a new sign-in of the home ${which} leaves both as they were`, async (t) => {
    const h = await setup(t);
    h.answers.push("Use One Home…", "Use One Home");
    const { join } = h.homes;
    // Another window signs in while somebody reads the question.
    h.homes.join = async (into, from) => {
      await h.homes.update(changes, { clientId: "new", refreshToken: "new" });
      return join.call(h.homes, into, from);
    };
    await h.offer();
    assert.match(h.told[0], /changed. Choose the home again/);
    assert.equal((await h.homes.get(changes))?.refreshToken, "new");
    assert.deepEqual(joinedHomes(h.globalState), {});
    assert.equal((await h.homes.saved()).length, 2);
    assert.deepEqual(h.recent.pins(local), [hall]);
    assert.deepEqual(h.recent.pins(outside), [night]);
    assert.deepEqual(await revisions(h.versions, local), ["r3", "r1"]);
    assert.deepEqual(await revisions(h.versions, outside), ["r2"]);
    assert.deepEqual(h.home.tokens, new Set(["outside-token", "local-token"]));
    assert.deepEqual(commands.ran, []);
  });

test("versions that do not fit together are told before anything is joined", async (t) => {
  const h = await setup(t, { limit: 2 });
  h.answers.push("Use One Home…", "Use One Home");
  await h.offer();
  assert.match(h.asked[1].detail, /The oldest one is deleted/);
  assert.deepEqual(await revisions(h.versions, outside), ["r3", "r2"]);
});
