import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { isMap, parseDocument, YAMLMap } from "yaml";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import {
  variableDeclarations,
  variablesAt,
  variableScopes,
  variablesIn,
} from "../../../src/editor/variables/variable-scope.ts";

function scope(source: string, kind: DocumentKind = "script") {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  return variablesAt(text, offset, kind);
}

function names(source: string, kind: DocumentKind = "script") {
  return scope(source, kind)
    .map((v) => v.name)
    .sort();
}

test("fields and earlier declarations are visible in script defaults", () => {
  const text = `variables:
  first: private_value
  second: "{{ ⌖ }}"
  third: later
fields:
  room: {}
  invalid-key: {}
sequence: []`;
  assert.deepEqual(names(text), ["first", "room", "this"]);
  assert.ok(!JSON.stringify(scope(text)).includes("private_value"));
  assert.deepEqual(names(text, "dashboard"), []);
});

test("automation setup and execution have different variables", () => {
  const base = `trigger_variables:
  setup: 42
triggers:
  - trigger: event
    event_type: "{{ TYPE }}"
    variables:
      first: "{{ trigger }}"
      second: "{{ SECOND }}"
variables:
  room: hallway
conditions:
  - "{{ CHECK }}"
actions:
  - delay: "{{ DELAY }}"`;
  const at = (key: string) => names(base.replace(key, "⌖"), "automation");
  assert.deepEqual(at("TYPE"), ["setup", "this"]);
  assert.deepEqual(at("SECOND"), ["first", "setup", "this", "trigger"]);
  assert.deepEqual(at("CHECK"), ["room", "setup", "this", "trigger"]);
  assert.deepEqual(at("DELAY"), [
    "context",
    "room",
    "setup",
    "this",
    "trigger",
  ]);
});

test("sequence variables shadow root names and definitions point at declarations", () => {
  const text = `alias: 👻
variables:
  room: downstairs
sequence:
  - action: weather.get_forecasts
    response_variable: forecasts
  - wait_template: "{{ ready }}"
  - variables:
      room: upstairs
      next: "{{ ⌖ }}"
  - variables:
      later: future`.replaceAll("\n", "\r\n");
  assert.deepEqual(names(text), [
    "context",
    "forecasts",
    "room",
    "this",
    "wait",
  ]);
  for (const { name, definition } of scope(text)) {
    if (name === "room" || name === "forecasts") {
      assert.equal(definition?.start, text.lastIndexOf(name));
      assert.equal(text.slice(definition?.start, definition?.end), name);
    } else assert.equal(definition, undefined);
  }
  assert.equal(
    scope(text.replace("upstairs", '"{{ ⌖ }}"')).find((v) => v.name === "room")
      ?.definition?.start,
    text.indexOf("room"),
  );
});

test("repeat, choose and parallel siblings do not leak declarations", () => {
  const source = `sequence:
  - variables: {outer: 1}
  - repeat:
      count: "{{ COUNT }}"
      sequence:
        - variables: {inner: 2}
        - choose:
            - conditions: []
              sequence:
                - variables: {other: 3}
            - conditions: []
              sequence:
                - parallel:
                    - variables: {sibling: 4}
                    - sequence:
                        - variables: {local: 5}
                        - delay: "{{ BODY }}"
  - delay: "{{ END }}"`;
  const at = (key: string) => names(source.replace(key, "⌖"));
  assert.deepEqual(at("COUNT"), ["context", "outer", "this"]);
  assert.deepEqual(at("BODY"), [
    "context",
    "inner",
    "local",
    "outer",
    "repeat",
    "this",
  ]);
  assert.deepEqual(at("END"), ["context", "outer", "this"]);
});

test("skip action data lookalikes, future outputs and inactive steps", () => {
  const text = `sequence:
  - variables: {disabled: 0}
    enabled: false
  - if: "{{ check }}"
    then:
      - wait_for_trigger: []
      - service: custom.test
        data:
          sequence:
            - variables: {fake: 1}
            - delay: "{{ ⌖ }}"
        response_variable: result
    else:
      - variables: {other: 2}`;
  assert.deepEqual(names(text), ["context", "this", "wait"]);
  assert.deepEqual(names('description: "{{ ⌖ }}"'), []);
  assert.deepEqual(names('sequence:\n  - delay: "{{ ⌖'), ["context", "this"]);
});

