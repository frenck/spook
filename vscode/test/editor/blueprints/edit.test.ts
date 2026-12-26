import assert from "node:assert/strict";
import test from "node:test";

import type { InstalledBlueprint } from "../../../src/editor/blueprints/catalog.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";

// Just enough of VS Code to run the real command and provider. Positions are
// offsets, and an applied edit is recorded instead of changing a document.
const registered: any = {};
const vscode = fakeVscode({
  window: { activeTextEditor: undefined },
  workspace: { textDocuments: [] },
  commands: {
    registerCommand(id, run) {
      registered[id] = run;
      return {
        dispose() {
          delete registered[id];
        },
      };
    },
  },
  languages: {
    registerCodeActionsProvider(selector, provider, metadata) {
      registered.actions = { selector, provider, metadata };
      return {
        dispose() {
          delete registered.actions;
        },
      };
    },
  },
});

const { blueprintInputAt, blueprintInputText, registerBlueprintEditing } =
  await import("../../../src/editor/blueprints/edit.ts");

const yaml = `alias: Hall
use_blueprint:
  path: homeassistant/motion_light.yaml
  input:
    motion_entity: binary_sensor.hall # the sensor
    "mode": 'on'
    wait: [1, 2]
    folded: >
      text
    split: [1,
      2]
    tagged: !secret code
    anchored: &a yes
    multi: one
      two
    empty:
`;

const at = (needle: string, text = yaml) =>
  blueprintInputAt(text, text.indexOf(needle) + 1);

test("finds a one line value under use_blueprint input", () => {
  const spot = at("motion_entity");
  assert.equal(spot?.input, "motion_entity");
  assert.equal(spot?.path, "homeassistant/motion_light.yaml");
  assert.equal(spot?.source, "binary_sensor.hall");
  assert.equal(yaml.slice(spot.start, spot.end), "binary_sensor.hall");
  assert.equal(at("binary_sensor.hall")?.input, "motion_entity");
});

test("reads values the way Home Assistant does", () => {
  const quoted = at('"mode"');
  assert.equal(quoted?.input, "mode");
  assert.equal(quoted?.source, "'on'");
  assert.equal(quoted?.value, "on");
  assert.deepEqual(at("wait")?.value, [1, 2]);
  assert.equal(
    at("x: on", "use_blueprint:\n  path: a.yaml\n  input:\n    x: on\n")?.value,
    true,
  );
});

test("leaves values it cannot replace exactly alone", () => {
  for (const key of ["folded", "split", "tagged", "anchored", "multi"])
    assert.equal(at(key), undefined, key);
  assert.equal(at("path"), undefined);
  assert.equal(at("x", yaml + "    x: value junk: x\n"), undefined);
  assert.equal(at("alias"), undefined);
  assert.equal(
    at("x", "use_blueprint:\n  path: a.yaml\n  input: {x: 1}\n"),
    undefined,
  );
  assert.equal(
    at("x", "use_blueprint:\n  path: a.yaml\n  input:\n    x: 1\n  x: [\n"),
    undefined,
  );
  assert.equal(
    at(
      "x",
      "action:\n  - use_blueprint:\n      path: a.yaml\n      input:\n        x: 1\n",
    ),
    undefined,
  );
});

test("writes one line of YAML that reads back alike in 1.1 and 1.2", () => {
  const cases: [unknown, string][] = [
    ["light.hall", "light.hall"],
    ["on", '"on"'],
    ["Yes", '"Yes"'],
    ["y", '"y"'],
    ["012", '"012"'],
    ["0o12", '"0o12"'],
    ["1.5", '"1.5"'],
    ["12:30", '"12:30"'],
    ["null", '"null"'],
    ["<<", '"<<"'],
    ["", '""'],
    ["a: b", '"a: b"'],
    ["# x", '"# x"'],
    ["two words", "two words"],
    ["two\nlines", '"two\\nlines"'],
    [true, "true"],
    [null, "null"],
    [3, "3"],
    [-2.5, "-2.5"],
    [["light.a", "on"], '[light.a, "on"]'],
    [{ entity_id: ["light.a"], on: 1 }, '{entity_id: [light.a], "on": 1}'],
  ];
  for (const [value, text] of cases)
    assert.equal(blueprintInputText(value), text, JSON.stringify(value));
  for (const value of [1e21, Number.NaN, Infinity, undefined])
    assert.equal(blueprintInputText(value), undefined, String(value));
  assert.equal(blueprintInputText(new Date(0)), undefined);
  assert.equal(blueprintInputText(JSON.parse('{"__proto__": 1}')), undefined);
});

const motion: InstalledBlueprint = {
  path: "homeassistant/motion_light.yaml",
  name: "Motion-activated Light",
  inputs: [
    {
      id: "motion_entity",
      name: "Motion Sensor",
      required: true,
      selector: { text: {} },
    },
    { id: "mode", name: "Mode", required: false, selector: { text: {} } },
  ],
};

