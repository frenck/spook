import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { type Home, studioHome } from "../../src/connection/home.ts";
import {
  cleanName,
  hasName,
  homeAddress,
  homeName,
  homeNameAndAddress,
  knowConnectedHome,
  knowSavedHomes,
  nameBesideAddress,
  onHomeNames,
  sameNamed,
} from "../../src/connection/home-name.ts";

const first = "https://first.example/";
const second = "https://second.example/";
const third = "https://third.example/";

// Nothing is known, also not from the test before.
beforeEach(() => {
  const homes = [first, second, third, studioHome];
  knowSavedHomes(homes.map((home) => ({ home })));
  for (const home of homes) knowConnectedHome({ home });
  knowSavedHomes([]);
});

const names = () => [homeName(first), homeName(second)];

test("one home is called by its name, wherever that name comes from", () => {
  assert.equal(homeName(first), "first.example");
  assert.equal(hasName(first), false);

  knowSavedHomes([{ home: first, name: "Cabin" }]);
  assert.equal(homeName(first), "Cabin");
  assert.equal(hasName(first), true);

  // The home got another name since it was saved.
  knowConnectedHome({ home: first, name: "Lake House" });
  assert.equal(homeName(first), "Lake House");

  // What somebody chose here wins from both.
  knowSavedHomes([{ home: first, name: "Cabin", chosenName: "Mine" }]);
  assert.equal(homeName(first), "Mine");
  assert.equal(homeName({ home: first, name: "Lake House" }), "Mine");

  assert.equal(homeNameAndAddress(first), "Mine (first.example)");
  assert.equal(homeNameAndAddress(second), "second.example");
  assert.equal(homeName("not an address"), "Invalid Home Assistant address");
});

// Every order in which two homes with one name can come and go.
const saved = {
  first: { home: first, name: "Home" },
  second: { home: second, name: "Home" },
};
const both = ["Home (first.example)", "Home (second.example)"];

for (const [one, other] of [
  ["first", "second"],
  ["second", "first"],
] as const) {
  test(`the address comes and goes when ${one} is saved before ${other}`, () => {
    knowSavedHomes([saved[one]]);
    assert.equal(homeName(saved[one].home), "Home");
    knowSavedHomes([saved[one], saved[other]]);
    assert.deepEqual(names(), both);

    for (const gone of [one, other] as const) {
      const left = gone === one ? other : one;
      knowSavedHomes([saved[left]]);
      assert.equal(homeName(saved[left].home), "Home");
      knowSavedHomes([saved[left], saved[gone]]);
      assert.deepEqual(names(), both);
    }
  });

  test(`renaming ${one} of two takes the address from both, and brings it back`, () => {
    const list = (chosenName?: string) =>
      knowSavedHomes([{ ...saved[one], chosenName }, saved[other]]);
    list("Cabin");
    assert.equal(homeName(saved[one].home), "Cabin");
    assert.equal(homeName(saved[other].home), "Home");
    list();
    assert.deepEqual(names(), both);

    // Its new name can be one that is taken as well.
    knowSavedHomes([
      { ...saved[one], chosenName: "Cabin" },
      { ...saved[other], chosenName: "Cabin" },
    ]);
    assert.deepEqual(names(), [
      "Cabin (first.example)",
      "Cabin (second.example)",
    ]);
    knowSavedHomes([{ ...saved[one], chosenName: "Cabin" }]);
    assert.equal(homeName(saved[one].home), "Cabin");
  });
}

test("a home that is only connected counts, until another one takes its place", () => {
  knowSavedHomes([saved.first]);
  knowConnectedHome({ home: second, name: "Home" });
  assert.deepEqual(names(), both);

  knowConnectedHome({ home: third, name: "Barn" });
  assert.equal(homeName(first), "Home");
  assert.equal(homeName(third), "Barn");
});

test("a forgotten home takes its name along, also when it was connected", () => {
  knowSavedHomes([saved.first, saved.second]);
  knowConnectedHome({ home: second, name: "Home" });
  knowSavedHomes([saved.first]);
  assert.equal(homeName(first), "Home");
  assert.equal(homeName(second), "second.example");
  assert.deepEqual(sameNamed(first), []);
});

