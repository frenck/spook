import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CodeActionKind = { QuickFix: "quickfix" }, CodeActionTriggerKind = { Automatic: 2 };
  export class SnippetString { constructor(value) { this.value = value } }
  export const SnippetTextEdit = { replace: (range, snippet) => ({ range, snippet }) };
  export class CodeAction { constructor(title) { this.title = title } }
  export class Range { constructor(start, end) { this.start = start; this.end = end } }
  export class WorkspaceEdit {
    replace(uri, range, value, metadata) { Object.assign(this, {uri, range, value, metadata}) }
    set(uri, [edit]) { this.edit = edit }
  }
  export const languages = {
    registerCodeActionsProvider(_, provider) { this.provide = provider.provideCodeActions }
  };
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerInputFixes } =
  await import("../../../src/editor/validation/input-fixes.ts");
hooks.deregister();

async function fixes(scope: "trigger" | "condition", prefix: string) {
  const data = homeData(
    {
      request: async <T>() =>
        ({
          schema: {
            type: "object",
            properties: { entity_id: {} },
            additionalProperties: false,
          },
        }) as T,
    },
    ["platform.schema"],
  );
  const text = `${scope}s:\n  - ${scope}: state\n    'entit_id': light.hall\n`;
  return fixesAt(
    data,
    "automation",
    text,
    prefix,
    "'entit_id'",
    scope + ".field",
  );
}

async function fixesAt(
  data: ReturnType<typeof homeData> | undefined,
  kind: "automation" | "dashboard" | "script",
  text: string,
  prefix: string,
  target: string,
  code: string,
  message?: string,
  local?: Pick<CompletionSource, "readScript" | "current">,
) {
  const source = prefix + text;
  registerInputFixes(async () => ({
    text,
    start: prefix.length,
    data,
    kind,
    current: () => true,
    ...local,
  }));
  const start = source.indexOf(target);
  assert.notEqual(start, -1);
  const doc = {
    uri: { scheme: prefix ? "file" : "spook" },
    version: 1,
    getText: (range?: { start: number; end: number }) =>
      range ? source.slice(range.start, range.end) : source,
    offsetAt: () => start + 1,
    positionAt: (offset: number) => offset,
  };
  const actions = await languages.provide(
    doc,
    { start },
    {
      triggerKind: 2,
      diagnostics: [
        {
          source: "Spook",
          code,
          message,
          range: {
            contains: () => true,
            isEqual: (r: { start: number; end: number }) =>
              r.start === start && r.end === start + target.length,
          },
        },
      ],
    },
    {},
  );
  return { actions, start };
}

function assertInputAddition(
  actions: Awaited<ReturnType<typeof fixesAt>>["actions"],
  kind: "blueprint" | "script",
) {
  assert.equal(actions.length, 2);
  const [direct, review] = actions;
  assert.equal(direct.edit.metadata, undefined);
  assert.equal(review.title, `Review missing ${kind} inputs…`);
  assert.equal(review.diagnostics[0].code, `${kind}.missing_input`);
  assert.deepEqual(review.diagnostics, direct.diagnostics);
  assert.deepEqual(
    { ...review.edit },
    {
      ...direct.edit,
      metadata: { label: direct.title, needsConfirmation: true },
    },
  );
}

function assertReview(
  actions: Awaited<ReturnType<typeof fixesAt>>["actions"],
  before: string,
  after: string,
) {
  assert.equal(actions.length, 2);
  const [direct, review] = actions;
  assert.equal(direct.title, `Replace “${before}” with “${after}”`);
  assert.equal(direct.edit.metadata, undefined);
  assert.equal(review.title, `Review “${before}” → “${after}”…`);
  assert.deepEqual(review.diagnostics, direct.diagnostics);
  assert.deepEqual(
    { ...review.edit },
    {
      ...direct.edit,
      metadata: { label: `${before} → ${after}`, needsConfirmation: true },
    },
  );
}

