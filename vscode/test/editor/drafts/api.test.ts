import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import { type Remote, Session } from "../../../src/connection/session.ts";
import { documentItems, editorAPI } from "../../../src/editor/drafts/api.ts";
import { Draft, entityReference } from "../../../src/editor/drafts/draft.ts";

function fixture(
  home: string,
  capabilities = ["automation.open", "automation.save"],
  respond: (type: string) => unknown = () => ({}),
) {
  const calls: unknown[] = [];
  let closed = false;
  const remote: Remote = {
    home,
    address: home as Address,
    name: "Home",
    client: {
      homeassistant: "2026.12.2",
      result: { reason: null, version: "6.1.3", protocol: 1, capabilities },
      async request<T>(type: string, fields?: Record<string, unknown>) {
        calls.push({ type, fields });
        return respond(type) as T;
      },
      async subscribe() {
        throw new Error("Unexpected subscription");
      },
      close() {
        closed = true;
      },
    },
  };
  return { remote, calls, closed: () => closed };
}

test("a draft cannot follow the connection to another home", async () => {
  const first = fixture("https://one.example/private-path/");
  const second = fixture("https://one.example/other-home/");
  const session = new Session(() => {});
  const api = editorAPI(
    () => session.current,
    async () => undefined,
  );
  await session.switchTo(async () => first.remote);
  await api.open(first.remote.home, entityReference("automation.hall"));
  assert.deepEqual(first.calls, [
    {
      type: "spook/editor/open_automation",
      fields: { entity_id: "automation.hall" },
    },
  ]);
  await session.switchTo(async () => second.remote);
  assert.ok(first.closed());
  const save = (home: string) =>
    api.save(home, "automation", "same-id", "base", { alias: "Hall" });
  assert.throws(
    () => save(first.remote.home),
    /Connect to one\.example to work/,
  );
  assert.throws(
    () => save("https://studio-code-server.invalid/"),
    /Connect to Studio Code Server to work/,
  );
  assert.throws(
    () => api.open(first.remote.home, entityReference("automation.hall")),
    /Connect to/,
  );
  assert.deepEqual(second.calls, []);
  await save(second.remote.home);
  assert.deepEqual(second.calls, [
    {
      type: "spook/editor/save_automation",
      fields: { key: "same-id", revision: "base", config: { alias: "Hall" } },
    },
  ]);
  void session.disconnect();
  assert.throws(() => save(second.remote.home), /Connect to/);
});

test("failed switches and unrelated sign-outs keep the active connection", async () => {
  const { remote, closed } = fixture("https://one.example/");
  const session = new Session(() => {});
  await session.switchTo(async () => remote);
  await assert.rejects(
    session.switchTo(async () => {
      throw new Error("offline");
    }),
  );
  void session.disconnect("https://two.example/");
  assert.equal(session.current, remote);
  assert.equal(closed(), false);
});

test("a stale close callback cannot disconnect the replacement socket", async () => {
  const session = new Session(() => {});
  let drop = () => {};
  await session.switchTo(async (closed) => {
    drop = closed;
    return fixture("https://old.example/").remote;
  });
  const replacement = fixture("https://new.example/");
  await session.switchTo(async () => replacement.remote);
  drop();
  assert.equal(session.current, replacement.remote);
});

test("compatible older integrations cannot receive unsupported commands", () => {
  const { remote, calls } = fixture("https://one.example/", []);
  const api = editorAPI(
    () => remote,
    async () => undefined,
  );
  assert.throws(
    () => api.open(remote.home, entityReference("automation.hall")),
    /newer Spook/,
  );
  assert.throws(
    () => api.save(remote.home, "automation", "id", "revision", {}),
    /newer Spook/,
  );
  assert.deepEqual(calls, []);
});

test("list only automations and distinguish identical names by entity ID", () => {
  const states = [
    null,
    { entity_id: "light.hall" },
    { entity_id: "automation.b", attributes: { friendly_name: "Hall" } },
    { entity_id: "automation.a", attributes: { friendly_name: "Hall" } },
  ];
  assert.deepEqual(documentItems(states, "automation"), [
    { label: "Hall", description: "automation.a" },
    { label: "Hall", description: "automation.b" },
  ]);
});

test("script operations use their own capabilities and never fall back to automations", async () => {
  const { remote, calls } = fixture("https://one.example/");
  const api = editorAPI(
    () => remote,
    async () => undefined,
  );
  assert.throws(
    () => api.open(remote.home, entityReference("script.hall")),
    /newer Spook/,
  );
  assert.throws(
    () => api.save(remote.home, "script", "hall", "rev", {}),
    /newer Spook/,
  );
  assert.deepEqual(calls, []);
  remote.client.result.capabilities.push("script.open", "script.save");
  await api.open(remote.home, entityReference("script.hall"));
  await api.save(remote.home, "script", "hall", "rev", { sequence: [] });
  assert.deepEqual(calls, [
    { type: "spook/editor/open_script", fields: { entity_id: "script.hall" } },
    {
      type: "spook/editor/save_script",
      fields: { key: "hall", revision: "rev", config: { sequence: [] } },
    },
  ]);
  assert.deepEqual(
    documentItems(
      [{ entity_id: "script.hall" }, { entity_id: "automation.hall" }],
      "script",
    ),
    [{ label: "script.hall", description: "script.hall" }],
  );
});

