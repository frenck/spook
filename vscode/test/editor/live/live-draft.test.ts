import assert from "node:assert/strict";
import test from "node:test";

import { LiveDraft } from "../../../src/editor/live/live-draft.ts";

const condition =
  "  - condition: numeric_state\n    entity_id: sensor.hall\n    below: 20";
const text = `triggers:
  - trigger: state
    entity_id: binary_sensor.motion
conditions:
${condition}`;

function fixture() {
  const calls: { emit: (event: unknown) => void; stopped: boolean }[] = [];
  const live = new LiveDraft(
    {
      async subscribe(_type, _fields, emit) {
        const call = { emit, stopped: false };
        calls.push(call);
        return () => {
          call.stopped = true;
        };
      },
    },
    () => {},
  );
  return { live, calls };
}

test("duplicate conditions share a subscription and moving a line keeps its reading", async () => {
  const { live, calls } = fixture();
  live.update(text + "\n" + condition);
  await Promise.resolve();
  assert.equal(calls.length, 2);
  calls[1].emit({ result: true });
  live.update("# new line\n" + text);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    live.indicators.map((i) => [i.line, i.tone]),
    [
      [2, "quiet"],
      [5, "pass"],
    ],
  );
  live.update(text.replace("20", "30"));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].stopped, false);
  assert.ok(calls[1].stopped);
  calls[2].emit({ result: false });
  calls[1].emit({ result: true });
  assert.equal(live.indicators[1].tone, "fail");
  live.dispose();
});

test("a broken line keeps what is known and disposal retires subscriptions still opening", async () => {
  const { live, calls } = fixture();
  live.update(text);
  calls[0].emit({ variables: {} });
  assert.equal(live.indicators[0].tone, "flash");
  live.update(text + "\nbroken: [");
  assert.equal(calls.length, 2);
  assert.equal(live.indicators.length, 2);

  live.dispose();
  await Promise.resolve();
  assert.ok(calls.every((call) => call.stopped));
  assert.deepEqual(live.indicators, []);
});

test("condition errors stay distinct from a negative result", async () => {
  const { live, calls } = fixture();
  live.update(text);
  calls[1].emit({ error: "unavailable" });
  await Promise.resolve();
  assert.equal(live.indicators[1].text, "Unavailable");
  calls[1].emit({ result: false });
  assert.equal(live.indicators[1].tone, "fail");
  live.dispose();
});

test("template previews preserve zero and an unsupported subscription is isolated", async () => {
  const live = new LiveDraft(
    {
      async subscribe(type, _fields, emit) {
        if (type === "render_template") emit({ result: 0 });
        else throw new Error("unsupported");
        return () => {};
      },
    },
    () => {},
  );
  live.update(
    text +
      `
actions:
  - action: input_number.set_value
    data:
      value: "{{ states('sensor.room') }}"`,
  );
  await Promise.resolve();
  assert.deepEqual(
    live.indicators.map((i) => i.text),
    ["Unavailable", "Unavailable", "0"],
  );
  live.dispose();
});

test("one trigger subscription flashes each matching block at its current location", () => {
  const { live, calls } = fixture();
  const draft = `triggers:
  - trigger: state
    entity_id:
      - light.a # first block

  # separate trigger
  - {trigger: state, entity_id: [light.a]}
  - trigger: state
    entity_id: light.b`.replaceAll("\n", "\r\n");
  live.update(draft);
  assert.equal(calls.length, 2);
  calls[0].emit({ variables: {} });
  const flashes = () =>
    live.indicators
      .filter(({ tone }) => tone === "flash")
      .map(({ line, endLine }) => [line, endLine]);
  assert.deepEqual(flashes(), [
    [1, 3],
    [6, 6],
  ]);
  live.update("# shifted\r\n" + draft);
  assert.deepEqual(flashes(), [
    [2, 4],
    [7, 7],
  ]);
  assert.equal(calls.length, 2);
  live.dispose();
});

test("template hovers stay on their YAML values while waiting, rendering or unavailable", () => {
  const { live, calls } = fixture();
  const value = `"{{ states('sensor.room') }}"`;
  const yaml = `actions:
  - action: notify.send_message
    data: {message: ${value}, title: ${value}} # outside`;
  live.update(yaml);
  const ranges = () =>
    live.indicators.map(({ templateRange }) => templateRange);
  const start = yaml.indexOf(value);
  const second = yaml.lastIndexOf(value);
  const expected = [
    [start, start + value.length],
    [second, second + value.length],
  ];
  assert.deepEqual(ranges(), expected);
  calls[0].emit({ result: "on" });
  assert.deepEqual(ranges(), expected);
  calls[0].emit({ error: "unavailable" });
  assert.deepEqual(ranges(), expected);
  live.dispose();
});

