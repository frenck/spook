import "../desktop/own-lock.ts";

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";

import { knowSavedHomes } from "../../src/connection/home-name.ts";
import { nameProblem } from "../../src/connection/rename.ts";
import { Homes } from "../../src/desktop/homes.ts";
import { WebSessions } from "../../src/web/sessions.ts";

const stub = "data:text/javascript,export const commands={},window={};";
const { window } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { askHomeName, offerRename } =
  await import("../../src/connection/rename-prompt.ts");
const { renameWebHome } = await import("../../src/web/homes.ts");
hooks.deregister();

const first = "https://first.example/";
const second = "https://second.example/";
const third = "https://third.example/";
const login = { clientId: "editor", refreshToken: "private" };

let offers: string[];
beforeEach(() => {
  offers = [];
  knowSavedHomes([]);
  window.showInformationMessage = async (message: string, button?: string) => {
    offers.push(message);
    return button;
  };
});

function desktop() {
  let raw: string | undefined;
  const homes = new Homes({
    get: async () => raw,
    store: async (_, value) => void (raw = value),
    delete: async () => void (raw = undefined),
  });
  const renamed: string[] = [];
  return {
    homes,
    renamed,
    host: {
      renameHome: async (home: string) => void renamed.push(home),
      tellSharedName: (home: string, others: string[]) =>
        homes.tellSharedName(home, others),
    },
    async save(...addresses: string[]) {
      for (const home of addresses)
        await homes.update(home, { ...login, name: "Home" });
      knowSavedHomes(await homes.list());
    },
  };
}

test("two homes with one name are offered another one, once", async () => {
  const { host, save, renamed } = desktop();
  await save(first);
  await offerRename(first, host, () => true);
  assert.deepEqual(offers, []);

  await save(second);
  await offerRename(second, host, () => true);
  assert.deepEqual(offers, [
    "More than one of your homes is called Home. Spook adds the address to tell them apart.",
  ]);
  assert.deepEqual(renamed, [second]);

  // Also not when the first one connects again.
  await offerRename(second, host, () => true);
  await offerRename(first, host, () => true);
  assert.equal(offers.length, 1);

  // A third one with that name is news again.
  await save(third);
  await offerRename(third, host, () => true);
  assert.deepEqual(renamed, [second, third]);
  assert.equal(offers.length, 2);
});

test("no thanks renames nothing, and is remembered too", async () => {
  const { host, save, renamed } = desktop();
  window.showInformationMessage = async (message: string) =>
    void offers.push(message);
  await save(first, second);
  await offerRename(second, host, () => true);
  await offerRename(second, host, () => true);
  assert.deepEqual([offers.length, renamed.length], [1, 0]);
});

test("a home that is not saved, or left already, gets no offer", async () => {
  const { host, save } = desktop();
  await save(first, second);
  await offerRename(second, {}, () => true);
  await offerRename(second, host, () => false);

  const unsaved = desktop();
  knowSavedHomes([
    { home: first, name: "Home" },
    { home: second, name: "Home" },
  ]);
  await offerRename(second, unsaved.host, () => true);
  assert.deepEqual(offers, []);
});

test("the question says which home it is, and where the name goes", async () => {
  let asked!: { title: string; prompt: string; value: string };
  window.showInputBox = async (options: typeof asked) => void (asked = options);
  await askHomeName({ home: first, name: "Home" });
  assert.equal(asked.title, "Rename Home (first.example) in Spook");
  assert.match(asked.prompt, /this device only, not in Home Assistant/);
  assert.equal(asked.value, "Home");
  await askHomeName({ home: first, name: "Home", chosenName: "Cabin" });
  assert.equal(asked.value, "Cabin");

  assert.equal(nameProblem(" " + "a".repeat(64) + " "), undefined);
  assert.match(nameProblem("a".repeat(65))!, /at most 64/);
});

test("in the browser a name lasts as long as the sign-in, on this tab only", async () => {
  const sessions = new WebSessions();
  sessions.remember(first, { ...login });
  await sessions.repairWatch(first)!({ home: first, name: "Home" } as never);
  window.showInputBox = async () => "Cabin";
  await renameWebHome(sessions, first);
  assert.deepEqual(sessions.homes(), [
    { home: first, name: "Home", chosenName: "Cabin" },
  ]);
  assert.match(offers[0], /calls this home Cabin on this device/);

  // The same home, signed in once more.
  sessions.remember(first, { ...login });
  assert.equal(sessions.homes()[0].chosenName, "Cabin");

  window.showInputBox = async () => "";
  await renameWebHome(sessions, first);
  assert.equal(sessions.homes()[0].chosenName, undefined);
  assert.match(offers[1], /name from Home Assistant again: Home\./);

  window.showInputBox = async () => undefined;
  await renameWebHome(sessions, first);
  await renameWebHome(sessions, second);
  assert.equal(offers.length, 2);
});

test("a sign-in that is replaced while somebody types keeps its name", async () => {
  const sessions = new WebSessions();
  sessions.remember(first, { ...login });
  window.showInputBox = async () => {
    sessions.remember(first, { ...login });
    return "Cabin";
  };
  await renameWebHome(sessions, first);
  assert.equal(sessions.homes()[0].chosenName, undefined);
  assert.deepEqual(offers, []);
});

test("the browser says it once too, and forgets it with the sign-in", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const sessions = new WebSessions();
  for (const home of [first, second]) {
    sessions.remember(home, { ...login });
    await sessions.repairWatch(home)!({ home, name: "Home" } as never);
  }
  assert.equal(sessions.tellSharedName(second, [first]), true);
  assert.equal(sessions.tellSharedName(second, [first]), false);
  assert.equal(sessions.tellSharedName(first, [second]), false);
  assert.equal(sessions.tellSharedName(third, []), false);

  await sessions.signOut(second);
  sessions.remember(second, { ...login });
  assert.equal(sessions.homes()[1].name, undefined);
  assert.equal(sessions.tellSharedName(second, [first]), true);
});
