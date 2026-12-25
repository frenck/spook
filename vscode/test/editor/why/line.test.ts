import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {};
  export class Range { constructor(start, end) { this.start = start; this.end = end; } }
`);
const { window } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { lineOf, showLine } = await import("../../../src/editor/why/line.ts");
hooks.deregister();

const saved = `alias: Hallway
triggers:
  - trigger: state
    entity_id: binary_sensor.motion
    to: "on"
conditions:
  - condition: numeric_state
    entity_id: sensor.lux
    below: 20
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
  - delay: 5
`;
const recorded = {
  alias: "Hallway",
  triggers: [{ trigger: "state", entity_id: "binary_sensor.motion", to: "on" }],
  conditions: [
    { condition: "numeric_state", entity_id: "sensor.lux", below: 20 },
  ],
  actions: [
    { action: "light.turn_on", target: { entity_id: "light.hallway" } },
    { delay: 5 },
  ],
};

function found(
  text: string,
  path: string,
  { original = text, config = recorded as Record<string, unknown> } = {},
) {
  const { span, message } = lineOf(
    text,
    original,
    "automation",
    { path, runId: "run" },
    config,
  );
  return { at: span && text.slice(span.start).split("\n")[0], message };
}

test("the step, trigger and condition of a run are where they were", () => {
  assert.deepEqual(found(saved, "action/0"), {
    at: "- action: light.turn_on",
    message: undefined,
  });
  assert.equal(found(saved, "trigger/0").at, "- trigger: state");
  assert.equal(found(saved, "condition/0").at, "- condition: numeric_state");
  assert.equal(found(saved, "condition/0/entity_id/0").at, "sensor.lux");
  assert.equal(
    found(saved, "action/0/enabled").at,
    "- action: light.turn_on",
    "what is not written is shown at the step it is about",
  );
});

test("a version saved after the run says so, and only goes to the same step", () => {
  const longer = saved + "  - action: light.turn_off\n";
  assert.deepEqual(found(longer, "action/0"), {
    at: "- action: light.turn_on",
    message: "It was saved after that run. This step is still the same.",
  });

  for (const other of [
    saved.replace("light.turn_on", "light.toggle"),
    saved.replace("actions:\n", "actions:\n  - delay: 1\n"),
  ])
    assert.deepEqual(found(other, "action/0"), {
      at: undefined,
      message: "It was saved after that run, and that step changed or moved.",
    });
});

test("a draft that is being changed is not blamed on what was saved", () => {
  const draft = saved.replace("light.turn_on", "light.toggle");
  assert.deepEqual(found(draft, "action/0", { original: saved }), {
    at: undefined,
    message: "That step changed or moved in your draft.",
  });
  assert.equal(
    found(draft, "action/1", { original: saved }).at,
    "- delay: 5",
    "the rest of it still does",
  );
});

test("a blueprint and a run that is gone say why there is no line", () => {
  assert.equal(
    found("alias: Hallway\nuse_blueprint:\n  path: a.yaml\n", "action/0")
      .message,
    "This uses a blueprint, so the step is in there.",
  );
  assert.equal(
    lineOf(saved, saved, "automation", { path: "action/0", runId: "run" })
      .message,
    "That run is no longer kept, so Spook cannot tell which step it was.",
  );
});

test("a trigger that no run recorded has to be what was answered", () => {
  const at = (trigger: Record<string, unknown>, text = saved) => {
    const { span, message } = lineOf(text, text, "automation", {
      path: "trigger/0",
      trigger,
    });
    return span ? text.slice(span.start).split("\n")[0] : message;
  };
  const asked = {
    platform: "state",
    entity_id: "binary_sensor.motion",
    to: "on",
  };
  assert.equal(at(asked), "- trigger: state");
  assert.equal(at({ ...asked, to: "(a template)" }), "- trigger: state");
  const other = "That trigger is no longer the same one.";
  assert.equal(at({ ...asked, to: "off" }), other);
  assert.equal(at({ ...asked, platform: "sun" }), other);
  assert.equal(at(asked, "alias: Hallway\ntriggers: []\n"), other);
  assert.equal(at(asked, "alias: [\n"), other);

  // Home Assistant leaves an empty group out, and counts on from there.
  const group = saved.replace("triggers:\n", "triggers:\n  - triggers:\n");
  assert.equal(at(asked, group), "- trigger: state");
});

function fixture(value: unknown) {
  const shown: unknown[] = [];
  const told: string[] = [];
  window.showTextDocument = async (
    _doc: unknown,
    { selection }: { selection: { start: number } },
  ) => shown.push(selection.start);
  window.showInformationMessage = async (message: string) =>
    void told.push(message);
  const requests: unknown[] = [];
  const remote = {
    client: {
      async request(type: string, fields: unknown) {
        requests.push([type, fields]);
        if (value instanceof Error) throw value;
        return value;
      },
    },
  } as unknown as Remote;
  const doc = {
    getText: () => saved,
    positionAt: (offset: number) => offset,
  } as unknown as TextDocument;
  return { shown, told, requests, remote, doc };
}

const place = {
  id: "automation.hallway",
  key: "187",
  path: "action/0",
  runId: "run",
};
const trace = {
  domain: "automation",
  item_id: "187",
  run_id: "run",
  timestamp: { start: "2026-12-20T22:14:04Z" },
  config: recorded,
  trace: {},
};
const draft = { original: saved } as Draft;

test("Show Line opens it once, with the cursor on the step", async () => {
  const h = fixture(trace);
  const opened: unknown[] = [];
  await showLine(
    h.remote,
    place,
    () => true,
    async (_remote, asked) => {
      opened.push(asked);
      return h.doc;
    },
    () => draft,
  );
  assert.deepEqual(h.requests, [
    ["trace/get", { domain: "automation", item_id: "187", run_id: "run" }],
  ]);
  assert.deepEqual(opened, [place]);
  assert.deepEqual(h.shown, [saved.indexOf("- action: light.turn_on")]);
  assert.deepEqual(h.told, []);
});

test("a run that cannot be read still opens the automation, and says it", async () => {
  const h = fixture(new Error("gone"));
  await showLine(
    h.remote,
    place,
    () => true,
    async () => h.doc,
    () => draft,
  );
  assert.deepEqual(h.shown, []);
  assert.deepEqual(h.told, [
    "That run is no longer kept, so Spook cannot tell which step it was.",
  ]);
});

test("nothing opens for a home that is no longer there", async () => {
  const h = fixture(trace);
  await showLine(
    h.remote,
    place,
    () => false,
    async () => assert.fail("nothing opens"),
    () => draft,
  );
  assert.deepEqual(h.shown, []);
});

test("YAML in a file is left where its definition opened", async () => {
  const h = fixture(trace);
  await showLine(
    h.remote,
    place,
    () => true,
    async () => undefined,
    () => assert.fail("there is no draft"),
  );
  assert.deepEqual([h.shown, h.told], [[], []]);
});
