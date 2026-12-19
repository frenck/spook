import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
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
    replace(uri, range, value) { this.range = range; this.value = value }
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
  data: ReturnType<typeof homeData>,
  kind: "automation" | "dashboard",
  text: string,
  prefix: string,
  target: string,
  code: string,
) {
  const source = prefix + text;
  registerInputFixes(async () => ({
    text,
    start: prefix.length,
    data,
    kind,
    current: () => true,
  }));
  const start = source.indexOf(target);
  assert.notEqual(start, -1);
  const doc = {
    uri: { scheme: prefix ? "file" : "spook" },
    version: 1,
    getText: () => source,
    offsetAt: () => start + 1,
    positionAt: (offset: number) => offset,
  };
  const actions = await languages.provide(
    doc,
    { start },
    {
      triggerKind: 2,
      diagnostics: [{ source: "Spook", code, range: { contains: () => true } }],
    },
    {},
  );
  return { actions, start };
}

test("automatic platform fixes preserve quoting and linked file offsets", async () => {
  for (const scope of ["trigger", "condition"] as const) {
    const { actions, start } = await fixes(
      scope,
      scope === "trigger" ? "" : "# Hall\n",
    );
    assert.equal(actions.length, 1);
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
      assert.equal(actions.length, 1, code);
      const { edit } = actions[0];
      assert.equal(edit.value, replacement);
      assert.equal(edit.range.start, start);
      assert.equal(edit.range.end, start + target.length);
    }
  }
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
