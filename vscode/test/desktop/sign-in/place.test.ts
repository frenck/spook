import assert from "node:assert/strict";
import test from "node:test";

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
