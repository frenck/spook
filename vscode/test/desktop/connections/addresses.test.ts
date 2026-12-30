import "../own-lock.ts";

import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import { HomeProblem } from "../../../src/connection/home-problem.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type {
  AddressAction,
  AddressChoice,
} from "../../../src/desktop/connections/addresses.ts";
import {
  type ConnectionDeps,
  manageHomes,
} from "../../../src/desktop/connections/manage.ts";
import { Homes, type SavedHome } from "../../../src/desktop/homes.ts";
import { at, secretStorage } from "../street.ts";

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const third = at("https://third.example/");
const told = { id: "1", who: "lee", start: "2", address: local };

type Step = AddressChoice | undefined;

async function setup(
  steps: Step[],
  {
    actions = [],
    saved = {},
    connected = undefined as Address | undefined,
    reaches = undefined as Address | undefined,
    typed = undefined as Address | undefined,
    sure = true,
    anyway = false,
    prove = async () => {},
    // Whether the person has something that gets Spook past what is there.
    past = async () => false,
    others = [],
    // Another window, while somebody reads a question or a list.
    meanwhile = async (_: Homes): Promise<unknown> => undefined,
  }: {
    actions?: AddressAction[];
    saved?: Partial<SavedHome>;
    connected?: Address;
    reaches?: Address;
    typed?: Address;
    sure?: boolean;
    anyway?: boolean;
    prove?: () => Promise<void>;
    past?: () => Promise<boolean>;
    others?: SavedHome[];
    meanwhile?: (homes: Homes) => Promise<unknown>;
  } = {},
) {
  const homes = new Homes(
    secretStorage([
      {
        home: local,
        addresses: [local, outside],
        clientId: "client",
        refreshToken: "token",
        told,
        ...saved,
      },
      ...others,
    ]),
  );
  const remote = (address: Address) =>
    ({ home: local, address }) as unknown as Remote;
  let current = connected && remote(connected);
  const lists: object[] = [];
  const places: object[] = [];
  const said: string[] = [];
  const order: string[] = [];
  const asked: object[] = [];
  const deps = {
    homes,
    ui: {
      pickHome: async (list) => list[0],
      pickAction: async (_, addressable) =>
        addressable ? "addresses" : undefined,
      askName: async () => undefined,
      async pickAddress(_, known) {
        lists.push(known);
        return steps.shift();
      },
      async pickAddressAction(_, place) {
        places.push(place);
        await meanwhile(homes);
        return actions.shift();
      },
      askAddress: async () => typed,
      async confirmAddress(_, address) {
        order.push("confirm " + address);
        await meanwhile(homes);
        return sure;
      },
      async confirmUnseen(address) {
        order.push("anyway " + address);
        return anyway;
      },
      async offerWayPast(message, { address, ways }, getPast) {
        order.push(message);
        return getPast(ways[0], address);
      },
      looking: async (_, work) => work(),
      info: (message) => void said.push(message),
      warn: (message) => void said.push(message),
    },
    current: () => current,
    async connect(requested) {
      asked.push(requested);
      if (connected) await meanwhile(homes);
      if (reaches) current = remote(reaches);
      return reaches ? current : undefined;
    },
    async getPast(way, address) {
      order.push(way + " " + address);
      return past();
    },
    suggestions: () => [local, third],
    async prove(address: Address) {
      order.push("prove " + address);
      await prove();
    },
  } satisfies Partial<ConnectionDeps> as unknown as ConnectionDeps;
  await manageHomes(deps);
  return {
    homes,
    lists,
    places,
    said,
    order,
    asked,
    saved: (await homes.get(local))!,
  };
}

test("only a home that said which one it is has addresses to manage", async () => {
  const h = await setup([undefined], { saved: { told: undefined } });
  assert.deepEqual(h.lists, []);
});

test("the list says where this window is, and what the home suggests", async () => {
  const h = await setup([undefined], { connected: outside });
  assert.deepEqual(h.lists, [
    { addresses: [local, outside], now: outside, suggested: [third] },
  ]);
  assert.deepEqual(h.saved.addresses, [local, outside]);
});

test("ordering while connected changes the order and nothing else", async () => {
  const h = await setup([{ address: outside }, { address: outside }], {
    actions: ["up", "down"],
    connected: local,
  });
  assert.deepEqual(h.places, [
    { connected: false, first: false, last: true },
    { connected: false, first: true, last: false },
  ]);
  assert.deepEqual(
    h.lists.map((list) => (list as { addresses: Address[] }).addresses),
    [
      [local, outside],
      [outside, local],
      [local, outside],
    ],
  );
  assert.deepEqual(h.asked, []);
});

test("connecting through one address asks for that one", async () => {
  const h = await setup([{ address: outside }], { actions: ["connect"] });
  assert.deepEqual(h.asked, [{ home: local, only: outside }]);
});

test("nothing is sent to a new address before somebody confirmed it", async () => {
  const no = await setup([{ add: true, address: third }], { sure: false });
  assert.deepEqual(no.order, ["confirm " + third]);
  assert.deepEqual(no.saved.addresses, [local, outside]);

  const yes = await setup([{ add: true }], { typed: third });
  assert.deepEqual(yes.order, ["confirm " + third, "prove " + third]);
  assert.deepEqual(yes.saved.addresses, [local, outside, third]);
});

