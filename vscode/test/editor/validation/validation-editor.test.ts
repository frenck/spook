import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type {
  CodeAction,
  Diagnostic,
  ExtensionContext,
  TextDocument,
} from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

import { suggestions } from "../../../src/editor/cleanup/analysis.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, languages={}, window={}, workspace={};
  export const Uri={parse: value => new URL(value)};
  export const CodeActionKind={}, ProgressLocation={};
  export class CodeAction {constructor(title){this.title=title}}
  export class WorkspaceEdit {
    changes=[];
    replace(uri,range,text,metadata){this.changes.push({range,text,metadata})}
  }
  export const DiagnosticSeverity={Error:0,Warning:1,Information:2};
  export class Diagnostic {constructor(range,message,severity){Object.assign(this,{range,message,severity})}}
  export class Range {
    constructor(start,end){Object.assign(this,{start,end})}
    intersection(other){return this.start<=other.end && this.end>=other.start}
  }
  export class Selection extends Range {}
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class TabInputTextDiff {}
`);
const { commands, languages, window, workspace, TabInputText, Range } =
  await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerValidation, syntaxActions } =
  await import("../../../src/editor/validation/validation-editor.ts");
const { configurationSyntaxIssues } =
  await import("../../../src/editor/validation/configuration-syntax.ts");
hooks.deregister();

const text = `actions:
  - action: "script.greet"
  - action: script.turn_on
    target: {entity_id: script.renamed}
  - action: script.turn_on
    target: {entity_id: script.greet}
  - action: script.other`;

type Payload = { check_devices?: string[] };

function fixture(oldSyntax = true) {
  const draft = {
    home: "https://one.test",
    kind: "automation",
    key: "test",
    ref: { kind: "automation", id: "automation.test" },
  } as Draft;
  const doc = {
    uri: { scheme: "spook", toString: () => "spook://test" },
    version: 1,
    getText: () => text,
    positionAt: (i: number) => i,
  } as unknown as TextDocument;
  function script(key: string) {
    const source = {
      ...doc,
      uri: { scheme: "spook", toString: () => "spook://" + key },
      getText: () => "fields: {message: {required: true}}\nsequence: []",
    };
    const owner = {
      home: draft.home,
      kind: "script",
      key,
      original: "sequence: []",
    };
    return { source, owner };
  }
  const greet = script("greet");
  const other = script("other");
  const changed = new Set(["script.greet"]);
  const messages: string[] = [];
  const published: Diagnostic[][] = [];
  const payloads: unknown[] = [];
  const issues: unknown[] = [];
  const needed: { domain: string; name: string }[] = [];
  let fails = false;
  const remote = {
    home: draft.home,
    address: draft.home,
    client: {
      result: { capabilities: ["editor.validate"] },
      async request(_type: string, payload: unknown) {
        payloads.push(payload);
        if (fails) throw new Error("Connection lost");
        return needed.length && !(payload as Payload).check_devices
          ? { not_loaded: needed }
          : { issues, truncated: false };
      },
    },
  } as unknown as Remote;
  const data = {
    async actions() {
      return {
        draftScripts: changed,
        services: { privateField: true },
      };
    },
    async scripts() {
      return {
        action: (id: string) =>
          id === "script.renamed" ? "script.greet" : undefined,
      };
    },
  };
  let deleted = 0;
  languages.createDiagnosticCollection = () => ({
    delete: () => deleted++,
    set(_uri: unknown, items: Diagnostic[]) {
      published.push(items);
    },
  });
  languages.registerCodeActionsProvider = () => {};
  Object.assign(workspace, {
    textDocuments: [doc, greet.source, other.source],
    getConfiguration(section: string) {
      return {
        get: (name: string, fallback: boolean) =>
          section === "spook.checks" && name === "oldSyntax"
            ? oldSyntax
            : fallback,
      };
    },
    onDidChangeTextDocument(handler: unknown) {
      workspace.edit = handler;
    },
    onDidCloseTextDocument(handler: unknown) {
      workspace.close = handler;
    },
    onDidChangeConfiguration() {},
    onDidSaveTextDocument() {},
  });
  Object.assign(window, {
    onDidChangeTextEditorSelection() {},
    onDidChangeActiveTextEditor() {},
  });
  let batch!: () => Promise<void>;
  commands.registerCommand = (_name: string, run: typeof batch) => {
    batch = run;
  };
  commands.executeCommand = () => {};
  window.activeTextEditor = undefined;
  window.showWarningMessage = (message: string) => messages.push(message);
  window.tabGroups = {
    all: [{ tabs: [{ input: new TabInputText(doc.uri) }] }],
  };
  window.withProgress = (_opts: unknown, run: Function) =>
    run({ report() {} }, {});
  window.setStatusBarMessage = (message: string) => messages.push(message);
  const validation = registerValidation(
    { subscriptions: [] } as unknown as ExtensionContext,
    (uri) =>
      uri === doc.uri
        ? draft
        : ([greet, other].find((item) => item.source.uri === uri)
            ?.owner as unknown as Draft),
    () => remote,
    () => data as unknown as HomeData,
  );
  return {
    issues,
    needed,
    greet,
    other,
    changed,
    refresh: validation.refreshScriptNotes,
    manual: () => validation.manual(doc, draft),
    rejected: () => validation.rejected(doc, draft),
    batch,
    doc,
    data,
    published,
    messages,
    payloads,
    deleted: () => deleted,
    fail: () => (fails = true),
  };
}

test("manual and batch checks note changed script fields only at resolved call sites", async () => {
  const h = fixture();
  await h.manual();
  await h.batch();
  assert.equal(h.published.length, 2);
  for (const issues of h.published) {
    assert.deepEqual(
      issues.map(({ range }) =>
        text.slice(Number(range.start), Number(range.end)),
      ),
      ["script.greet", "script.turn_on"],
    );
    for (const note of issues) {
      assert.equal(note.severity, 2);
      assert.equal(note.code, "script.draft_fields");
      assert.match(note.message, /saved version of script\.greet/);
    }
  }
  assert.ok(
    h.messages.every((message) => message.includes("2 validation findings")),
  );
  assert.equal(h.payloads.length, 2);
  assert.doesNotMatch(JSON.stringify(h.payloads), /privateField|draftScripts/);
});

test("a mistake in the YAML has one message, and not another one of Home Assistant", async () => {
  const h = fixture();
  h.doc.getText = () => `triggers: []
