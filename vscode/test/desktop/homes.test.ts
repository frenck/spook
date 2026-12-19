import assert from "node:assert/strict";
import test from "node:test";
import { cleanName, Homes, maxNameLength } from "../../src/desktop/homes.ts";

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    async get(key: string) {
      return values.get(key);
    },
    async store(key: string, value: string) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
  };
}

const kitchen = { clientId: "client", refreshToken: "kitchen-token" };
const garage = { clientId: "client", refreshToken: "garage-token" };

test("clean names to one short visible line", () => {
  assert.equal(cleanName("  Beach\n  house​ "), "Beach house");
  assert.equal(cleanName(" \t "), undefined);
  assert.equal(cleanName("x".repeat(100))?.length, maxNameLength);
});

test("rename keeps the session and its place", async () => {
  const secrets = storage();
  const homes = new Homes(secrets);
  await homes.update("https://garage.example/", { ...garage, name: "Garage" });
  await homes.update("https://kitchen.example/", kitchen);

  assert.equal(
    await homes.rename("https://garage.example/", " Workshop "),
    true,
  );
  assert.deepEqual(await homes.list(), [
    { home: "https://kitchen.example/", name: undefined },
    { home: "https://garage.example/", name: "Workshop" },
  ]);
  assert.equal(
    (await homes.get("https://garage.example/"))?.refreshToken,
    "garage-token",
  );

  assert.equal(await homes.rename("https://garage.example/", ""), true);
  assert.equal((await homes.get("https://garage.example/"))?.name, undefined);
  assert.equal(await homes.rename("https://missing.example/", "Nope"), false);
});

test("forget removes one session and leaves drafts alone", async () => {
  const secrets = storage({ "spook.draft.abc": "{}" });
  const homes = new Homes(secrets);
  await homes.update("https://garage.example/", garage);
  await homes.update("https://kitchen.example/", kitchen);

  const forgotten = await homes.forget("https://kitchen.example/");
  assert.equal(forgotten?.refreshToken, "kitchen-token");
  assert.deepEqual(
    (await homes.list()).map((entry) => entry.home),
    ["https://garage.example/"],
  );
  assert.equal(await homes.forget("https://kitchen.example/"), undefined);

  await homes.forget("https://garage.example/");
  assert.equal(secrets.values.has("spook.session"), false);
  assert.equal(secrets.values.get("spook.draft.abc"), "{}");
});