test("an address that is not this home is not added", async () => {
  const h = await setup([{ add: true, address: third }], {
    anyway: true,
    prove: async () => {
      throw new HomeProblem("unproven", "Not your home");
    },
  });
  assert.deepEqual(h.said, ["Not your home"]);
  assert.deepEqual(h.saved.addresses, [local, outside]);
});

test("something in front of an address can get what it asks for", async () => {
  const past = { address: third, ways: ["certificate" as const] };
  for (const has of [true, false]) {
    let waits = true;
    const h = await setup([{ add: true, address: third }], {
      anyway: true,
      async prove() {
        if (waits) throw new HomeProblem("in_the_way", "It asks", past);
      },
      async past() {
        waits = !has;
        return has;
      },
    });
    const prove = "prove " + third;
    assert.deepEqual(h.order.slice(1), [
      ...[prove, "It asks", "certificate " + third],
      ...(has ? [prove] : []),
    ]);
    assert.equal(h.saved.addresses!.includes(third), has);
    assert.equal(h.saved.unproven, undefined);
  }
});

test("a certificate and headers are of one address, and show the list again", async () => {
  const h = await setup([{ address: outside }, { address: outside }], {
    actions: ["certificate", "headers"],
  });
  assert.deepEqual(h.order, ["certificate " + outside, "headers " + outside]);
  assert.equal(h.lists.length, 3);
});

test("an address where nobody is now takes one more question", async () => {
  for (const anyway of [true, false]) {
    const h = await setup([{ add: true, address: third }], {
      anyway,
      prove: async () => {
        throw new TypeError("fetch failed");
      },
    });
    assert.equal(h.order.at(-1), "anyway " + third);
    assert.equal(h.saved.addresses!.includes(third), anyway);
  }
});

test("an address of another home here is not added to this one", async () => {
  const other = { home: third, clientId: "c", refreshToken: "r" };
  const h = await setup([{ add: true, address: third }], { others: [other] });
  assert.match(h.said[0], /Connect to that home/);
  assert.deepEqual(h.order, []);
  const same = await setup([{ add: true }], { typed: outside });
  assert.match(same.said[0], /already has this address/);
});

test("the last address stays, as there is Forget for that", async () => {
  const h = await setup([{ address: local }], {
    actions: ["remove"],
    saved: { addresses: undefined },
  });
  assert.match(h.said[0], /only address of/);
  assert.equal(h.saved.addresses, undefined);
  assert.equal(h.lists.length, 2);
});

test("removing an address that is not in use leaves the connection alone", async () => {
  const h = await setup([{ address: outside }], {
    actions: ["remove"],
    connected: local,
  });
  assert.deepEqual(h.saved.addresses, [local]);
  assert.deepEqual(h.asked, []);
});

test("removing the address in use goes on through another one, or leaves it", async () => {
  const moved = await setup([{ address: local }], {
    actions: ["remove"],
    connected: local,
    reaches: outside,
    saved: { allowsHTTP: [local] },
  });
  assert.deepEqual(moved.asked, [{ home: local, except: [local] }]);
  assert.deepEqual(moved.saved.addresses, [outside]);
  assert.equal(moved.saved.allowsHTTP, undefined);

  const stuck = await setup([{ address: local }], {
    actions: ["remove"],
    connected: local,
    saved: { allowsHTTP: [local] },
  });
  assert.deepEqual(stuck.saved.addresses, [local, outside]);
  assert.deepEqual(stuck.saved.allowsHTTP, [local]);
  assert.match(stuck.said[0], /does not answer at another address now/);
});

const fourth = at("https://fourth.example/");
const another = (homes: Homes) => homes.addAddress(local, "token", fourth);

test("adding, moving and removing keep what another window did meanwhile", async () => {
  const added = await setup([{ add: true, address: third }], {
    meanwhile: another,
  });
  assert.deepEqual(added.saved.addresses, [local, outside, fourth, third]);

  const removed = await setup([{ address: outside }], {
    actions: ["remove"],
    meanwhile: another,
  });
  assert.deepEqual(removed.saved.addresses, [local, fourth]);

  // One that went meanwhile does not come back.
  const moved = await setup([{ address: local }], {
    actions: ["down"],
    saved: { addresses: [local, outside, third] },
    meanwhile: (homes) => homes.removeAddress(local, "token", third),
  });
  assert.deepEqual(moved.saved.addresses, [outside, local]);
});

test("an address that has to stay leaves the rest of the list alone", async () => {
  let once = 0;
  const h = await setup([{ address: local }], {
    actions: ["remove"],
    connected: local,
    saved: { unproven: [local] },
    meanwhile: async (homes) => once++ && another(homes),
  });
  assert.deepEqual(h.saved.addresses, [local, outside, fourth]);
  assert.deepEqual(h.saved.unproven, [local, fourth]);
});

test("only an address that proved itself is trusted from the start", async () => {
  const seen = await setup([{ add: true, address: third }]);
  assert.equal(seen.saved.unproven, undefined);
  const unseen = await setup([{ add: true, address: third }], {
    anyway: true,
    prove: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.deepEqual(unseen.saved.unproven, [third]);
});

test("a home without an address can get one", async () => {
  const h = await setup([{ add: true, address: third }], {
    saved: { addresses: [] },
  });
  assert.deepEqual(h.saved.addresses, [third]);
});