test("names somebody reads as the same are the same", () => {
  for (const name of ["HOME", "Ｈｏｍｅ", " Home ", "Ho\u200bme", "Home\n"]) {
    knowSavedHomes([saved.first, { home: second, name }]);
    assert.deepEqual(sameNamed(first), [second], JSON.stringify(name));
  }
  knowSavedHomes([saved.first, { home: second, name: "Home 2" }]);
  assert.deepEqual(sameNamed(first), []);
});

test("a host that is not enough brings the rest of the address", () => {
  const port = "https://proxy.example:8443/";
  const path = "https://proxy.example/cabin/";
  const root = "https://proxy.example/";
  knowSavedHomes([{ home: path, name: "Home" }]);
  assert.equal(homeAddress(path), "proxy.example");

  // The same host, reached in two ways.
  const local = "https://home.local/";
  const plain = "http://home.local/";
  const homes = [port, path, root, local, plain];
  knowSavedHomes(homes.map((home) => ({ home, name: "Home" })));
  const all = homes.map((home) => homeName(home));
  assert.equal(new Set(all).size, homes.length, all.join(", "));
  assert.equal(homeName(port), "Home (proxy.example:8443)");
  assert.match(homeName(path), /cabin/);
  assert.match(homeName(plain), /http:/);

  // Homes without any name are told apart too.
  knowSavedHomes(homes.map((home) => ({ home })));
  assert.equal(new Set(homes.map((home) => homeName(home))).size, homes.length);
});

test("a home without a name next to one that is called like its address", () => {
  knowSavedHomes([{ home: first }, { home: second, name: "first.example" }]);
  assert.equal(homeName(first), "first.example");
  assert.equal(homeName(second), "first.example (second.example)");
});

test("a name is text from outside, and stays text", () => {
  for (const [name, clean] of [
    ["  Lake\r\nHouse\t2 ", "Lake House 2"],
    ["\u202eemoH\u2066", "emoH"],
    ["a\u0000b\u009bc", "abc"],
    ["   \n ", ""],
    [undefined, ""],
    [42, ""],
  ] as const)
    assert.equal(cleanName(name), clean, JSON.stringify(name));

  // Two that become an icon together, or after the first one is taken away.
  for (const name of [
    "$(trash)",
    "$$((trash)",
    "$\u200b(trash)",
    "$$$(((x)",
    "$$(( x",
  ]) {
    assert.doesNotMatch(cleanName(name), /\$\(/, JSON.stringify(name));
    for (const entry of [
      { home: first, name },
      { home: first, chosenName: name },
    ] satisfies Home[]) {
      knowSavedHomes([entry]);
      assert.doesNotMatch(homeName(first), /\$\(/);
    }
  }

  // Without anything to read, it is not a name.
  knowSavedHomes([{ home: first, name: "\u200b\u202e", chosenName: "\n" }]);
  assert.equal(homeName(first), "first.example");
});

test("a long name gives way, and the address stays", () => {
  const name = "Holiday ".repeat(40).trim();
  knowSavedHomes([
    { home: first, name },
    { home: second, name },
  ]);
  const label = homeName(first, 20);
  assert.match(label, /^Holiday .*… \(first\.example\)$/);
  assert.ok(label.length < 40, label);
  knowSavedHomes([{ home: first, name }]);
  assert.ok(homeName(first, 20).length <= 20);
});

test("Studio Code Server never shows its made up address", () => {
  assert.equal(homeName(studioHome), "Studio Code Server");
  knowConnectedHome({ home: studioHome, name: "Home" });
  knowSavedHomes([saved.first]);
  assert.equal(homeName(studioHome), "Home (Studio Code Server)");
  assert.equal(nameBesideAddress(studioHome), "Home");
});

test("who follows the names hears about every change, and only about changes", () => {
  let told = 0;
  const following = onHomeNames(() => told++);
  knowSavedHomes([saved.first]);
  knowSavedHomes([{ ...saved.first }]);
  assert.equal(told, 1);
  knowConnectedHome(saved.first);
  knowConnectedHome(saved.first);
  assert.equal(told, 2);
  knowSavedHomes([]);
  assert.equal(told, 3);
  following.dispose();
  knowSavedHomes([saved.first]);
  assert.equal(told, 3);
});