test("dashboard picker excludes YAML and invalid paths and opens by URL path", async () => {
  const dashboard = { mode: "storage", url_path: "test-home", title: "Home" };
  assert.deepEqual(
    documentItems(
      [
        dashboard,
        null,
        { ...dashboard, mode: "yaml" },
        { ...dashboard, url_path: "//elsewhere" },
        { ...dashboard, url_path: null },
      ],
      "dashboard",
    ),
    [{ label: "Home", description: "test-home" }],
  );
  const { remote, calls } = fixture("https://one.example/", ["dashboard.open"]);
  const api = editorAPI(
    () => remote,
    async () => undefined,
  );
  await api.open(remote.home, { kind: "dashboard", id: "test-home" });
  assert.throws(
    () => api.save(remote.home, "dashboard", "key", "rev", {}),
    /newer Spook/,
  );
  assert.deepEqual(calls, [
    { type: "spook/editor/open_dashboard", fields: { url_path: "test-home" } },
  ]);
});

async function saveManaged(
  entityId: string,
  key: string,
  original: Record<string, unknown>,
  edit: (yaml: string) => string,
  expected: Record<string, unknown>,
) {
  const ref = entityReference(entityId);
  const open = "spook/editor/open_" + ref.kind;
  const save = "spook/editor/save_" + ref.kind;
  const { remote, calls } = fixture(
    "https://one.example/",
    [ref.kind + ".open", ref.kind + ".save"],
    (type) =>
      type === open
        ? {
            key,
            revision: "base",
            ownership: "managed",
            config: structuredClone(original),
          }
        : { revision: "next", loaded: true, load_error: null },
  );
  const api = editorAPI(
    () => remote,
    async () => undefined,
  );
  const draft = new Draft(remote.home, ref, await api.open(remote.home, ref));
  draft.text = edit(draft.text);
  await draft.publish(api, draft.text);
  const read = { type: open, fields: { entity_id: entityId } };
  assert.deepEqual(calls, [
    read,
    read,
    { type: save, fields: { key, revision: "base", config: expected } },
  ]);
  assert.equal(draft.revision, "next");
  assert.equal(draft.snapshot, undefined);
}

test("saving a managed automation preserves its stored ID, metadata and disabled nested steps", async () => {
  const original = {
    alias: "Hall motion",
    description: "Light the hall at night.\nKeep the stairs dim.\n",
    mode: "queued",
    max: 3,
    max_exceeded: "silent",
    initial_state: false,
    trace: { stored_traces: 12 },
    variables: { level: 30, zone: "001" },
    triggers: [
      {
        trigger: "state",
        entity_id: "binary_sensor.motion",
        to: "on",
        id: "01",
      },
      { trigger: "time", at: "20:00:00", enabled: false },
    ],
    conditions: [
      { condition: "state", entity_id: "sun.sun", state: "below_horizon" },
    ],
    actions: [
      {
        choose: [
          {
            conditions: [{ condition: "trigger", id: "01" }],
            sequence: [
              {
                alias: "Optional stair lights",
                enabled: false,
                action: "light.turn_on",
                target: { entity_id: ["light.stairs", "light.landing"] },
                data: { brightness_pct: "{{ level }}" },
              },
            ],
          },
        ],
        default: [{ delay: { seconds: 5 } }],
      },
    ],
  };
  await saveManaged(
    "automation.renamed_hall",
    "1710000000123",
    original,
    (text) =>
      text
        .replace("Hall motion", "Hall at night")
        .replace("level: 30", "level: 45"),
    {
      ...original,
      alias: "Hall at night",
      variables: { level: 45, zone: "001" },
    },
  );
});

test("saving a renamed script edits metadata, inputs and sequence under its original script key", async () => {
  const original = {
    alias: "Read in the hall",
    description: "Set a reading level",
    icon: "mdi:book",
    mode: "parallel",
    max: 4,
    fields: {
      level: {
        name: "Brightness",
        description: "Percentage",
        required: true,
        default: 35,
        selector: {
          number: { min: 1, max: 100, step: 1, unit_of_measurement: "%" },
        },
      },
    },
    variables: { lamp: "light.hall" },
    sequence: [
      {
        action: "light.turn_on",
        target: { entity_id: "{{ lamp }}" },
        data: { brightness_pct: "{{ level }}", transition: 2 },
      },
    ],
  };
  await saveManaged(
    "script.renamed_reading",
    "reading_lights",
    original,
    (text) =>
      text
        .replace("Read in the hall", "Read in bed")
        .replace("Set a reading level", "Set a bedside level")
        .replace("mdi:book", "mdi:lamp")
        .replace("parallel", "queued")
        .replace("default: 35", "default: 50")
        .replace("light.hall", "light.bedside")
        .replace("transition: 2", "transition: 4"),
    {
      ...original,
      alias: "Read in bed",
      description: "Set a bedside level",
      icon: "mdi:lamp",
      mode: "queued",
      fields: { level: { ...original.fields.level, default: 50 } },
      variables: { lamp: "light.bedside" },
      sequence: [
        {
          ...original.sequence[0],
          data: { brightness_pct: "{{ level }}", transition: 4 },
        },
      ],
    },
  );
});
