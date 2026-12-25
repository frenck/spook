import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, LanguageModelTool } from "vscode";

import manifest from "../../../package.json" with { type: "json" };
import { settings } from "../../settings.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const lm={}, window={}, workspace={}, EndOfLine={CRLF:2};
 export class LanguageModelToolResult {constructor(content){this.content=content}}
 export class LanguageModelTextPart {constructor(value){this.value=value}}
`);
const { lm, window, workspace } = await import(api);
const yamlModule = new URL(import.meta.resolve("yaml"));
const countedYaml =
  "data:text/javascript," +
  encodeURIComponent(`
  export * from "${yamlModule}";
  import * as yaml from "${yamlModule}";
  export let parses = 0;
  export function parseDocument(...args) {
    parses++;
    return yaml.parseDocument(...args);
  }
`);
const counter = await import(countedYaml);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "yaml") return { url: countedYaml, shortCircuit: true };
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerEditorTools } =
  await import("../../../src/editor/copilot/tools.ts");
const { project } =
  await import("../../../src/editor/configuration/project.ts");
hooks.deregister();

async function host(text: string, scheme = "file") {
  const tools = new Map<string, LanguageModelTool<object>>();
  const subscriptions: ExtensionContext["subscriptions"] = [];
  lm.registerTool = (name: string, tool: LanguageModelTool<object>) => {
    tools.set(name, tool);
    return { dispose: () => tools.delete(name) };
  };
  const state = {
    aiDisabled: false,
    enabled: undefined as boolean | undefined,
    home: { home: "private" },
    valid: true,
    cancel: false,
  };
  workspace.isTrusted = true;
  workspace.getConfiguration = () => ({
    get: (key: string, fallback: boolean) =>
      key === "disableAIFeatures"
        ? state.aiDisabled
        : (state.enabled ?? fallback),
  });
  const cursor = { isEqual: (other: unknown) => other === cursor };
  const doc = {
    uri: { scheme, path: "/private.yaml" },
    version: 2,
    isClosed: false,
    isDirty: true,
    offsetAt: (pos: unknown) =>
      typeof pos === "number"
        ? pos
        : Math.max(0, text.indexOf("light.private")),
    positionAt: (i: number) => ({
      line: text.slice(0, i).split("\n").length - 1,
      character: 0,
    }),
    getText: () => text,
  };
  const selection = { active: cursor, isEmpty: true };
  window.activeTextEditor = {
    document: doc,
    selection,
    selections: [selection],
  };
  const files: Record<string, string> = {
    "configuration.yaml": "automation: !include private.yaml",
    "private.yaml": text,
  };
  let data = await project({
    async list() {
      return Object.keys(files).map((name) => ({ name, directory: false }));
    },
    async read(path) {
      return files[path];
    },
  });
  const draft = {
    home: "private",
    original: "private",
    kind: "automation",
    conflict: true,
    isNew: false,
  };
  const trace = {
    text,
    home: "private",
    domain: "automation",
    index: 22,
    run: { outcome: "Failed", id: "private" },
    steps: Array.from({ length: 25 }, (_, i) => ({
      path: "private",
      detail: "private",
      failed: i === 22,
      outcome: i === 22 ? "Template error" : "Recorded",
    })),
    ranges: new Map([["private", { start: 0 }]]),
  };
  let reads = 0;
  const editor = {
    current: () => state.home,
    trace: () => trace,
    linked: () => true,
    lookup: () => (scheme === "spook" ? draft : undefined),
    source: async () => {
      reads++;
      return { data, path: "private.yaml", current: () => state.valid };
    },
  };
  registerEditorTools(
    { subscriptions } as ExtensionContext,
    editor as unknown as Parameters<typeof registerEditorTools>[1],
  );
  async function invoke(name = "spook_project_context", input: object = {}) {
    const tool = tools.get(name)!;
    const result = await tool.invoke(
      { input, toolInvocationToken: undefined },
      {
        get isCancellationRequested() {
          return state.cancel;
        },
      } as import("vscode").CancellationToken,
    );
    const output = (result!.content[0] as { value: string }).value;
    assert.ok(!output.includes("private"), output);
    return JSON.parse(output);
  }
  return {
    doc,
    draft,
    tools,
    state,
    invoke,
    subscriptions,
    rescan: () => {
      data = Object.create(data);
    },
    reads: () => reads,
  };
}
const yaml =
  "- triggers: []\n  actions:\n    - action: light.turn_on\n      target:\n        entity_id: light.private";
test("editor tools default on in trusted contexts and request confirmation", async () => {
  const { tools, subscriptions } = await host(yaml);
  const { languageModelTools: entries } = manifest.contributes;
  assert.deepEqual(
    [...tools.keys()],
    entries.map((e) => e.name),
  );
  for (const entry of entries) {
    assert.match(
      entry.when,
      /^isWorkspaceTrusted && !config\.chat\.disableAIFeatures && config\.spook\.ai\.editorTools && /,
    );
    assert.equal(entry.inputSchema.additionalProperties, false);
    if (
      entry.name === "spook_validate_proposal" ||
      entry.name === "spook_stage_proposal"
    )
      assert.deepEqual(entry.inputSchema.required, ["yaml"]);
    else if (entry.name === "spook_scenario")
      assert.deepEqual(entry.inputSchema.required, ["event"]);
    else assert.deepEqual(entry.inputSchema.properties, {});
    const prepared = await tools.get(entry.name)!.prepareInvocation!(
      { input: {} },
      { isCancellationRequested: false } as import("vscode").CancellationToken,
    );
    assert.ok(prepared?.confirmationMessages);
  }
  const setting = settings["spook.ai.editorTools"];
  assert.equal(setting?.default, true);
  assert.equal(setting.scope, "application");
  subscriptions.forEach((d) => d.dispose());
  assert.equal(tools.size, 0);
});
test("local and remote files retain distinct save semantics and indexed reference locations", async () => {
  for (const scheme of ["file", "spook-config"]) {
    const { invoke } = await host(yaml, scheme);
    const summary = await invoke();
    assert.equal(summary.kind, "automation");
    assert.equal(
      summary.source,
      scheme === "file" ? "project file" : "remote configuration",
    );
    const refs = await invoke("spook_resolve_reference");
    assert.equal(refs.occurrences, 1);
    assert.equal(refs.occurrencesByFileDomain.automation, 1);
    const proposed = await invoke("spook_validate_proposal", {
      yaml: "triggers: []\nactions: []",
    });
    assert.equal(proposed.findings[0].code, "proposal.rootShape");
    assert.match(proposed.findings[0].hint, /spookProject/);
    assert.match(proposed.scope, /spookValidateProposal again/);
    assert.deepEqual(refs.currentFileLines, [5]);
    assert.equal((await invoke("spook_validate_document")).total, 0);
  }
});
test("Auto Save can leave a clean editor with an unpublished managed draft", async () => {
  const { invoke, doc, reads } = await host("alias: private", "spook");
  doc.isDirty = false;
  const summary = await invoke();
  assert.equal(summary.changedFromBase, true);
  assert.equal(summary.unsavedBuffer, false);
  assert.equal(summary.conflict, true);
  const result = await invoke("spook_validate_document");
  assert.equal(result.total, 2);
  assert.match(result.findings[0].hint, /triggers/);
  assert.match(result.findings[1].hint, /actions/);
  assert.equal((await invoke("spook_resolve_reference")).status, "unavailable");
  assert.equal(reads(), 0);
});
test("parser output is bounded and excludes document data", async () => {
  const { invoke } = await host("private: private\n".repeat(26));
  const result = await invoke("spook_validate_document");
  assert.equal(result.truncated, true);
  assert.equal(result.findings.length, 20);
  assert.equal(result.findings[0].code, "DUPLICATE_KEY");
});
test("deny before project access and discard late results", async () => {
  const { state, invoke, doc, reads } = await host(yaml);
  state.aiDisabled = true;
  assert.equal((await invoke()).status, "unavailable");
  state.aiDisabled = false;
  state.enabled = false;
  assert.equal((await invoke()).status, "unavailable");
  state.enabled = true;
  workspace.isTrusted = false;
  assert.equal((await invoke()).status, "unavailable");
  workspace.isTrusted = true;
  doc.uri.path = "/secrets.yaml";
  assert.equal((await invoke()).status, "unavailable");
  assert.equal(reads(), 0);
  doc.uri.path = "/private.yaml";
  for (const change of [
    () => doc.version++,
    () => (state.home = { home: "private" }),
    () => (state.cancel = true),
    () => (state.enabled = false),
    () => (state.valid = false),
    () => (workspace.isTrusted = false),
    () => (window.activeTextEditor = undefined),
  ]) {
    state.enabled = state.valid = workspace.isTrusted = true;
    state.cancel = false;
    const pending = invoke();
    change();
    assert.equal((await pending).status, "unavailable");
  }
});

test("managed parser warnings never return raw YAML tag text", async () => {
  const { invoke } = await host("alias: !private value", "spook");
  const { findings } = await invoke("spook_validate_document");
  assert.equal(findings[0].code, "TAG_RESOLVE_FAILED");
  assert.equal(findings[0].hint, undefined);
});

test("hosts without a working tool API can still activate", () => {
  const subscriptions: ExtensionContext["subscriptions"] = [];
  for (const register of [
    undefined,
    () => {
      throw new Error("disabled");
    },
  ]) {
    lm.registerTool = register;
    registerEditorTools(
      { subscriptions } as ExtensionContext,
      {} as Parameters<typeof registerEditorTools>[1],
    );
    assert.equal(subscriptions.length, 0);
  }
});

test("proposal checks are isolated from the managed editor and reject invalid inputs", async () => {
  const { invoke, doc, reads } = await host("alias: private", "spook");
  const check = (input: object) => invoke("spook_validate_proposal", input);
  for (const input of [
    {},
    { yaml: " " },
    { yaml: "a".repeat(100001) },
    { yaml: "a", target: "active" },
    { yaml: "a", path: "private" },
    { yaml: "password: private" },
    { yaml: "triggers: []\nactions: []\n```" },
  ])
    assert.equal((await check(input)).status, "unavailable");
  assert.equal(
    (await check({ yaml: "- private" })).findings[0].code,
    "draft.structure",
  );
  assert.equal((await check({ yaml: "triggers: []\nactions: []" })).total, 0);
  assert.equal(
    (await check({ yaml: "```yaml\ntriggers: []\nactions: []\n```" })).total,
    0,
  );
  assert.equal((await invoke("spook_validate_document")).total, 2);
  assert.equal(doc.getText(), "alias: private");
  assert.equal(reads(), 0);
});
test("validate a selection replacement in the surrounding remote document", async () => {
  const { invoke, doc } = await host("private: 1\r\nnext: 2", "spook-config");
  const editor = window.activeTextEditor;
  const input = { yaml: "private", target: "selection" };
  editor.selection.isEmpty = true;
  assert.equal(
    (await invoke("spook_validate_proposal", input)).status,
    "unavailable",
  );
  Object.assign(editor.selection, { isEmpty: false, start: 12, end: 16 });
  editor.selections = [editor.selection];
  const result = await invoke("spook_validate_proposal", input);
  assert.equal(result.findings[0].line, 2);
  assert.equal(result.findings[0].column, 1);
  assert.equal(result.findings[0].code, "DUPLICATE_KEY");
  assert.equal(doc.getText(), "private: 1\r\nnext: 2");
  assert.equal((await invoke("spook_validate_document")).total, 0);
});
test("cursor structure, project counts and connected versions omit names", async () => {
  const { invoke, state } = await host(yaml);
  Object.assign(state.home, {
    client: {
      homeassistant: "2026.12.1",
      result: { version: "private", capabilities: ["editor.validate"] },
    },
  });
  const result = await invoke();
  assert.equal(result.capabilities.homeAssistant, "2026.12.1");
  assert.equal(result.capabilities.serverValidation, true);
  assert.equal(result.capabilities.spook, undefined);
  const cursor = await invoke("spook_selection");
  assert.deepEqual(
    cursor.blocks.map((b: { field: string }) => b.field),
    ["actions", "target"],
  );
  assert.equal((await invoke("spook_project")).activeFileParents, 1);
  assert.equal((await invoke("spook_draft_diff")).status, "unavailable");
});
test("draft comparison withholds custom keys and template values", async () => {
  const { invoke, draft } = await host(
    "alias: '{{ states(\"light.private\") }}'\nprivate: true",
    "spook",
  );
  draft.original = "alias: old\nmode: single";
  const diff = await invoke("spook_draft_diff");
  assert.deepEqual(diff.changes, [
    { field: "alias", change: "modified" },
    { field: "mode", change: "removed" },
  ]);
  assert.equal(diff.otherFields, 1);
  assert.equal((await invoke("spook_selection")).template, true);
  assert.equal((await invoke("spook_project")).status, "unavailable");
});
test("only the active home's open recording supplies bounded outcomes", async () => {
  const { invoke, state, reads } = await host(yaml, "spook-trace");
  const trace = await invoke("spook_trace");
  assert.equal(trace.steps.length, 20);
  assert.equal(
    trace.steps.find((s: { step: number }) => s.step === 23).outcome,
    "Template error",
  );
  assert.equal(trace.selectedStep, 23);
  assert.equal((await invoke()).status, "unavailable");
  state.home = { home: "other" };
  assert.equal((await invoke("spook_trace")).status, "unavailable");
  assert.equal(reads(), 0);
});

