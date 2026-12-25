import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { readAutomations } from "../../../src/editor/automations/written-automations.ts";
import { automationScenario } from "../../../src/editor/copilot/behavior.ts";
import {
  followAutomation,
  sameMoment,
} from "../../../src/editor/simulation/follow.ts";
import { scenarioModel } from "../../../src/editor/simulation/model.ts";
import {
  simulationPage,
  simulationView,
} from "../../../src/editor/simulation/page.ts";
import { pageScript } from "../page-script.ts";

const yaml = `alias: 'Private </script><script>alert(1)</script>'
mode: queued
triggers:
  - trigger: state
    entity_id: binary_sensor.private
    for: "00:02:00"
actions:
  - action: light.turn_on
  - delay: 30
  - action: light.turn_off
`;
function compile(text = yaml) {
  const model = scenarioModel(text, 0, "automation");
  assert.equal(model.status, "ok");
  return model;
}
test("a restart during the hold or later delay marks only subsequent steps as cancelled", () => {
  const model = compile();
  const pending = simulationView(model, "restart");
  assert.equal(pending.elapsed, 60);
  assert.match(pending.outcome, /cancelled/);
  const later = simulationView(model, "reload", 132);
  assert.equal(later.rows.filter((x) => x.kind === "cancelled").length, 2);
  assert.match(
    later.rows.find((x) => x.label.includes("Step 3"))!.label,
    /Cancelled/,
  );
  assert.equal(
    later.rows.find((x) => x.label.includes("Step 1"))?.kind,
    "baseline",
  );
  assert.equal(
    simulationView(model, "restart", 151).outcome,
    "The run has already finished.",
  );
});
test("the second trigger uses firing time and shows a conditional queued run", () => {
  const view = simulationView(compile(), "retrigger", 15);
  assert.equal(view.rows.find((x) => x.kind === "second")?.time, "30 sec");
  assert.equal(view.rows.filter((x) => x.kind === "cancelled").length, 0);
  assert.match(view.outcome, /capacity/);
  const single = simulationView(
    compile(yaml.replace("queued", "single")),
    "retrigger",
    15,
  );
  assert.match(single.outcome, /ignored/);
  assert.equal(
    single.rows.some((x) => x.kind === "second"),
    false,
  );
});
test("opaque steps stop the projection and long durations stay in slider range", () => {
  const stopped = simulationView(
    compile(yaml.replace("delay: 30", "choose: []")),
    "retrigger",
    5,
  );
  assert.match(stopped.outcome, /unsupported/);
  assert.equal(
    stopped.rows.some((x) => x.label.includes("Step 3")),
    false,
  );
  const long = simulationView(
    compile(yaml.replace("delay: 30", "delay: 2000000")),
    "retrigger",
  );
  assert.equal(long.elapsed, long.max);
  assert.equal(long.max, 604800);
});
test("the model and webview omit user data and do not load external content", () => {
  const model = compile();
  const html =
    simulationPage() + JSON.stringify(simulationView(model, "restart"));
  assert.doesNotMatch(
    JSON.stringify(model) + html,
    /private|turn_on|alert\(1\)|binary_sensor/i,
  );
  assert.match(html, /default-src 'none'/);
  assert.match(html, /role="status"/);
  assert.match(html, /type="range"/);
});

test("the tool and slider use the same seven-day limit for default event times", () => {
  const long = yaml
    .replace('"00:02:00"', "{days: 16}")
    .replace("delay: 30", "delay: 2000000");
  for (const event of ["restart", "reload", "retrigger"] as const) {
    const tool = automationScenario(long, 0, { event }, "automation");
    assert.equal(tool.status, "ok");
    const view = simulationView(compile(long), event);
    assert.equal(tool.elapsedSeconds, 604800);
    assert.equal(view.elapsed, tool.elapsedSeconds);
    assert.equal(
      tool.outcomeCode,
      event === "retrigger" ? "queued" : "cancelHold",
    );
    assert.match(
      view.outcome,
      event === "retrigger" ? /capacity/ : /cancelled/,
    );
  }
});

const list = `- id: "1"
  alias: One
  triggers: [{trigger: state}]
  actions: [{delay: 10}]
- alias: Two
  triggers: [{trigger: state}]
  actions: [{delay: 20}]
- alias: Three
  triggers: [{trigger: state}]
  actions: [{delay: 30}]
`;

// Edits a text the way the editor reports it, and says who is followed after.
function following(alias: string) {
  let text = list;
  const read = () => readAutomations(text, "automation");
  const first = read()!.find(({ row }) => row.get("alias") === alias)!;
  const automation = followAutomation(first, false);
  return {
    edit(old: string, next: string, whole = false) {
      const rangeOffset = text.indexOf(old);
      assert.notEqual(rangeOffset, -1, old);
      const changed = text.replace(old, () => next);
      automation.moved([
        whole
          ? { rangeOffset: 0, rangeLength: text.length, text: changed }
          : { rangeOffset, rangeLength: old.length, text: next },
      ]);
      text = changed;
    },
    alias() {
      return automation.find(read()!)?.get("alias");
    },
  };
}

