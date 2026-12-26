import "./own-lock.ts";

import assert from "node:assert/strict";
import test from "node:test";

import { homeURL, plainLAN } from "../../src/connection/home.ts";
import { advertisedHome } from "../../src/desktop/discovery.ts";
import { Homes } from "../../src/desktop/homes.ts";

test("prefer secure Home Assistant URLs and accept legacy announcements", () => {
  assert.deepEqual(
    advertisedHome("Name", [
      Buffer.from("location_name=Hallway = Home"),
      "internal_url=http://192.168.1.8:8123",
      "external_url=https://home.example",
    ]),
    {
      name: "Hallway = Home",
      home: "https://home.example/",
      only: "https://home.example/",
    },
  );
  assert.equal(
    advertisedHome("Home", ["base_url=http://homeassistant.local:8123"])?.home,
    "http://homeassistant.local:8123/",
  );
  assert.equal(
    advertisedHome("Home", [
      "internal_url=https://one.example",
      "external_url=https://two.example",
    ])?.home,
    "https://one.example/",
  );
});

test("reject unsafe advertisements and sanitize untrusted names", () => {
  for (const url of [
    "garbage",
    "http://example.org",
    "https://name:pw@example.org",
    "file:///tmp",
    "https://example.org/?token=value",
  ]) {
    assert.equal(advertisedHome("Home", ["internal_url=" + url]), undefined);
  }
  assert.equal(
    advertisedHome("Home", [
      "location_name=A\nB\u202e",
      "internal_url=https://example.org",
    ])?.name,
    "AB",
  );
});

test("limit plaintext network choices to private addresses", () => {
  for (const host of ["192.168.2.1", "172.16.0.4", "10.0.0.1", "home.local"]) {
    assert.ok(plainLAN(new URL(homeURL("http://" + host))));
  }
  for (const host of [
    "172.32.0.1",
    "192.167.1.1",
    "home.local.example.org",
    "10.1.2.3.example.org",
  ]) {
    assert.throws(() => homeURL("http://" + host));
  }
});

test("migrate an existing session, isolate same-name homes, and sign out independently", async () => {
  const first = {
    home: "https://one.example/",
    name: "Home",
    clientId: "one",
    refreshToken: "secret1",
  };
  let value: string | undefined = JSON.stringify(first);
  const homes = new Homes({
    async get() {
      return value;
    },
    async store(_, data) {
      value = data;
    },
    async delete() {
      value = undefined;
    },
  });
  assert.deepEqual(await homes.get(first.home), first);
  const second = "https://two.example/";
  await homes.update(second, {
    name: "Home",
    clientId: "two",
    refreshToken: "secret2",
  });
  assert.deepEqual(await homes.list(), [
    {
      home: second,
      name: "Home",
      chosenName: undefined,
      addresses: [second],
    },
    {
      home: first.home,
      name: "Home",
      chosenName: undefined,
      addresses: [first.home],
    },
  ]);
  assert.equal((await homes.get(second))?.refreshToken, "secret2");
  assert.equal(await homes.get("https://one.example/other/"), undefined);
  await homes.forget(second, "secret2");
  assert.deepEqual(await homes.get(first.home), first);
  assert.equal(await homes.get(second), undefined);
  await homes.forget(first.home, first.refreshToken);
  assert.equal(value, undefined);
});