test("draft behavior compares the unpublished revision against the local base", async () => {
  const text = "mode: restart\ntriggers: []\nactions: []";
  const { invoke, draft } = await host(text, "spook");
  draft.original = text.replace("restart", "single");
  const diff = await invoke("spook_draft_diff");
  assert.deepEqual(diff.behavior.changes, [
    { kind: "mode", before: "single", after: "restart" },
  ]);
  assert.equal((await invoke("spook_health")).status, "unavailable");
  assert.equal((await invoke("spook_impact")).status, "unavailable");
});

test("one context request uses the current revision for local checks, ownership and cursor evidence", async () => {
  const { invoke, reads } = await host(yaml);
  const summary = await invoke();
  assert.deepEqual(summary.ownership, {
    parents: 1,
    via: ["!include"],
    shape: "list",
  });
  assert.equal(summary.references.occurrences, 1);
  assert.equal(summary.cursorContext.cursorLine, 5);
  assert.equal(summary.localChecks.total, 0);
  assert.equal(reads(), 1);
});

test("proposal handles bind evidence to a document, home and project scan", async () => {
  const { invoke, state, doc, rescan } = await host(yaml);
  const { contextId } = await invoke();
  assert.ok(contextId);
  const input = { yaml, contextId };
  assert.equal(
    (await invoke("spook_validate_proposal", input)).target,
    "document",
  );
  const old = window.activeTextEditor;
  window.activeTextEditor = { ...old, document: { ...doc } };
  assert.equal(
    (await invoke("spook_validate_proposal", input)).status,
    "unavailable",
  );
  window.activeTextEditor = old;
  state.home = { ...state.home };
  assert.equal(
    (await invoke("spook_validate_proposal", input)).status,
    "unavailable",
  );
  const next = await invoke();
  assert.notEqual(next.contextId, contextId);
  rescan();
  assert.equal(
    (
      await invoke("spook_validate_proposal", {
        yaml,
        contextId: next.contextId,
      })
    ).status,
    "unavailable",
  );
  const latest = await invoke();
  doc.version++;
  assert.equal(
    (
      await invoke("spook_validate_proposal", {
        yaml,
        contextId: latest.contextId,
      })
    ).status,
    "unavailable",
  );
});