actions:
  - action: light.turn_on
    target:
    entity_id: light.hall
`;
  h.issues.push({
    path: ["actions", 0, "target"],
    message: "expected a dictionary",
    code: "invalid_config",
    severity: "error",
  });
  await h.manual();
  assert.deepEqual(h.payloads, []);
  assert.deepEqual(h.published, []);
  assert.match(h.messages[0], /Fix YAML errors/);

  window.showErrorMessage = (message: string) => h.messages.push(message);
  await h.rejected();
  assert.match(h.messages[1], /^Not saved\. This line has 2 spaces too few\./);
});

test("batch validation leaves an open secrets file and a draft with !secret out of remote requests", async () => {
  const h = fixture();
  const sentinel = "PRIVATE_ALARM_CODE_SENTINEL";
  let reads = 0;
  const secrets = {
    uri: { scheme: "file", toString: () => "file:///config/secrets.yaml" },
    getText() {
      reads++;
      return `alarm_code: ${sentinel}`;
    },
  };
  workspace.textDocuments.push(secrets);
  window.tabGroups.all[0].tabs.push(
    { input: new TabInputText(secrets.uri) },
    { input: new TabInputText(h.greet.source.uri) },
  );
  Object.assign(h.greet.owner, { ref: { kind: "script", id: "script.greet" } });
  h.greet.source.getText = () =>
    "sequence:\n  - action: alarm_control_panel.alarm_disarm\n    data: {code: !secret alarm_code}";

  await h.batch();

  assert.equal(reads, 0);
  assert.deepEqual(h.payloads, [
    {
      kind: "automation",
      key: "test",
      config: {
        actions: [
          { action: "script.greet" },
          { action: "script.turn_on", target: { entity_id: "script.renamed" } },
          { action: "script.turn_on", target: { entity_id: "script.greet" } },
          { action: "script.other" },
        ],
      },
    },
  ]);
  assert.ok(
    !JSON.stringify([h.payloads, h.published, h.messages]).includes(sentinel),
  );
});

test("missing ownership still permits direct-call notes and stale checks publish nothing", async () => {
  const h = fixture();
  h.data.scripts = async () => {
    throw new Error("unavailable");
  };
  await h.manual();
  assert.equal(h.published[0].length, 1);
  h.data.actions = async () => {
    Object.assign(h.doc, { version: 2 });
    throw new Error("changed");
  };
  await h.manual();
  assert.equal(h.published.length, 1);
});

test("unavailable local field metadata never hides a remote error", async () => {
  const h = fixture();
  h.issues.push({
    severity: "error",
    code: "invalid_config",
    path: ["actions", 0, "action"],
    message: "Invalid action",
  });
  h.data.actions = async () => {
    throw new Error("offline");
  };
  await h.manual();
  assert.deepEqual(
    h.published[0].map((issue) => issue.code),
    ["invalid_config"],
  );
});

test("saving a script removes only its caller notes and preserves server findings", async () => {
  const h = fixture();
  h.changed.add("script.other");
  h.issues.push({
    severity: "warning",
    code: "legacy",
    path: ["actions"],
    message: "Check syntax",
  });
  await h.manual();
  assert.equal(h.published[0].length, 4);
  h.greet.owner.original = h.greet.source.getText();
  h.refresh();
  const remaining = h.published.at(-1)!;
  assert.deepEqual(
    remaining.map((item) => item.code),
    ["legacy", "script.draft_fields"],
  );
  assert.match(remaining[1].message, /script\.other/);
  h.refresh();
  assert.equal(h.published.length, 2);
  Object.assign(h.other.source, {
    version: 2,
    getText: () => h.other.owner.original,
  });
  workspace.edit({ document: h.other.source, contentChanges: [{}] });
  assert.deepEqual(
    h.published.at(-1)!.map((item) => item.code),
    ["legacy"],
  );
  assert.equal(h.payloads.length, 1);
});

test("closing the script or saving during ownership lookup cannot leave stale notes", async () => {
  const h = fixture();
  await h.manual();
  Object.assign(h.greet.source, { isClosed: true });
  workspace.close(h.greet.source);
  assert.deepEqual(h.published.at(-1), []);
  const pending = fixture();
  const scripts = pending.data.scripts;
  pending.data.scripts = async () => {
    pending.greet.owner.original = pending.greet.source.getText();
    pending.refresh();
    return scripts();
  };
  await pending.manual();
  assert.deepEqual(pending.published, [[]]);
});

test("script field notes skip unrelated script YAML while typing", async () => {
  const h = fixture();
  h.other.source.getText = () => assert.fail("read unrelated script");
  await h.manual();
  assert.equal(h.published[0].length, 2);
  for (const version of [2, 3, 4]) {
    Object.assign(h.other.source, { version });
    workspace.edit({ document: h.other.source, contentChanges: [{}] });
  }
  h.refresh();
  assert.equal(h.published.length, 1);
  assert.equal(h.payloads.length, 1);
});

test("a server style check does not repeat local cleanup or hide a real error", async () => {
  const h = fixture();
  Object.assign(h.doc, {
    getText: () => "actions: [{service: light.turn_on}]",
  });
  for (const severity of ["info", "error"])
    h.issues.push({
      code: "service_renamed",
      message: "Change service",
      path: ["actions", 0, "service"],
      severity,
    });
  await h.manual();
  assert.deepEqual(
    h.published.at(-1)?.map((d) => d.severity),
    [0],
  );
});

for (const enabled of [true, false]) {
  test(
    "manual and batch validation count a local legacy warning once when enabled=" +
      enabled,
    async () => {
      const h = fixture(enabled);
      const yaml = "actions: [{service: light.turn_on}]";
      Object.assign(h.doc, { getText: () => yaml });
      const revealed: number[] = [];
      window.activeTextEditor = {
        document: h.doc,
        revealRange(range: { start: number }) {
          revealed.push(range.start);
        },
      };
      h.issues.push({
        severity: "info",
        code: "service_renamed",
        message: "Change service",
        path: ["actions", 0, "service"],
      });
      await h.manual();
      await h.batch();
      assert.deepEqual(h.published, [[], []]);
      assert.deepEqual(revealed, enabled ? [yaml.indexOf("service")] : []);
      assert.match(
        h.messages[0],
        enabled
          ? /1 validation finding in Problems/
          : /Draft passed validation/,
      );
      assert.match(
        h.messages[1],
        enabled ? /1 validation finding$/ : /0 validation findings$/,
      );
    },
  );
}

test("turning off legacy cleanup never hides server errors at the same key", async () => {
  const h = fixture(false);
  Object.assign(h.doc, {
    getText: () => "actions: [{service: light.turn_on}]",
  });
  for (const severity of ["warning", "error"])
    h.issues.push({
      severity,
      code: "service_renamed",
      message: "Change service",
      path: ["actions", 0, "service"],
    });
  await h.manual();
  await h.batch();
  assert.deepEqual(
    h.published.map((list) => list.map((issue) => issue.severity)),
    [[0], [0]],
  );
  assert.ok(
    h.messages.every((message) => message.includes("1 validation finding")),
  );
});

function cleanupDocument(text: string) {
  return {
    uri: { scheme: "spook" },
    version: 1,
    positionAt: (i: number) => i,
    getText: (range?: { start: number; end: number }) =>
      range ? text.slice(range.start, range.end) : text,
  } as unknown as TextDocument;
}

function labels(action: CodeAction, review: boolean) {
  return (
    action.edit as unknown as {
      changes: {
        metadata: { label: string; needsConfirmation: boolean };
      }[];
    }
  ).changes.map(({ metadata }) => {
    assert.equal(metadata.needsConfirmation, review);
    return metadata.label;
  });
}

test("individual and bulk cleanup previews name each exact rename and never change a device trigger", () => {
  const text = `trigger:
  - 'platform': device
    device_id: abc
