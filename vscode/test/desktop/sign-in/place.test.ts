import assert from "node:assert/strict";
import test from "node:test";

import { type Home, homeURL } from "../../../src/connection/home.ts";
import type { Homes } from "../../../src/desktop/homes.ts";
import { placeOf } from "../../../src/desktop/sign-in/place.ts";

test("finds a home that another window joins while this one looks", async () => {
  const from = "https://old.example/";
  const into = "https://new.example/";
  let joined: Record<string, string> = {};
  const homes = {
    list: async () => [{ home: into, addresses: [into, from] }],
    // The other window is done right here.
    async saved() {
      joined = { [from]: into };
      return [{ home: into }];
    },
  } as unknown as Homes;

  const place = await placeOf({ home: from }, homes, () => joined);
  assert.equal(place.home, into);
});

test("a new home at the former address of a saved one can be chosen again", async () => {
  const only = homeURL("https://moved.example/");
  const homes = {
    list: async () => [
      { home: only, addresses: [homeURL("https://now.example/")] },
    ],
    saved: async () => [],
  } as unknown as Homes;
  const place = (asked: Home) => placeOf(asked, homes, () => ({}));

  const chosen = await place({ home: only, only });
  assert.notEqual(chosen.home, only);
  assert.equal((await place(chosen)).only, only);
  // Its key alone was made up, so nothing is found by it.
  await assert.rejects(place({ home: chosen.home }));
});