test("parsed script declarations preserve shadowed names and exclude action data", () => {
  const text = `fields:
  room: {}
  invalid-key: {}
variables:
  start: 5
sequence:
  - repeat:
      count: 2
      sequence:
        - variables: {room: kitchen}
        - action: weather.get_forecasts
          response_variable: 'reply'
          data:
            variables: {fake: 4}
            sequence: [{response_variable: test}]
        - delay: "{{ room }}"`;
  const root = parseDocument(text, { stringKeys: true }).contents;
  assert.ok(isMap(root));
  const all = variableDeclarations(root, "script");
  assert.deepEqual(
    all.map(({ definition }) => text.slice(definition.start, definition.end)),
    ["room", "start", "room", "'reply'"],
  );
  const offset = text.lastIndexOf("room");
  const visible = variablesIn(root, offset, "script");
  assert.deepEqual(visible, variablesAt(text, offset, "script"));
  assert.deepEqual(
    visible.find((v) => v.name === "room"),
    all[2],
  );
  assert.deepEqual(variableDeclarations(root, "dashboard"), []);
  const blueprint = parseDocument(
    "use_blueprint: {}\nvariables: {room: kitchen}",
  ).contents;
  assert.ok(isMap(blueprint));
  assert.deepEqual(variableDeclarations(blueprint, "script"), []);
});

test("nested trigger variables are local to their own trigger", () => {
  const text = `trigger_variables: {setup: 1}
triggers:
  - triggers:
      - trigger: event
        variables:
          first: 2
          second: "{{ first }}"
actions:
  - wait_for_trigger:
      - trigger: event
        variables:
          third: 3
          fourth: "{{ third }}"
  - delay: "{{ setup }}"`;
  const root = parseDocument(text).contents;
  assert.ok(isMap(root));
  const all = variableDeclarations(root, "automation");
  assert.deepEqual(
    all.map((v) => v.name),
    ["setup", "first", "second", "third", "fourth"],
  );
  const at = (name: string) =>
    variablesIn(root, text.lastIndexOf(name), "automation").filter(
      (v) => v.definition,
    );
  assert.deepEqual(at("first"), [all[0], all[1]]);
  assert.deepEqual(at("third"), [all[0], all[3]]);
  assert.deepEqual(at("setup"), [all[0]]);
});

test("bare parallel lists expose only preceding outputs in the current branch", () => {
  const text = `sequence:
  - variables: {outer: 1}
  - parallel:
      - - action: script.sibling
          response_variable: other
        - wait_for_trigger: []
      - - variables: {room: kitchen}
        - action: script.lookup
          data: {name: "{{ room }}"}
          response_variable: reply
        - wait_template: "{{ reply.ready }}"
        - delay: "{{ wait.remaining }}"
        - variables: {later: 1}
      - delay: "{{ sibling }}"
  - delay: "{{ after }}"`;
  const at = (name: string) => names(text.replace("{{ " + name, "{{ ⌖" + name));
  const outer = ["context", "outer", "this"];
  assert.deepEqual(at("room"), ["context", "outer", "room", "this"]);
  assert.deepEqual(at("reply.ready"), [
    "context",
    "outer",
    "reply",
    "room",
    "this",
  ]);
  assert.deepEqual(at("wait.remaining"), [
    "context",
    "outer",
    "reply",
    "room",
    "this",
    "wait",
  ]);
  assert.deepEqual(at("sibling"), outer);
  assert.deepEqual(at("after"), outer);
});

// Every offset on its own, and all of them in one go from top to bottom.
function assertSameScopes(text: string, kind: DocumentKind, offsets: number[]) {
  const root = parseDocument(text, { stringKeys: true }).contents;
  assert.ok(isMap(root));
  const scopes = variableScopes(root, kind);
  for (const offset of offsets) {
    const expected = variablesIn(root, offset, kind);
    const scope = scopes(offset);
    assert.deepEqual(scope?.all() ?? [], expected, "at " + offset);
    for (const variable of expected)
      assert.deepEqual(scope?.get(variable.name), variable, "at " + offset);
    assert.equal(scope?.get("not_there"), undefined);
  }
  return (word: string) => scopes(text.indexOf(word));
}

const everywhere = (text: string) =>
  Array.from({ length: text.length + 1 }, (_, i) => i);