action:
  - service: light.turn_on
  - service: light.turn_off
`;
  const doc = cleanupDocument(text);
  const fixes = suggestions(doc, "automation");
  for (const scope of ["draft", "file"] as const) {
    const select = (word: string) =>
      syntaxActions(
        doc,
        new Range(text.indexOf(word), text.indexOf(word)),
        fixes,
        scope,
      );
    assert.deepEqual(select("device"), []);
    const actions = select("platform");
    assert.equal(actions.length, 3);
    const [one, preview, all] = actions;
    assert.ok(one.isPreferred);
    assert.ok(!preview.isPreferred && !all.isPreferred);
    assert.equal(preview.title, "Review platform → trigger…");
    assert.equal(one.title, "Rename “platform” to “trigger”");
    assert.equal(
      all.title,
      `Update all 5 legacy syntax uses in this ${scope} · trigger → triggers, action → actions, platform → trigger, service → action (×2)`,
    );
    assert.deepEqual(labels(one, false), ["platform → trigger"]);
    assert.deepEqual(labels(preview, true), ["platform → trigger"]);
    assert.deepEqual(labels(all, true), [
      "trigger → triggers",
      "action → actions",
      "platform → trigger",
      "service → action",
      "service → action",
    ]);
  }
});

test("fixes name the Spook problem they solve, so VS Code lists them first", () => {
  const text = "trigger:\n  - platform: time\n";
  const doc = cleanupDocument(text);
  const at = new Range(text.indexOf("platform"), text.indexOf("platform"));
  const problem = (source: string, touches: boolean) =>
    ({ source, range: { intersection: () => touches || undefined } }) as never;
  const own = problem("Spook", true);
  const actions = syntaxActions(
    doc,
    at,
    suggestions(doc, "automation"),
    "draft",
    [problem("YAML", true), problem("Spook", false), own],
  );
  assert.ok(actions.length);
  for (const action of actions) assert.deepEqual(action.diagnostics, [own]);
});

test("one dashboard migration previews all coordinated replacements", () => {
  const text =
    "tap_action: {action: 'call-service', service: light.turn_on, service_data: {}}";
  const changes = [
    ["call-service", "perform-action"],
    ["service:", "perform_action"],
    ["service_data", "data"],
  ].map(([name, replacement]) => {
    const start = text.indexOf(name);
    return {
      start,
      end: start + name.replace(":", "").length,
      text: replacement,
    };
  });
  const actions = syntaxActions(
    cleanupDocument(text),
    new Range(0, 0),
    [
      {
        title: "Use modern dashboard action syntax",
        findings: [
          {
            code: "dashboard_call_service",
            span: { start: 0, end: text.length },
          },
        ],
        changes,
      },
    ],
    "draft",
  );
  assert.equal(actions.length, 2);
  const [action, preview] = actions;
  assert.equal(
    preview.title,
    "Review call-service → perform-action, service → perform_action, service_data → data (3 edits)…",
  );
  assert.deepEqual(labels(preview, true), labels(action, false));
  assert.equal(
    action.title,
    "Use modern dashboard action syntax (3 edits) · call-service → perform-action, service → perform_action, service_data → data",
  );
});

const blog = "https://www.home-assistant.io/blog/";
const campaign =
  "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode";

test("local cleanup links only syntax covered in the release notes", () => {
  fixture();
  const doc = cleanupDocument(`trigger:
  - platform: state
    entity_id: light.hall