test("Copilot shares draft parses until the base or editor revision changes", async () => {
  const text = "mode: restart\ntriggers: []\nactions: []";
  const { invoke, draft, doc } = await host(text, "spook");
  draft.original = text.replace("restart", "single");
  const count = counter.parses;
  const first = await invoke("spook_draft_diff");
  assert.equal(first.behavior.changes[0].before, "single");
  assert.equal(counter.parses - count, 2);
  draft.conflict = false;
  assert.equal((await invoke("spook_draft_diff")).conflict, false);
  assert.equal(counter.parses - count, 2);
  draft.original = text.replace("restart", "queued");
  const rebased = await invoke("spook_draft_diff");
  assert.equal(rebased.behavior.changes[0].before, "queued");
  assert.equal(counter.parses - count, 3);
  doc.version++;
  doc.getText = () => text.replace("restart", "parallel");
  const edited = await invoke("spook_draft_diff");
  assert.equal(edited.behavior.changes[0].after, "parallel");
});

test("template cursor context shares the current document parse", async () => {
  const { invoke } = await host(`alias: '{{ states("light.private") }}'`);
  const count = counter.parses;
  assert.equal(
    (await invoke("spook_project_context")).cursorContext.template,
    true,
  );
  assert.equal((await invoke("spook_selection")).template, true);
  assert.equal(counter.parses - count, 1);
});