test("a simulation follows its automation past edits above, inside and around it", () => {
  const two = following("Two");
  two.edit("- id:", "- alias: Zero\n  triggers: []\n  actions: []\n- id:");
  assert.equal(two.alias(), "Two");
  two.edit("alias: Two\n  triggers", "triggers");
  assert.equal(two.alias(), undefined, "it lost its name, not its place");
  two.edit("delay: 20", "delay: 25");
  two.edit("  actions: [{delay: 25}]\n", "  actions: []\n  alias: Second\n");
  assert.equal(two.alias(), "Second");
  two.edit(
    "- alias: Three",
    "- alias: Between\n  triggers: [{trigger: state}]\n  actions: [{delay: 1}, {delay: 2}, {delay: 3}]\n- alias: Three",
  );
  assert.equal(two.alias(), "Second");
});

test("a removed automation is gone, not replaced by its neighbour", () => {
  const removed =
    "- alias: Two\n  triggers: [{trigger: state}]\n  actions: [{delay: 20}]\n";
  const two = following("Two");
  two.edit(removed, "");
  assert.equal(two.alias(), undefined);
  two.edit("- alias: Three", removed + "- alias: Three");
  assert.equal(two.alias(), "Two", "undo brings it back");
});

test("an ID is stronger than a place, and survives a rewrite of the whole text", () => {
  const one = following("One");
  one.edit("alias: One", "alias: First", true);
  assert.equal(one.alias(), "First");
  one.edit('id: "1"', 'id: "12"');
  assert.equal(one.alias(), "First", "typing in the ID keeps the place");

  const three = following("Three");
  three.edit("alias: Two", "alias: Second", true);
  assert.equal(three.alias(), "Three", "without an ID the name decides");
});

test("YAML that cannot be read is not the same as no automations", () => {
  assert.equal(readAutomations("- alias: [", "automation"), undefined);
  assert.deepEqual(readAutomations("", "automation"), []);
  assert.deepEqual(readAutomations("- plain", "automation"), []);
});

test("the chosen moment stays in its step when the time before it changes", () => {
  const model = (hold: number, first: number, second: number) =>
    compile(
      yaml
        .replace('"00:02:00"', String(hold))
        .replace("delay: 30", `delay: ${first}\n  - delay: ${second}`),
    );
  const before = model(10, 30, 60);
  // Five seconds into the second delay, after a hold of 10.
  assert.equal(sameMoment(before, model(20, 30, 60), false, 45), 55);
  assert.equal(sameMoment(before, model(20, 30, 60), true, 35), 35);
  assert.equal(sameMoment(before, model(10, 30, 4), false, 45), 42);
  assert.equal(sameMoment(before, model(10, 30, 60), false, 101), 101);
  assert.equal(sameMoment(before, model(10, 30, 70), false, 101), 111);
  assert.equal(sameMoment(before, compile(yaml), false, 5), 5);
});

test("the simulation page keeps its choice and does not repeat what it said", () => {
  const writes: string[] = [];
  const nodes = new Map<string, any>();
  const node = (query: string) => {
    if (!nodes.has(query)) {
      let text = "";
      nodes.set(query, {
        get textContent() {
          return text;
        },
        set textContent(value: string) {
          text = value;
          writes.push(value);
        },
        setAttribute() {},
        replaceChildren() {},
        append() {},
      });
    }
    return nodes.get(query);
  };
  const messages: unknown[] = [];
  let receive!: (event: { data: unknown }) => void;
  runInNewContext(pageScript(simulationPage()), {
    acquireVsCodeApi: () => ({
      postMessage: (data: unknown) => messages.push(data),
      getState() {},
      setState() {},
    }),
    document: { querySelector: node, createElement: () => node("new") },
    scrollTo() {},
    window: {
      addEventListener(name: string, handler: typeof receive) {
        if (name === "message") receive = handler;
      },
    },
  });
  assert.deepEqual(messages, ["ready"]);

  const model = compile();
  const packet = (at: number, note = "") => ({
    data: { ...simulationView(model, "retrigger", at), asked: at, note },
  });
  receive(packet(15));
  assert.equal(node("select").value, "retrigger", "a reloaded page catches up");
  assert.equal(node("input").value, 15);

  // An edit arrives while somebody drags the slider to 20.
  node("input").valueAsNumber = 20;
  node("input").oninput();
  receive(packet(15, "Broken"));
  assert.equal(node("input").value, 15);
  assert.equal(node("#note").textContent, "Broken");
  receive(packet(20, "Broken"));
  assert.equal(node("input").value, 20);

  writes.length = 0;
  receive(packet(20, "Broken"));
  assert.deepEqual(
    writes.filter((text) => text === "Broken"),
    [],
  );
});