test("one walk finds what each place can use, also after going back", () => {
  const text = `alias: "{{ outside }}"
variables:
  start: "{{ first }}"
sequence:
  - variables:
      initial: "{{ second }}"
      local: "{{ third }}"
  - action: weather.get_forecasts
    response_variable: forecast
  - enabled: false
    variables:
      disabled: true
  - parallel:
      - sequence:
          - wait_template: "{{ fourth }}"
          - variables:
              child: "{{ fifth }}"
          - repeat:
              count: 2
              sequence:
                - delay: "{{ sixth }}"
      - delay: "{{ seventh }}"
  - delay: "{{ eighth }}"
`;
  const offsets = [...text.matchAll(/\{\{/g)].map((match) => match.index);
  const at = assertSameScopes(text, "script", [
    ...offsets,
    ...[...offsets].reverse(),
  ]);

  assert.ok(at("sixth")?.get("child"));
  assert.ok(at("sixth")?.get("repeat"));
  assert.ok(at("sixth")?.get("wait"));
  assert.equal(at("seventh")?.get("child"), undefined);
  assert.equal(at("seventh")?.get("wait"), undefined);
  assert.equal(at("eighth")?.get("disabled"), undefined);
  assert.ok(at("eighth")?.get("forecast"));
  assert.equal(at("outside"), undefined);
});

test("one walk follows mappings before, within and after their declarations", () => {
  const text = `sequence:
  - variables:
      first: "{{ early }}"
      middle:
        - "{{ nested }}"
        - "{{ again }}"
      'not valid': 3
      last: "{{ late }}"
  - delay: "{{ after }}"
variables:
  start: "{{ initial }}"
  end: "{{ final }}"
`;
  // Include whitespace, mapping keys and nested values as well as calls.
  assertSameScopes(text, "script", everywhere(text));
});

test("the closest declaration wins, in every branch of its own", () => {
  const text = `trigger_variables: {room: setup}
variables: {room: "{{ root }}"}
triggers:
  - triggers:
      - trigger: event
        variables:
          room: "{{ first }}"
          other: "{{ second }}"
actions:
  - variables: {room: outer}
  - if: "{{ condition }}"
    else:
      - variables: {room: otherwise}
      - delay: "{{ inElse }}"
    then:
      - variables: {room: then}
      - delay: "{{ inThen }}"
  - choose:
      - conditions: []
        sequence:
          - variables: {room: choice}
          - delay: "{{ inChoice }}"
      - conditions: "{{ secondCondition }}"
        sequence: {delay: "{{ inSecond }}"}
  - parallel:
      - - variables: {room: branch}
        - repeat:
            while: "{{ inWhile }}"
            sequence:
              - variables: {room: repeated, repeat: mine}
              - delay: "{{ inRepeat }}"
      - delay: "{{ inParallel }}"
  - wait_for_trigger:
      - trigger: event
        variables:
          room: waited
          third: "{{ inWait }}"
  - delay: "{{ last }}"
`;
  const at = assertSameScopes(text, "automation", everywhere(text));
  const written = (word: string) => {
    const definition = at("{{ " + word)?.get("room")?.definition;
    return (
      definition &&
      text
        .slice(definition.end)
        .split(/[},\n]/)[0]
        .slice(2)
    );
  };

  assert.equal(written("root"), "setup");
  assert.equal(written("first"), "setup");
  assert.equal(written("second"), '"{{ first ');
  assert.equal(written("condition"), "outer");
  assert.equal(written("inElse"), "otherwise");
  assert.equal(written("inThen"), "then");
  assert.equal(written("inChoice"), "choice");
  assert.equal(written("secondCondition"), "outer");
  assert.equal(written("inSecond"), "outer");
  assert.equal(written("inWhile"), "branch");
  assert.equal(written("inRepeat"), "repeated");
  assert.equal(written("inParallel"), "outer");
  assert.equal(written("inWait"), "waited");
  assert.equal(written("last"), "outer");

  // A name of Home Assistant can be declared over too.
  const owner = (word: string, name: string) =>
    at("{{ " + word)?.get(name)?.owner;
  assert.ok(owner("inWhile", "repeat")?.has("while"));
  assert.equal(owner("inRepeat", "repeat"), undefined);
  assert.ok(owner("last", "wait")?.has("wait_for_trigger"));
  assert.ok(owner("inWait", "trigger")?.has("variables"));
  assert.equal(owner("last", "trigger"), undefined);
});

test("a name that is typed again below still finds the first one", () => {
  const text = `variables:
  room: 1
  other: "{{ between }}"
  room: 2
sequence:
  - delay: "{{ after }}"
`;
  const at = assertSameScopes(text, "script", everywhere(text));
  assert.equal(
    at("between")?.get("room")?.definition?.start,
    text.indexOf("room"),
  );
  assert.equal(
    at("after")?.get("room")?.definition?.start,
    text.lastIndexOf("room"),
  );
});

// A template at every level, and the next level below it in the same list.
function nested(depth: number) {
  let steps = "[]";
  for (let level = depth; level > 0; level--)
    steps = `[{variables: {room: "{{ room }}"}}, {sequence: ${steps}}]`;
  return "sequence: " + steps;
}

test("a sequence in a sequence is walked once, however deep it is", () => {
  const text = nested(12);
  assertSameScopes(text, "script", everywhere(text));

  // Counts what is looked up in the tree for all templates together.
  const lookups = (depth: number) => {
    const text = nested(depth);
    const root = parseDocument(text, { stringKeys: true }).contents;
    assert.ok(isMap(root));
    const get = mock.method(YAMLMap.prototype, "get");
    const scopes = variableScopes(root, "script");
    for (const { index } of text.matchAll(/\{\{/g)) scopes(index);
    get.mock.restore();
    return get.mock.callCount();
  };
  assert.ok(lookups(160) < 2.2 * lookups(80));
});
