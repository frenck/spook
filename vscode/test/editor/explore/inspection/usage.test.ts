import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { usedIn } from "../../../../src/editor/explore/inspection/usage.ts";
import { evidenceRanges } from "../../../../src/editor/explore/xray/evidence.ts";

const id = "light.hall";
const device = "d".repeat(32);
function remote(files: unknown[]) {
  return {
    client: {
      result: { capabilities: ["editor.search"] },
      async request(type: string, { query }: { query: string }) {
        assert.equal(type, "spook/editor/search");
        assert.ok(query === id || query === device);
        return { files, truncated: true };
      },
    },
  } as unknown as Remote;
}
function file(kind: string, config: object) {
  return {
    kind,
    id: kind === "dashboard" ? "home" : kind + ".test",
    key: "home",
    revision: "r",
    config,
  };
}

test("Used in keeps one safe navigation target per saved document with literal evidence", async () => {
  const home = remote([
    file("automation", {
      alias: "Hall lights",
      description: "private",
      triggers: [{ trigger: "state", entity_id: id }],
      actions: [
        {
          action: "light.turn_on",
          target: { entity_id: id, device_id: device },
        },
      ],
    }),
    file("script", {
      alias: "Just text",
      sequence: [
        { action: "notify.notify", data: { message: id + " " + device } },
      ],
    }),
    file("dashboard", {
      title: "Home",
      views: [{ cards: [{ type: "light", entity: id }] }],
    }),
    file("scene", { name: "Lights out", entities: { [id]: "off" } }),
  ]);
  const result = await usedIn(home, id, false);
  assert.equal(result.truncated, true);
  assert.equal(result.mentions, 1, "the script names it in a text");
  assert.deepEqual(
    result.items.map((item) => item.label),
    ["Hall lights", "Home", "Lights out"],
  );
  assert.doesNotMatch(JSON.stringify(result), /private|turn_on/);
  assert.deepEqual((await usedIn(home, device, true)).items, [
    {
      ref: { kind: "automation", id: "automation.test" },
      kind: "automation",
      label: "Hall lights",
    },
  ]);
});

test("Used in follows a renamed script by its key, and leaves another script alone", async () => {
  const files = [
    {
      ...file("automation", {
        alias: "Caller",
        actions: [{ action: "script.wake" }],
      }),
      id: "automation.caller",
      key: "caller",
    },
    {
      ...file("automation", {
        alias: "Turns it on",
        actions: [
          { action: "script.turn_on", target: { entity_id: "script.morning" } },
        ],
      }),
      id: "automation.target",
      key: "target",
    },
    {
      ...file("automation", {
        alias: "Calls the other one",
        actions: [{ action: "script.morning" }],
      }),
      id: "automation.other",
      key: "other",
    },
  ];
  const home = {
    client: {
      result: { capabilities: ["editor.search"] },
      request: async (_type: string, { query }: { query: string }) => ({
        files: files.filter(({ config }) =>
          JSON.stringify(config).includes(query),
        ),
        truncated: false,
      }),
    },
  } as unknown as Remote;
  const used = async (id: string, action?: string | null) => {
    const { items, mentions, truncated } = await usedIn(
      home,
      id,
      false,
      action,
    );
    return { labels: items.map(({ label }) => label), mentions, truncated };
  };

  assert.deepEqual(await used("script.morning", "script.wake"), {
    labels: ["Caller", "Turns it on"],
    mentions: 0,
    truncated: false,
  });
  // Without a key nobody can say who calls it.
  assert.deepEqual(await used("script.morning", null), {
    labels: ["Turns it on"],
    mentions: 0,
    truncated: true,
  });
  assert.deepEqual(await used("script.wake", "script.night"), {
    labels: [],
    mentions: 0,
    truncated: false,
  });
});

test("Used in rejects invalid document identities and unnegotiated search", async () => {
  await assert.rejects(
    usedIn(remote([{ ...file("script", {}), id: "../bad" }]), id, false),
  );
  const home = remote([]);
  home.client.result.capabilities.length = 0;
  await assert.rejects(usedIn(home, id, false), /newer Spook/);
});

test("scene evidence points at the exact quoted member key", () => {
  const text = "name: light.hall\nentities:\n  'light.hall': off\n";
  const start = text.lastIndexOf(id);
  assert.deepEqual(evidenceRanges("scene", text, { kind: "entity", id }), [
    { start, end: start + id.length },
  ]);
});

test("scene searches require explicit server support and only apply to entities", async () => {
  const capabilities = ["editor.search"];
  const calls: unknown[] = [];
  const home = {
    client: {
      result: { capabilities },
      request: async (_type: string, params: unknown) => {
        calls.push(params);
        return { files: [], truncated: false };
      },
    },
  } as unknown as Remote;
  await usedIn(home, id, false);
  capabilities.push("editor.search_scenes");
  await usedIn(home, id, false);
  await usedIn(home, device, true);
  assert.deepEqual(calls, [
    { query: id },
    { query: id, include_scenes: true },
    { query: device },
  ]);
});

test("Used in reads saved labels without changing literal references", async () => {
  const sequence = [{ action: "light.turn_on", target: { entity_id: id } }];
  const home = remote([
    file("script", { alias: "Wake", sequence }),
    file("automation", { alias: "  ", actions: sequence }),
    file("dashboard", {
      title: 42,
      views: [{ cards: [{ type: "light", entity: id }] }],
    }),
    file("scene", { entities: { [id]: "off" } }),
  ]);
  assert.deepEqual(
    (await usedIn(home, id, false)).items.map((item) => item.label),
    ["automation.test", "home", "scene.test", "Wake"],
  );
  const text = `sequence:
  - action: light.turn_on
    target:
      entity_id: "${id}"
  - variables:
      on: "{{ is_state('${id}', 'on') }}"
`;
  assert.deepEqual(
    evidenceRanges("script", text, { kind: "entity", id }),
    [text.indexOf(id), text.lastIndexOf(id)].map((start) => ({
      start,
      end: start + id.length,
    })),
  );
});