action:
  - service: light.turn_on
    'data_template': {}
  - service_template: light.turn_on
  - event: lights_changed
    event_data_template: {}
`);
  const issues = configurationSyntaxIssues(doc, "automation");
  const links = Object.fromEntries(
    issues.map(({ range, code }) => [
      doc.getText(range),
      typeof code === "object" ? [code.value, code.target.toString()] : code,
    ]),
  );
  const october = blog + "2024/10/02/release-202410/" + campaign;
  const templates = blog + "2020/09/17/release-115/" + campaign;
  assert.deepEqual(links, {
    trigger: ["top_level_renamed", october],
    platform: ["trigger_platform", october],
    action: ["top_level_renamed", october],
    service: ["service_renamed", blog + "2024/08/07/release-20248/" + campaign],
    "'data_template'": ["template_keys", templates],
    service_template: ["template_keys", templates],
    event_data_template: "template_keys",
  });
});

test("remote recommendations use the path key and keep server errors plain", async () => {
  const h = fixture();
  for (const severity of ["info", "error"])
    h.issues.push({
      code: "template_keys",
      message: "Change data_template",
      path: ["actions", 0, "data_template"],
      severity,
    });
  await h.manual();
  const [note, error] = h.published.at(-1)!;
  assert.ok(typeof note.code === "object");
  assert.equal(note.code.value, "template_keys");
  assert.equal(
    note.code.target.toString(),
    blog + "2020/09/17/release-115/" + campaign,
  );
  assert.equal(error.code, "template_keys");
});

test("batch validation skips a queued tab closed while the first draft is checked", async () => {
  const h = fixture();
  const tabs = window.tabGroups.all[0].tabs;
  Object.assign(h.greet.owner, { ref: { kind: "script", id: "script.greet" } });
  tabs.push({ input: new TabInputText(h.greet.source.uri) });
  const pending = h.batch();
  assert.equal(h.payloads.length, 1);
  tabs.pop();
  await pending;
  assert.equal(h.payloads.length, 1);
  assert.match(h.messages[0], /1 of 2 drafts checked/);
});

test("closing the final split suppresses in-flight batch findings for a cached document", async () => {
  const h = fixture();
  const tabs = window.tabGroups.all[0].tabs;
  tabs.push({ input: new TabInputText(h.doc.uri) });
  const pending = h.batch();
  tabs.pop();
  await pending;
  assert.equal(h.published.length, 1);
  const retry = h.batch();
  tabs.pop();
  await retry;
  assert.equal(h.payloads.length, 2);
  assert.equal(h.published.length, 1);
  assert.match(h.messages.at(-1)!, /0 of 1 drafts checked/);
});

test("trusted automatic validation skips apparent credentials and resumes after removal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture();
  const original = workspace.isTrusted;
  t.after(() => {
    workspace.isTrusted = original;
  });
  workspace.isTrusted = true;
  const edit = () => {
    workspace.edit({ document: h.doc, contentChanges: [{}] });
    t.mock.timers.tick(1000);
  };
  h.doc.getText = () => text + "\n# password: private";
  edit();
  assert.equal(h.payloads.length, 0);
  h.doc.getText = () => text;
  edit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.payloads.length, 1);
});

test("a check that comes by itself never asks, and lets the home install nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture();
  h.needed.push({ domain: "hue", name: "Philips Hue" });
  const original = workspace.isTrusted;
  t.after(() => {
    workspace.isTrusted = original;
  });
  workspace.isTrusted = true;

  workspace.edit({ document: h.doc, contentChanges: [{}] });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(h.payloads.length, 1);
  assert.equal((h.payloads[0] as Payload).check_devices, undefined);
  assert.deepEqual(h.messages, []);
});

test("a check that fails while somebody types leaves the findings where they are", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture();
  const original = workspace.isTrusted;
  t.after(() => {
    workspace.isTrusted = original;
  });
  workspace.isTrusted = true;
  h.doc.getText = () => "triggers: []\nactions: []\n";
  h.issues.push({
    severity: "error",
    code: "invalid_config",
    path: ["actions"],
    message: "Invalid action",
  });
  await h.manual();
  h.fail();

  workspace.edit({ document: h.doc, contentChanges: [{}] });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.payloads.length, 2);
  assert.equal(h.deleted(), 0);

  // Who asks for a check gets an error, and no old answer next to it.
  await assert.rejects(h.manual(), /Connection lost/);
  assert.equal(h.payloads.length, 3);
  assert.equal(h.deleted(), 1);
});

test("asks before the home installs something to check a draft", async () => {
  const h = fixture();
  h.needed.push({ domain: "hue", name: "Philips Hue" });
  const asked: { title: string; detail: string }[] = [];
  let answer: string | undefined;
  window.showWarningMessage = async (
    title: string,
    { detail }: { detail: string },
  ) => {
    asked.push({ title, detail });
    return answer;
  };
  const approved = () =>
    h.payloads.map((payload) => (payload as Payload).check_devices);

  await h.manual();
  assert.deepEqual(asked, [
    {
      title: "Let Home Assistant set up what automation.test needs?",
      detail:
        "Checking this can make Home Assistant set up or install something for Philips Hue.",
    },
  ]);
  assert.deepEqual(approved(), [undefined]);
  assert.deepEqual([h.published, h.messages], [[], []], "it did not pass");

  answer = "Check Anyway";
  await h.manual();
  assert.deepEqual(approved(), [undefined, undefined, ["hue"]]);
  assert.equal(h.published.length, 1);

  // Nothing is remembered: the next check asks again.
  await h.manual();
  assert.equal(asked.length, 3);
});

test("a draft that changed while the question was open is not checked", async () => {
  const h = fixture();
  h.needed.push({ domain: "hue", name: "Philips Hue" });
  window.showWarningMessage = async () => {
    Object.assign(h.doc, { version: 2 });
    return "Check Anyway";
  };
  await h.manual();
  assert.equal(h.payloads.length, 1);
});

test("a rejected save never asks to install something for its explanation", async () => {
  const h = fixture();
  h.needed.push({ domain: "hue", name: "Philips Hue" });
  await assert.rejects(h.rejected(), /set up or install/);
  assert.equal(h.payloads.length, 1);
  assert.deepEqual(h.messages, []);
});