test("pending readings say so and results describe what they observe", async () => {
  const { live, calls } = fixture();
  live.update(text);
  assert.deepEqual(
    live.indicators.map((i) => [i.kind, i.pending, i.description]),
    [
      ["trigger", true, "Trigger connecting"],
      ["condition", true, "Condition connecting"],
    ],
  );
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    live.indicators.map((i) => [i.text, i.description]),
    [
      ["Listening", "Trigger listening for changes"],
      ["Waiting…", "Condition waiting for a result"],
    ],
  );
  calls[1].emit({ result: false });
  calls[0].emit({ error: "unavailable" });
  assert.deepEqual(
    live.indicators.map((i) => [i.pending, i.description]),
    [
      [undefined, "Trigger unavailable"],
      [undefined, "Condition does not pass"],
    ],
  );
  live.dispose();
});

test("live verdicts describe the exact draft rule and move with its entire block", async () => {
  const { live, calls } = fixture();
  live.update(text.replace("sensor.hall", "input_number.hallway_lux"));
  await Promise.resolve();
  calls[1].emit({ result: true });
  const mark = live.indicators[1];
  assert.equal(mark.rule, "Hallway lux must be below 20.");
  assert.equal(mark.endLine - mark.line, 2);
  assert.equal(mark.tone, "pass");
  live.update(
    "conditions:\n  - condition: numeric_state\n    entity_id: sensor.hall\n    above: 0\n    below: 30",
  );
  assert.equal(live.indicators[0].rule, "Hall must be above 0 and below 30.");
  assert.equal(live.indicators[0].pending, true);
  live.update(
    "conditions:\n  - condition: state\n    entity_id: [light.hall, light.garden]\n    state: 'off'",
  );
  assert.equal(live.indicators[0].rule, "Both entities must be “off”.");
  live.dispose();
});

test("schedule rules survive line moves and changing only one schedule keeps other subscriptions", async () => {
  const { live, calls } = fixture();
  const yaml = `triggers:
  - trigger: sun
    event: sunrise
conditions:
  - condition: time
    after: "08:00"`;
  live.update(yaml);
  await Promise.resolve();
  calls[1].emit({ result: true });
  live.update("\n" + yaml.replace("sunrise", "sunset"));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].stopped, true);
  assert.equal(calls[1].stopped, false);
  const [check, trigger] = live.indicators;
  assert.equal(check.tone, "pass");
  assert.match(check.rule!, /08:00/);
  assert.match(trigger.rule!, /sunset/);
  calls[2].emit({ variables: {} });
  assert.equal(live.indicators[1].tone, "flash");
  live.dispose();
});

test("explain run-dependent conditions on hover without requesting a verdict", () => {
  const { live, calls } = fixture();
  live.update(`conditions:
  - condition: trigger
    id: motion
actions:
  - if:
      - condition: template
        value_template: "{{ trigger.id == 'motion' }}"
    then: []`);
  assert.equal(calls.length, 0);
  assert.deepEqual(
    live.indicators.map((i) => [i.line, i.endLine, i.pending, i.text]),
    [
      [1, 2, true, ""],
      [5, 6, true, ""],
    ],
  );
  assert.match(live.indicators[0].rule!, /trigger ID/);
  assert.match(live.indicators[1].rule!, /variables/);
  live.update("conditions: []");
  assert.deepEqual(live.indicators, []);
});

test("linked verdicts and hover notes stay without sending templates that need variables", () => {
  const requests: unknown[] = [];
  const live = new LiveDraft(
    {
      async subscribe(type, fields, emit) {
        requests.push([type, fields]);
        if (type === "subscribe_condition") emit({ result: true });
        return () => {};
      },
    },
    () => {},
  );
  const yaml = `${text}
  - condition: template
    value_template: "{{ private_variable }}"
actions:
  - action: notify.send_message
    data:
      message: "{{ private_message }}"`.replaceAll("\n", "\r\n");
  for (const [line, start] of [
    [9, 120],
    [23, 389],
  ]) {
    live.updateLinked({ text: yaml, line, start });
    assert.deepEqual(
      live.indicators.map((i) => [i.line, i.endLine, i.tone]),
      [
        [line + 7, line + 8, "quiet"],
        [line + 1, line + 2, "quiet"],
        [line + 4, line + 6, "pass"],
      ],
    );
    assert.match(live.indicators[0].rule!, /variables/);
    assert.doesNotMatch(JSON.stringify(live.indicators), /private/);
  }
  assert.deepEqual(requests, [
    [
      "subscribe_trigger",
      { trigger: { trigger: "state", entity_id: "binary_sensor.motion" } },
    ],
    [
      "subscribe_condition",
      {
        condition: {
          condition: "numeric_state",
          entity_id: "sensor.hall",
          below: 20,
        },
      },
    ],
  ]);
  live.dispose();
});