function fixture(text: string, answer?: string) {
  let current = true;
  let installed = [motion];
  const applied: { range: { start: number; end: number }; text: string }[] = [];
  const prefix = "automation:\n";
  const doc = fakeDocument(() => prefix + text, {
    uri: { scheme: "spook", toString: () => "spook:/hall" },
  });
  vscode.workspace.textDocuments = [doc];
  vscode.workspace.applyEdit = async (edit: { edits: typeof applied }) => {
    applied.push(...edit.edits);
    return true;
  };
  const prompts: unknown[] = [];
  vscode.window.showInputBox = async (options: { value?: string }) => {
    prompts.push(options.value);
    return answer;
  };
  const messages: string[] = [];
  vscode.window.showWarningMessage = vscode.window.showInformationMessage = (
    message: string,
  ) => void messages.push(message);
  const source = {
    text,
    start: prefix.length,
    kind: "automation",
    current: () => current,
    data: { blueprints: async () => installed },
  } as unknown as CompletionSource;
  const disposable = registerBlueprintEditing(async () => source);
  return {
    doc,
    applied,
    prompts,
    messages,
    run: (needle: string, delta = 1) =>
      registered["spook.editBlueprintInput"]({
        uri: "spook:/hall",
        offset: prefix.length + text.indexOf(needle) + delta,
      }),
    actions: (needle: string, only?: unknown) =>
      registered.actions.provider.provideCodeActions(
        doc,
        { start: prefix.length + text.indexOf(needle) + 1 },
        { only },
        { isCancellationRequested: false },
      ),
    edit() {
      doc.version++;
    },
    leave() {
      current = false;
    },
    hideMode() {
      installed = [
        {
          ...motion,
          inputs: motion.inputs.map((input) =>
            input.id === "mode"
              ? {
                  ...input,
                  visible: [{ field: "motion_entity", value: "other" }],
                }
              : input,
          ),
        },
      ];
    },
    change() {
      installed = [{ ...motion, inputs: motion.inputs.slice(0, 1) }];
    },
    dispose: () => disposable.dispose(),
  };
}

const managed = `alias: Hall
use_blueprint:
  path: homeassistant/motion_light.yaml
  input:
    motion_entity: binary_sensor.hall # keep me
    mode: plain
`;

test("replaces only the value and keeps the comment", async () => {
  const home = fixture(managed, "on");
  await home.run("motion_entity");
  assert.deepEqual(home.prompts, ["binary_sensor.hall"]);
  assert.equal(home.applied.length, 1);
  const [{ range, text }] = home.applied;
  assert.equal(text, '"on"');
  assert.equal(home.doc.getText(range), "binary_sensor.hall");
  const full = home.doc.getText();
  const after = full.slice(0, range.start) + text + full.slice(range.end);
  assert.match(after, /motion_entity: "on" # keep me\n/);
  home.dispose();
});

test("offers a quick fix and a refactor on installed inputs only", async () => {
  const home = fixture(managed + "    unknown: 1\n");
  const [action] = await home.actions("mode");
  assert.equal(action.title, "Edit blueprint input “Mode”…");
  assert.equal(action.kind, vscode.CodeActionKind.QuickFix);
  assert.equal(action.command.command, "spook.editBlueprintInput");
  const [refactor] = await home.actions(
    "mode",
    vscode.CodeActionKind.RefactorRewrite,
  );
  assert.equal(refactor.kind, vscode.CodeActionKind.RefactorRewrite);
  assert.equal(await home.actions("unknown"), undefined);
  assert.equal(await home.actions("alias"), undefined);
  home.dispose();
});

test("drops the edit when the document, home or blueprint changes", async () => {
  for (const move of ["edit", "leave", "change"] as const) {
    const home = fixture(managed, "new");
    vscode.window.showInputBox = async () => {
      home[move]();
      return "new";
    };
    await home.run("mode");
    assert.deepEqual(home.applied, [], move);
    home.dispose();
  }
});

test("does nothing when the value stays the same or is not editable", async () => {
  const same = fixture(managed, "plain");
  await same.run("mode");
  assert.deepEqual(same.applied, []);
  same.dispose();

  const folded = fixture(managed.replace("mode: plain", "mode: >\n      x"));
  await folded.run("mode");
  assert.deepEqual(folded.prompts, []);
  assert.equal(folded.messages.length, 1);
  folded.dispose();
});

test("fill a blank input at the cursor and preserve spacing, comments and line endings", async () => {
  for (const [blank, filled] of [
    ["mode:", "mode: night"],
    ["mode: ", "mode: night"],
    ["mode:   ", "mode:   night"],
    ["mode: # keep", "mode: night # keep"],
    ['"mode":   # keep', '"mode": night   # keep'],
  ]) {
    const source = managed
      .replace("mode: plain", blank)
      .replaceAll("\n", "\r\n");
    const home = fixture(source, "night");
    const [action] = await home.actions(blank);
    assert.ok(action, blank);
    await home.run(blank, blank.split("#")[0].length);
    assert.deepEqual(home.prompts, [undefined]);
    assert.equal(home.applied.length, 1, blank);
    const [{ range, text }] = home.applied;
    assert.equal(range.start, range.end);
    const full = home.doc.getText();
    assert.equal(
      full.slice(0, range.start) + text + full.slice(range.end),
      full.replace(blank, filled),
    );
    home.dispose();
  }
});

test("do not offer to replace a hidden input, a comment or a value on the next line", async () => {
  for (const replacement of [
    "mode: # note\n      nested: value",
    "mode:\n      - one",
    "mode: |\n      line",
    "mode:\n      plain",
    "mode: # note",
  ]) {
    const home = fixture(managed.replace("mode: plain", replacement), "night");
    const needle = replacement === "mode: # note" ? "note" : "mode:";
    assert.equal(await home.actions(needle), undefined, replacement);
    await home.run(needle);
    assert.deepEqual(home.prompts, []);
    assert.deepEqual(home.applied, []);
    home.dispose();
  }
  const hidden = fixture(managed.replace("mode: plain", "mode: "), "night");
  hidden.hideMode();
  assert.equal(await hidden.actions("mode:"), undefined);
  await hidden.run("mode:");
  assert.deepEqual(hidden.prompts, []);
  assert.deepEqual(hidden.applied, []);
  hidden.dispose();
});
