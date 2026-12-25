import assert from "node:assert/strict";
import test from "node:test";

import type { Memento } from "vscode";

import { homeURL } from "../../src/connection/home.ts";
import {
  homeAddress,
  homeName,
  knowConnectedHome,
  knowJoinedHomes,
  knowSavedHomes,
  whereIs,
} from "../../src/connection/home-name.ts";
import {
  forgetJoined,
  joinedHomes,
  moveWorkspaceLinks,
  rememberJoined,
} from "../../src/connection/joined.ts";

const [first, second, third] = ["first", "second", "third"].map((name) =>
  homeURL(`https://${name}.example/`),
);

function memento(entries: [string, unknown][] = []) {
  const values = new Map(entries);
  return Object.assign(
    {
      get: (key: string) => values.get(key),
      update: async (key: string, value: unknown) =>
        void values.set(key, value),
      keys: () => [...values.keys()],
    } as unknown as Pick<Memento, "get" | "update" | "keys">,
    { values },
  );
}

test("a home that joined twice leads to the last one, until that is forgotten", async () => {
  const state = memento();
  await rememberJoined(state, first, second);
  await rememberJoined(state, second, third);
  assert.deepEqual(joinedHomes(state), { [first]: third, [second]: third });

  await forgetJoined(state, second);
  assert.deepEqual(joinedHomes(state), { [first]: third, [second]: third });
  await forgetJoined(state, third);
  assert.deepEqual(joinedHomes(state), {});
});

test("a workspace finds its home under the new key, and keeps the rest", () => {
  const state = memento([
    ["spook.connectedHome", first],
    ["spook.configurationHome:file:///one", first],
    ["spook.configurationHome:file:///two", third],
    ["spook.other", first],
  ]);
  moveWorkspaceLinks(state, { [first]: second });
  assert.deepEqual(Object.fromEntries(state.values), {
    "spook.connectedHome": second,
    "spook.configurationHome:file:///one": second,
    "spook.configurationHome:file:///two": third,
    "spook.other": first,
  });
});

test("a home keeps one address in texts, and is where it is connected", () => {
  knowSavedHomes([{ home: first, name: "Home", addresses: [second, first] }]);
  knowConnectedHome({ home: first, name: "Home", address: second });
  assert.equal(homeAddress(first), "first.example");
  assert.equal(whereIs(first), second);

  // Without the address it was first known by, its first one takes over.
  knowSavedHomes([{ home: first, name: "Home", addresses: [second, third] }]);
  assert.equal(homeAddress(first), "second.example");
  knowConnectedHome({ home: third, name: "Shed", address: third });
  assert.equal(whereIs(first), second);
});

test("what stayed under the old key reads as the home by its old address", () => {
  knowSavedHomes([{ home: second, name: "Home", addresses: [second, first] }]);
  knowJoinedHomes({ [first]: second });
  assert.equal(homeName(first), "Home (first.example)");
  assert.equal(homeName(second), "Home");
  knowJoinedHomes({});
});