test("linked replacements ignore late results and close pending subscriptions", async () => {
  const { live, calls } = fixture();
  const section = { text, start: 95, line: 8 };
  live.updateLinked(section);
  live.updateLinked({ ...section, text: text.replace("20", "25") });
  calls[2].emit({ result: false });
  calls[1].emit({ result: true });
  assert.equal(live.indicators[1].tone, "fail");
  live.updateLinked({ ...section, text: "actions: []" });
  calls[0].emit({ variables: {} });
  await Promise.resolve();
  assert.ok(calls.every((call) => call.stopped));
  assert.deepEqual(live.indicators, []);
  live.dispose();
});

test("linked exclusions check the entire section-relative block before sharing subscriptions", async () => {
  const { live, calls } = fixture();
  const section = { text: text + "\n" + condition, line: 42, start: 850 };
  live.updateLinked({ ...section, skipLines: new Set([1, 5]) });
  await Promise.resolve();
  assert.equal(calls.length, 1);
  calls[0].emit({ result: true });
  assert.deepEqual(
    live.indicators.map((i) => i.line),
    [49],
  );
  live.updateLinked({ ...section, skipLines: new Set([2, 9]) });
  assert.equal(calls.length, 1);
  assert.deepEqual(
    live.indicators.map((i) => [i.line, i.tone]),
    [[46, "pass"]],
  );
  live.updateLinked({ ...section, skipLines: new Set([1, 6, 7]) });
  assert.ok(calls[0].stopped);
  assert.deepEqual(live.indicators, []);
  live.dispose();
});

test("explain templated numeric comparisons without sending the template or guessing a result", () => {
  const { live, calls } = fixture();
  const text = `sequence:
  - if:
      - condition: numeric_state
        entity_id: sensor.room
        above: 21
        value_template: >-
          {{ state.state | float + private_offset }}
    then: []`;
  live.update(text);
  const [note] = live.indicators;
  assert.deepEqual(
    [note.line, note.endLine, note.description],
    [2, 6, "No live verdict"],
  );
  assert.match(note.rule!, /value_template.*run variables.*recorded run/);
  assert.doesNotMatch(JSON.stringify(live.indicators), /private_offset/);
  live.updateLinked({ text, line: 12, start: 80 });
  assert.equal(live.indicators[0].line, 14);
  assert.equal(live.indicators[0].rule, note.rule);
  for (const field of ["enabled: false", "invalid: true"]) {
    live.update(text.replace("above: 21", field));
    assert.deepEqual(live.indicators, []);
  }
  assert.deepEqual(calls, []);
  live.update(text.split("        value_template:")[0]);
  assert.equal(calls.length, 1);
  assert.equal(live.indicators.length, 1);
  assert.match(live.indicators[0].rule!, /above 21/);
  live.dispose();
});

test("combining conditions on one line retires ambiguous verdicts without disturbing other lines", async () => {
  const { live, calls } = fixture();
  const a = "{condition: state, entity_id: light.a, state: 'on'}";
  const b = "{condition: state, entity_id: light.b, state: 'off'}";
  const trigger = "triggers: [{trigger: state, entity_id: light.a}]\n";
  live.update(trigger + `conditions: [${a},\n  ${b}]`);
  await Promise.resolve();
  calls[1].emit({ result: true });
  calls[2].emit({ result: false });
  assert.deepEqual(
    live.indicators.map((i) => i.tone),
    ["quiet", "pass", "fail"],
  );
  live.update(trigger + `conditions: [${a}, ${b}]`);
  calls[1].emit({ result: true });
  assert.deepEqual(
    live.indicators.map((i) => i.kind),
    ["trigger"],
  );
  assert.deepEqual(
    calls.map((c) => c.stopped),
    [false, true, true],
  );
  live.updateLinked({
    text: `conditions: [${a}, {condition: template, value_template: "{{ x }}"}]`,
    start: 200,
    line: 12,
  });
  assert.deepEqual(live.indicators, []);
  assert.equal(calls.length, 3);
  live.dispose();
});

