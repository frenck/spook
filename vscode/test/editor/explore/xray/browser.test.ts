import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import type { Relationship } from "../../../../src/editor/explore/xray/relationships.ts";
import { answerLists, type List } from "../quick-pick.ts";
import { browseXray, window } from "../quick-pick-host.ts";

const lamp = "light.hall";
const automation = "automation.hall";
const remote = {
  client: {
    result: { capabilities: ["xray.browse"] },
    async request(type: string, { entity_id }: { entity_id?: string }) {
      if (type === "spook/xray/reach")
        return { place: { id: automation }, entities: [{ entity_id: lamp }] };
      return {
        thing: { entity_id },
        uses: {
          automation: [{ id: automation, entities: [lamp] }],
          dashboard: [{ id: "hall-overview", entities: [lamp] }],
        },
      };
    },
  },
} as unknown as Remote;

type Item = { action?: string; link?: Relationship };

test("follow dependencies in either direction, return to a previous focus and inspect it", async () => {
  const steps = [automation, lamp, "back", "inspect"];
  const titles: string[] = [];
  answerLists(window, (items: Item[], { title }) => {
    titles.push(title!);
    const step = steps.shift();
    assert.ok(step);
    const selected = items.find(
      (item) => item.action === step || item.link?.target.id === step,
    );
    assert.ok(selected);
    return selected;
  });
  assert.equal(await browseXray(remote, lamp, () => true), automation);
  assert.deepEqual(
    titles.map((t) => t.split(" · ").at(-1)),
    [lamp, automation, lamp, automation],
  );
});

test("cancel and stale home changes cannot hand off a selection", async () => {
  answerLists(window, () => undefined);
  assert.equal(await browseXray(remote, lamp, () => true), undefined);
  let current = true;
  answerLists(window, (items: Item[]) => {
    current = false;
    return items.find((item) => item.action === "inspect");
  });
  assert.equal(await browseXray(remote, lamp, () => current), undefined);
});

test("open a dashboard consumer by its URL path only", async () => {
  answerLists(window, (items: Item[]) =>
    items.find((item) => item.link?.target.kind === "dashboard"),
  );
  const paths: string[] = [];
  await browseXray(
    remote,
    lamp,
    () => true,
    undefined,
    async (path) => paths.push(path),
  );
  assert.deepEqual(paths, ["hall-overview"]);
});

test("X-ray passes only relationship counts to the chat draft", async () => {
  answerLists(window, (items: Item[]) =>
    items.find((row) => row.action === "explain"),
  );
  const summary: string[] = [];
  await browseXray(
    remote,
    lamp,
    () => true,
    undefined,
    undefined,
    async (counts) => {
      summary.push(...counts);
    },
  );
  assert.deepEqual(summary, ["Entity", "Used by ×2"]);
});

test("browsing offers to try again and only says none after a complete answer", async () => {
  const answers = [
    new Error("lost"),
    { not_read: { disabled: { script: 1 } } },
    {},
  ];
  const home = {
    client: {
      result: { capabilities: ["xray.browse"] },
      async request(type: string) {
        if (type === "spook/xray/reach") return { place: { id: automation } };
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { thing: { entity_id: automation }, uses: {}, ...answer };
      },
    },
  } as unknown as Remote;
  const seen: string[] = [];
  answerLists(window, (items: Item[], { placeholder }) => {
    seen.push(placeholder!);
    return items.find((item) => item.action === "again");
  });
  await browseXray(home, automation, () => true);
  assert.deepEqual(seen, [
    "Spook could not read what uses this.",
    "Nothing found in what Spook could read.",
    "No relationships found",
  ]);
});

test("browsing says it when the connection is lost while reading", async () => {
  answerLists(window, () => assert.fail("There is nothing to pick from"));
  let current = true;
  let told = 0;
  const home = {
    client: {
      result: { capabilities: ["xray.browse"] },
      async request() {
        current = false;
        throw new Error("disconnected");
      },
    },
  } as unknown as Remote;
  await browseXray(
    home,
    lamp,
    () => current,
    undefined,
    undefined,
    undefined,
    () => told++,
  );
  assert.equal(told, 1);
});

test("browsing shows what something uses before what uses it", async () => {
  const home = {
    client: {
      result: { capabilities: ["xray.browse"] },
      async request(type: string) {
        return type === "spook/xray/reach"
          ? { place: { id: automation }, entities: [{ entity_id: lamp }] }
          : {
              thing: { entity_id: automation },
              uses: { script: [{ id: "script.dawn", entities: [automation] }] },
            };
      },
    },
  } as unknown as Remote;
  let ids: (string | undefined)[] = [];
  answerLists(window, (items: Item[]) => {
    ids = items.flatMap(({ link }) => (link ? [link.target.id] : []));
  });
  await browseXray(home, automation, () => true);
  assert.deepEqual(ids, [lamp, "script.dawn"]);
});

test("browsing does not say that a light needs nothing", async () => {
  const home = {
    client: {
      result: { capabilities: ["xray.browse"] },
      request: async () => ({ thing: { entity_id: lamp }, uses: {} }),
    },
  } as unknown as Remote;
  let said: string | undefined;
  answerLists(window, (items: Item[], { placeholder }) => {
    said = placeholder;
    // Asking again gives the same answer.
    assert.ok(!items.some(({ action }) => action === "again"));
  });
  await browseXray(home, lamp, () => true);
  assert.equal(said, "Nothing found in what Spook could read.");
});

test("Back finds the row and the search as they were left", async () => {
  let gone = false;
  const home = {
    client: {
      result: { capabilities: ["xray.browse"] },
      request: async (type: string, { entity_id }: { entity_id?: string }) =>
        type === "spook/xray/reach"
          ? { place: { id: automation }, entities: [{ entity_id: lamp }] }
          : {
              thing: { entity_id },
              uses: {
                automation: gone ? [] : [{ id: automation, entities: [lamp] }],
                dashboard: [{ id: "hall-overview", entities: [lamp] }],
              },
            },
    },
  } as unknown as Remote;
  const chosen = ({ activeItems: [row] }: List) =>
    (row as Item | undefined)?.link?.target.id;

  for (const disappears of [false, true]) {
    gone = false;
    const starts: unknown[] = [];
    answerLists(window, (items: Item[], list) => {
      starts.push([list.value, chosen(list)]);
      switch (starts.length) {
        case 1:
          list.value = "hall";
          return items.find(({ link }) => link?.target.id === automation);
        case 2:
          gone = disappears;
          return items.find(({ action }) => action === "back");
      }
    });
    await browseXray(home, lamp, () => true);
    assert.deepEqual(starts, [
      ["", undefined],
      ["", undefined],
      ["hall", disappears ? undefined : automation],
    ]);
  }
});
