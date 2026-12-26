import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { ConnectionDeps } from "../../../src/desktop/connections/manage.ts";
import type { SavedHome } from "../../../src/desktop/homes.ts";
import { fakeModule, fakeVscode } from "../../fake-vscode.ts";
import { turns as flush } from "../../wait-for.ts";
import { at, dialogs, secretStorage } from "../street.ts";

const { window } = fakeVscode({ window: { state: { focused: true } } });
// The lock between windows is a real file, and the clock of these tests does
// not wait for that.
fakeModule("./home-lock.ts", {
  withHomeLock: (change: () => unknown) => change(),
});
const { addressOffer } =
  await import("../../../src/desktop/connections/offer-address.ts");
const { asking } = await import("../../../src/connection/open-questions.ts");
const { Homes } = await import("../../../src/desktop/homes.ts");

const local = at("http://192.168.1.10:8123/");
const link = at("https://abc123.ui.nabu.casa/");
const tailscale = at("http://100.101.102.103:8123/");
const others = [
  at("http://homeassistant.local:8123/"),
  at("https://homeassistant.local/"),
  at("https://192.168.1.10:8123/"),
];

const question =
  "Home can also be reached at abc123.ui.nabu.casa. Add it, and Spook connects from elsewhere too.";

function setup(
  t: TestContext,
  {
    suggested = [...others, tailscale, link],
    saved = {},
  }: { suggested?: Address[]; saved?: Partial<SavedHome> } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  window.state.focused = true;
  const homes = new Homes(
    secretStorage([
      {
        home: local,
        name: "Home",
        clientId: "client",
        refreshToken: "token",
        ...saved,
      },
    ]),
  );
  const remote = () => ({ home: local, address: local }) as unknown as Remote;
  const sent: string[] = [];
  const h = {
    ...dialogs(window),
    homes,
    sent,
    current: remote() as Remote | undefined,
    addresses: async () => (await homes.get(local))!.addresses,
    // Connecting once more, and everything that comes after it.
    async connect() {
      h.current = remote();
      offer.later(h.current);
      await h.wait();
    },
    async wait() {
      t.mock.timers.tick(30_000);
      await flush();
    },
  };
  const offer = addressOffer({
    homes,
    current: () => h.current,
    suggestions: () => suggested,
    prove: async (address: Address) => void sent.push("prove " + address),
    ui: {
      confirmAddress: async (_: unknown, address: Address) =>
        sent.push("confirm " + address) > 0,
      looking: (_: unknown, work: () => Promise<void>) => work(),
    },
  } as unknown as ConnectionDeps);
  t.after(() => offer.dispose());
  return h;
}

test("a home that is only saved for at home is offered its other address, once", async (t) => {
  const h = setup(t);
  await h.connect();
  assert.deepEqual(h.asked, [
    { message: question, detail: "", buttons: ["Add Address", "Not Now"] },
  ]);
  // It was closed, and nothing went anywhere.
  assert.deepEqual([h.sent, await h.addresses()], [[], undefined]);

  await h.connect();
  assert.equal(h.asked.length, 1);
});

test("adding it goes the way of the menu", async (t) => {
  const h = setup(t);
  h.answers.push("Add Address");
  await h.connect();
  assert.deepEqual(h.sent, ["confirm " + link, "prove " + link]);
  assert.deepEqual(await h.addresses(), [local, link]);
});

test("HTTPS on its own network does not help elsewhere", async (t) => {
  const h = setup(t, { saved: { addresses: [others[1], others[2]] } });
  await h.connect();
  assert.equal(h.asked.length, 1);
});

test("without HTTPS, an address in Tailscale is offered", async (t) => {
  const h = setup(t, { suggested: [...others, tailscale] });
  await h.connect();
  assert.match(h.asked[0].message, /reached at 100\.101\.102\.103:8123\./);
});

for (const [what, options] of [
  ["only knows addresses on its own network", { suggested: others }],
  ["is saved with Tailscale", { saved: { addresses: [local, tailscale] } }],
  ["is saved with one elsewhere", { saved: { addresses: [link] } }],
  // Another window did it.
  ["was offered one already", { saved: { offeredAddress: true } }],
] as const)
  test(`a home that ${what} is offered nothing`, async (t) => {
    const h = setup(t, options as Parameters<typeof setup>[1]);
    await h.connect();
    assert.deepEqual(h.asked, []);
  });

test("it waits while Spook asks something else, or nobody looks", async (t) => {
  const h = setup(t);
  let answer!: () => void;
  void asking(new Promise<void>((resolve) => (answer = resolve)));
  await h.connect();
  assert.equal(h.asked.length, 0);

  answer();
  window.state.focused = false;
  await h.wait();
  assert.equal(h.asked.length, 0);

  window.state.focused = true;
  await h.wait();
  assert.equal(h.asked.length, 1);
});

test("an address of another saved home is not offered", async (t) => {
  const h = setup(t);
  await h.homes.update(link, { clientId: "client", refreshToken: "other" });
  await h.connect();
  assert.deepEqual(h.asked, []);
});

test("a home that is not connected any more, or not saved, gets no offer", async (t) => {
  const h = setup(t);
  const asked = h.connect();
  h.current = undefined;
  await asked;
  assert.equal((await h.homes.get(local))!.offeredAddress, undefined);

  await h.homes.forget(local, "token");
  await h.connect();
  assert.deepEqual(h.asked, []);
});