test("automatic platform fixes preserve quoting and linked file offsets", async () => {
  for (const scope of ["trigger", "condition"] as const) {
    const { actions, start } = await fixes(
      scope,
      scope === "trigger" ? "" : "# Hall\n",
    );
    assertReview(actions, "'entit_id'", "'entity_id'");
    const { edit } = actions[0];
    assert.equal(edit.value, "'entity_id'");
    assert.equal(edit.range.start, start);
    assert.equal(edit.range.end, start + "'entit_id'".length);
  }
});

test("automatic platform fixes skip a linked section inside an anchor", async () => {
  const { actions } = await fixes("trigger", "&shared\n");
  assert.equal(actions, undefined);
});

const dashboardData = homeData(
  {
    request: async <T>(type: string) =>
      (type === "get_services"
        ? { light: { turn_on: {} } }
        : {
            schema: {
              type: "object",
              properties: { brightness: { type: "number", maximum: 255 } },
              additionalProperties: false,
            },
          }) as T,
  },
  ["action.schema"],
);

const dashboard = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: 'light.turn_on'
          data:
            brightness: 255
`;

test("managed and linked dashboard fixes target only the selected action token", async () => {
  for (const prefix of ["", "# Hall\n"]) {
    for (const [code, target, replacement] of [
      ["action.unknown", "'light.turn_o'", "'light.turn_on'"],
      ["action.field", "brightnes", "brightness"],
      ["input.value", "300", "255"],
    ]) {
      const text = dashboard.replace(replacement, target);
      const { actions, start } = await fixesAt(
        dashboardData,
        "dashboard",
        text,
        prefix,
        target,
        code,
      );
      assertReview(actions, target, replacement);
      const { edit } = actions[0];
      assert.equal(edit.value, replacement);
      assert.equal(edit.range.start, start);
      assert.equal(edit.range.end, start + target.length);
    }
  }
});

test("keep all direct action suggestions ahead of their previews", async () => {
  const data = homeData({
    async request<T>() {
      return { demo: { b: {}, c: {} } } as T;
    },
  });
  const { actions } = await fixesAt(
    data,
    "automation",
    "actions:\n  - action: demo.a",
    "",
    "demo.a",
    "action.unknown",
  );
  assert.equal(actions.length, 4);
  assertReview([actions[0], actions[2]], "demo.a", "demo.b");
  assertReview([actions[1], actions[3]], "demo.a", "demo.c");
});

test("linked dashboard bounds fixes skip shared YAML", async () => {
  const { actions } = await fixesAt(
    dashboardData,
    "dashboard",
    dashboard.replace("255", "300"),
    "&shared\n",
    "300",
    "input.value",
  );
  assert.equal(actions, undefined);
});

test("managed and linked dashboards can add required action inputs", async () => {
  const data = homeData(
    {
      request: async <T>() =>
        ({
          schema: { properties: { message: {} }, required: ["message"] },
        }) as T,
    },
    ["action.schema"],
  );
  const text = dashboard
    .split("          data:")[0]
    .replace("light.turn_on", "notify.send_message");
  for (const prefix of ["", "# Hall\n"]) {
    const { actions } = await fixesAt(
      data,
      "dashboard",
      text,
      prefix,
      "notify.send_message",
      "input.value",
    );
    assert.equal(actions.length, 1);
    const { edit } = actions[0].edit;
    assert.equal(
      edit.snippet.value,
      "\n          data:\n            message: $1",
    );
    assert.equal(edit.range.start, prefix.length + text.trimEnd().length);
    assert.equal(edit.range.end, edit.range.start);
  }
});

test("replace only a misspelled device choice, preserving quotes in managed and linked YAML", async () => {
  const data = homeData({
    async request<T>(type: string) {
      return (
        type === "get_services"
          ? {
              select: {
                select_option: {
                  target: { entity: [{ domain: "select" }] },
                  fields: { option: {} },
                },
              },
            }
          : [
              {
                entity_id: "select.hall",
                state: "Night",
                attributes: { options: ["Night", "Day"] },
              },
            ]
      ) as T;
    },
  });
  const text =
    "actions:\n  - action: select.select_option\n    target:\n      entity_id: select.hall\n    data:\n      option: 'Nigt' # keep this\n";
  for (const prefix of ["", "# local file\n"]) {
    const { actions, start } = await fixesAt(
      data,
      "automation",
      text,
      prefix,
      "'Nigt'",
      "action.option",
    );
    assertReview(actions, "'Nigt'", "'Night'");
    assert.equal(actions[0].edit.value, "'Night'");
    assert.equal(actions[0].edit.range.start, start);
    assert.equal(actions[0].edit.range.end, start + 6);
  }
});

test("replace a misspelled condition state with a quoted value in managed YAML", async () => {
  const data = homeData({
    async request<T>() {
      return [{ entity_id: "light.hall", state: "on", attributes: {} }] as T;
    },
  });
  const text =
    "conditions:\n  - condition: state\n    entity_id: light.hall\n    state: onn # keep this\n";
  const { actions, start } = await fixesAt(
    data,
    "automation",
    text,
    "",
    "onn",
    "condition.state",
  );
  assertReview(actions, "onn", '"on"');
  assert.equal(actions[0].edit.value, '"on"');
  assert.equal(actions[0].edit.range.start, start);
  assert.equal(actions[0].edit.range.end, start + "onn".length);
});

test("replace a misspelled condition state with a quoted value in linked YAML", async () => {
  const data = homeData({
    async request<T>() {
      return [{ entity_id: "light.hall", state: "on", attributes: {} }] as T;
    },
  });
  const text =
    "conditions:\n  - condition: state\n    entity_id: light.hall\n    state: onn # keep this\n";
  const { actions, start } = await fixesAt(
    data,
    "automation",
    text,
    "# local file\n",
    "onn",
    "condition.state",
  );
  assertReview(actions, "onn", '"on"');
  assert.equal(actions[0].edit.value, '"on"');
  assert.equal(actions[0].edit.range.start, start);
  assert.equal(actions[0].edit.range.end, start + "onn".length);
});

test("a mismatched target opens a picker bound to the exact document version and offset", async () => {
  const data = homeData({
    async request<T>(): Promise<T> {
      throw new Error("not needed until invoked");
    },
  });
  const { actions, start } = await fixesAt(
    data,
    "automation",
    "actions:\n  - action: light.turn_on\n    target:\n      entity_id: cover.door",
    "# prefix\n",
    "cover.door",
    "action.target",
  );
  const [fix] = actions;
  assert.equal(fix.command.command, "spook.chooseActionTarget");
  assert.equal(fix.command.arguments[0].scheme, "file");
  assert.deepEqual(fix.command.arguments.slice(1), [1, start + 1]);
  assert.equal(fix.edit, undefined);
});

test("script quick fixes recheck ownership and only edit the caller", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        return (
          type === "spook/editor/ownership"
            ? [
                {
                  entity_id: "script.hall",
                  script_key: "welcome",
                  ownership: "managed",
                },
              ]
            : { script: { welcome: { fields: { room: { required: true } } } } }
        ) as T;
      },
    },
    ["editor.ownership"],
  );
  const text =
    "actions:\n  - action: script.turn_on\n    target: {entity_id: script.hall}\n";
  const { actions } = await fixesAt(
    data,
    "automation",
    text,
    "# Hall\n",
    "script.turn_on",
    "script.missing_input",
  );
  assertInputAddition(actions, "script");
  assert.equal(
    actions[0].edit.value,
    "\n    data:\n      variables:\n        room:",
  );
  const typo = await fixesAt(
    data,
    "automation",
    text + "    data:\n      variables:\n        'rom': entry\n",
    "",
    "rom",
    "script.input_typo",
  );
  assertReview(typo.actions, "rom", "room");
  assert.equal(typo.actions[0].edit.value, "room");
  assert.equal(typo.actions[0].edit.range.start, typo.start);
});

test("fix only the duration key in a managed or offline YAML section", async () => {
  for (const prefix of ["", "# Hall\n"]) {
    const { actions, start } = await fixesAt(
      undefined,
      "automation",
      "actions:\n  - delay:\n      'second': 4 # wait\n",
      prefix,
      "second",
      "duration.unit",
    );
    assertReview(actions, "second", "seconds");
    assert.equal(actions[0].edit.value, "seconds");
    assert.equal(actions[0].edit.range.start, start);
    assert.equal(actions[0].edit.range.end, start + 6);
  }
});

test("response fixes use current metadata, preserve comments and don't reuse names", async () => {
  const data = homeData(
    {
      request: async <T>() =>
        ({
          weather: { get_forecasts: { response: { optional: false } } },
          light: { turn_on: {} },
        }) as T,
    },
    [],
  );
  const text =
    "  actions:\r\n    - action: weather.get_forecasts # result\r\n      data: {type: daily}\r\n    - action: light.turn_on\r\n      response_variable: result\r\n";
  const prefix = "automation:\r\n";
  const { actions } = await fixesAt(
    data,
    "automation",
    text,
    prefix,
    "weather.get_forecasts",
    "action.response_required",
  );
  assert.equal(actions.length, 2);
  const { edit } = actions[0].edit;
  assert.equal(
    edit.range.start,
    (prefix + text).indexOf("\r\n    - action: light"),
  );
  assert.equal(edit.range.start, edit.range.end);
  assert.equal(
    edit.snippet.value,
    "\r\n      response_variable: ${1:result_2}",
  );
  assert.equal(edit.keepWhitespace, true);
  const addition = actions[1];
  assert.equal(
    addition.title,
    "Review addition of required response_variable…",
  );
  assert.equal(addition.diagnostics[0].code, "action.response_required");
  assert.deepEqual(addition.diagnostics, actions[0].diagnostics);
  assert.deepEqual(
    { ...addition.edit },
    {
      uri: { scheme: "file" },
      range: edit.range,
      value: "\r\n      response_variable: result_2",
      metadata: { label: actions[0].title, needsConfirmation: true },
    },
  );
  const removal = await fixesAt(
    data,
    "automation",
    text,
    prefix,
    "response_variable",
    "action.response_unsupported",
  );
  assert.equal(removal.actions.length, 2);
  const [direct, review] = removal.actions;
  assert.equal(direct.title, "Remove unsupported response_variable");
  assert.equal(direct.edit.metadata, undefined);
  assert.equal(
    review.title,
    "Review removal of unsupported response_variable…",
  );
  assert.equal(review.diagnostics[0].code, "action.response_unsupported");
  assert.deepEqual(review.diagnostics, direct.diagnostics);
  assert.deepEqual(
    { ...review.edit },
    {
      ...direct.edit,
      metadata: { label: direct.title, needsConfirmation: true },
    },
  );
  const { range, value } = direct.edit;
  assert.equal(
    (prefix + text).slice(range.start, range.end),
    "      response_variable: result\r\n",
  );
  assert.equal(value, "");
  for (const unsafe of [
    text.trimEnd() + " # keep",
    text.replace("variable: result", "variable: !secret name"),
  ]) {
    const skipped = await fixesAt(
      data,
      "automation",
      unsafe,
      prefix,
      "response_variable",
      "action.response_unsupported",
    );
    assert.ok(!skipped.actions?.length);
  }
  const stale = await fixesAt(
    data,
    "automation",
    text,
    prefix,
    "light.turn_on",
    "action.response_required",
  );
  assert.ok(!stale.actions?.length);
});

test("managed blueprint fixes replace the empty map and preserve its comment", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "blueprint/list");
      return {
        "home/lights.yaml": {
          metadata: {
            domain: "automation",
            name: "Lights",
            input: { lamp: {}, delay: { default: 10 } },
          },
        },
      } as T;
    },
  });
  const text =
    "use_blueprint:\r\n  path: home/lights.yaml\r\n  input: {} # keep\r\nmode: single\r\n";
  const { actions, start } = await fixesAt(
    data,
    "automation",
    text,
    "",
    "input:",
    "blueprint.missing_input",
  );
  assertInputAddition(actions, "blueprint");
  assert.equal(actions[0].title, "Add missing blueprint inputs · lamp");
  const { range, value } = actions[0].edit;
  assert.equal(range.start, start + "input:".length);
  assert.equal(range.end, text.indexOf("\r\nmode:"));
  assert.equal(value, " # keep\r\n    lamp: ");
});

test("script selector fixes check the diagnostic and edit only its setting", async () => {
  for (const prefix of ["", "# script 👻\r\n"]) {
    const fix = (message: string) =>
      fixesAt(
        undefined,
        "script",
        "fields:\n  speed:\n    selector:\n      number:\n        mde: box # control\nsequence: []",
        prefix,
        "mde",
        "script.selector",
        message,
      );
    const { actions, start } = await fix(
      "Unknown option for the number selector.",
    );
    assertReview(actions, "mde", "mode");
    assert.equal(actions[0].edit.value, "mode");
    assert.equal(actions[0].edit.range.start, start);
    assert.equal(actions[0].edit.range.end, start + 3);
    assert.equal((await fix("stale")).actions, undefined);
  }
});

test("offline script fixes use local fields and preserve caller offsets, quotes and comments", async () => {
  const calls: string[] = [];
  const local = {
    current: () => true,
    readScript: async (action: string) => {
      calls.push(action);
      return { room: { required: true } };
    },
  };
  const prefix = "# Hall 👻\r\n";
  const text = "actions:\r\n  - action: script.welcome # keep\r\n";
  const missing = await fixesAt(
    undefined,
    "automation",
    text,
    prefix,
    "script.welcome",
    "script.missing_input",
    undefined,
    local,
  );
  assertInputAddition(missing.actions, "script");
  const added = missing.actions[0].edit;
  assert.equal(added.range.start, (prefix + text).lastIndexOf("\r\n"));
  assert.equal(added.range.end, added.range.start);
  assert.equal(added.value, "\r\n    data:\r\n      room:");

  const script =
    "sequence:\r\n  - action: script.welcome\r\n    data:\r\n      'rom': entry # keep\r\n";
  const typo = await fixesAt(
    undefined,
    "script",
    script,
    prefix,
    "rom",
    "script.input_typo",
    undefined,
    local,
  );
  assertReview(typo.actions, "rom", "room");
  const edit = typo.actions[0].edit;
  assert.equal(edit.value, "room");
  assert.equal(edit.range.start, typo.start);
  assert.equal(edit.range.end, typo.start + 3);
  assert.deepEqual(calls, ["script.welcome", "script.welcome"]);
});

test("offline script fixes skip stale sources, unavailable fields and anchored callers", async () => {
  for (const mode of ["stale", "missing", "failure", "anchor", "changed"]) {
    let current = true;
    const local = {
      current: () => current,
      readScript: async () => {
        if (mode === "stale") current = false;
        if (mode === "failure") throw Error("unavailable");
        if (mode === "missing") return;
        return { room: { required: mode !== "changed" } };
      },
    };
    const { actions } = await fixesAt(
      undefined,
      "automation",
      "actions:\n  - action: script.welcome\n",
      mode === "anchor" ? "&shared\n" : "# Hall\n",
      "script.welcome",
      "script.missing_input",
      undefined,
      local,
    );
    assert.ok(!actions?.length, mode);
    if (mode === "stale") assert.equal(current, false);
  }
});

test("linked template fixes show the keyword at the document offset", async () => {
  const data = homeData(
    {
      request: async <T>() =>
        [
          {
            name: "states",
            kind: "function",
            parameters: [
              { name: "entity_id", kind: "both", required: true },
              { name: "rounded", kind: "both", required: false },
            ],
          },
        ] as T,
    },
    ["template.functions"],
  );
  const { actions, start } = await fixesAt(
    data,
    "script",
    `sequence:\n  - variables:\n      reading: "{{ states('sensor.room', roundde = true) }}"`,
    "# Report 👻\r\n",
    "roundde",
    "template.call.keyword",
  );
  assertReview(actions, "roundde", "rounded");
  assert.equal(actions[0].edit.range.start, start);
  assert.equal(actions[0].edit.value, "rounded");
});