test("quoted numeric bounds share the same live trigger and condition as numbers", async () => {
  const { live, calls } = fixture();
  const yaml = `triggers:
  - trigger: numeric_state
    entity_id: sensor.hall
    above: "-2.5"
    below: '20'
conditions:
  - condition: numeric_state
    entity_id: sensor.hall
    above: "-2.5"
    below: '20'`;
  live.update(yaml);
  await Promise.resolve();
  assert.equal(calls.length, 2);
  calls[1].emit({ result: true });
  live.update(yaml.replaceAll(/["']/g, ""));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => !call.stopped));
  assert.equal(live.indicators[1].tone, "pass");
  assert.equal(
    live.indicators[1].rule,
    "Hall must be above -2.5 and below 20.",
  );
  live.update(yaml.replaceAll("'20'", "'{{ run_limit }}'"));
  assert.deepEqual(live.indicators, []);
  assert.ok(calls.every((call) => call.stopped));
  live.dispose();
});

test("linked template results follow the file offset and stop when previews are disabled", async () => {
  const { live, calls } = fixture();
  const yaml = `sequence:
  - action: light.turn_on
    data:
      brightness_pct: "{{ states('sensor.lux') | int(0) }}"`;
  const section = { text: yaml, start: 187, line: 12 };
  live.updateLinked(section);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  calls[0].emit({ result: 0 });
  assert.equal(live.indicators[0].text, "0");
  assert.deepEqual(live.indicators[0].templateRange, [
    187 + yaml.indexOf('"{{'),
    187 + yaml.length,
  ]);
  live.dispose();
  assert.equal(calls[0].stopped, true);
});

// What VS Code hands over about one edit, with the document as it is after it.
function edited(before: string, from: number, to: number, value: string) {
  const at = (offset: number) => {
    const lines = before.slice(0, offset).split("\n");
    return { line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const after = before.slice(0, from) + value + before.slice(to);
  const lines = after.split("\n");
  const doc = {
    lineCount: lines.length,
    lineAt: (line: number) => ({ text: lines[line] }),
  };
  const range = { start: at(from), end: at(to) };
  const change = {
    range,
    rangeOffset: from,
    rangeLength: to - from,
    text: value,
  };
  return {
    after,
    edit: [doc, [change]] as unknown as Parameters<LiveDraft["move"]>,
  };
}

test("an edit takes away only the mark of its own block, and a new answer brings it back", async () => {
  const { live, calls } = fixture();
  live.update(text);
  await Promise.resolve();
  calls[1].emit({ result: true });

  const at = text.indexOf("20");
  const { after, edit } = edited(text, at, at + 2, "30");
  live.move(...edit);
  assert.deepEqual(
    live.indicators.map(({ kind }) => kind),
    ["trigger"],
  );

  live.update(after);
  assert.equal(calls[0].stopped, false);
  assert.ok(calls[1].stopped);
  assert.equal(live.indicators[1].pending, true);
  calls[2].emit({ result: false });
  assert.equal(live.indicators[1].tone, "fail");
  live.dispose();
});

test("an unfinished line drops the block it is in, and nothing else", async () => {
  const { live, calls } = fixture();
  live.update(text);
  await Promise.resolve();
  calls[0].emit({ variables: {} });
  calls[1].emit({ result: true });

  const at = text.indexOf("20");
  const { after, edit } = edited(text, at, at + 2, "[");
  live.move(...edit);
  live.update(after);
  assert.deepEqual(
    live.indicators.map(({ kind }) => kind),
    ["trigger"],
  );
  assert.equal(calls[0].stopped, false);
  assert.ok(calls[1].stopped);
  live.dispose();
});

test("a lost connection dates the marks, and each waits for its own new answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { live, calls } = fixture();
  live.update(text);
  await Promise.resolve();
  calls[0].emit({ variables: {} });
  calls[1].emit({ result: true });

  const asOf = new Date();
  live.lose(asOf);
  assert.ok(calls.every((call) => call.stopped));
  assert.deepEqual(
    live.indicators.map((mark) => [mark.tone, mark.asOf]),
    [
      ["quiet", asOf],
      ["pass", asOf],
    ],
  );

  // An answer that was still on its way is not about now.
  calls[1].emit({ result: false });
  assert.equal(live.indicators[1].tone, "pass");

  // A second drop does not make the marks any younger.
  live.lose(new Date(asOf.getTime() + 60_000));
  assert.equal(live.indicators[1].asOf, asOf);

  const again: typeof calls = [];
  live.resume({
    async subscribe(_type, _fields, emit) {
      const call = { emit, stopped: false };
      again.push(call);
      return () => {
        call.stopped = true;
      };
    },
  });
  await Promise.resolve();
  const [trigger, condition] = live.indicators;
  assert.equal(trigger.asOf, undefined);
  assert.match(trigger.text, /^Triggered at/);
  assert.equal(condition.asOf, asOf);
  assert.equal(condition.tone, "pass");

  again[1].emit({ result: false });
  assert.equal(live.indicators[1].asOf, undefined);
  assert.equal(live.indicators[1].tone, "fail");
  live.dispose();
  assert.ok(again.every((call) => call.stopped));
});
