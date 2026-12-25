import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { configurationProjects } from "../../../src/editor/configuration/workspace.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, workspace = {};
  export const languages = {
    registerDocumentFormattingEditProvider(_,provider) {this.full=provider},
    registerDocumentRangeFormattingEditProvider(_,provider) {this.selection=provider},
  };
  export const Disposable = {from() {}}, TextEdit = {replace:(range,text)=>({range,text})};
  export class Range { constructor(start, end) { this.start = start; this.end = end; } }
`);
const { commands, window, workspace, languages } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerFormatting, registerConfigurationFormatting } =
  await import("../../../src/editor/yaml/format-provider.ts").finally(() =>
    hooks.deregister(),
  );

function fixture(scheme: string, text: string) {
  const calls: unknown[] = [];
  const messages: string[] = [];
  const doc = {
    uri: { scheme },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    offsetAt: (offset: number) => offset,
  };
  const editor = {
    document: doc,
    async edit(apply: (edit: unknown) => void, options: unknown) {
      calls.push(options);
      apply({
        replace({ start, end }: { start: number; end: number }, value: string) {
          calls.push({ start, end, value });
        },
      });
      return true;
    },
  };
  workspace.isTrusted = true;
  window.activeTextEditor = editor;
  window.showInformationMessage = (message: string) => messages.push(message);
  const state = {
    recognized: true,
    current: true,
    reads: 0,
    included: false,
    format: "all",
  };
  const projects = {
    async get(target: unknown) {
      assert.equal(target, doc);
      state.reads++;
      if (state.recognized)
        return {
          current: () => state.current,
          path: "part.yaml",
          data: {
            parents: () =>
              state.included ? [{ link: { tag: "!include" } }] : [],
          },
        };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  let run!: () => Promise<void>;
  commands.registerCommand = (name: string, command: typeof run) => {
    assert.equal(name, "spook.formatConfiguration");
    run = command;
  };
  registerFormatting(
    () => (state.recognized ? ({ kind: "automation" } as Draft) : undefined),
    () => assert.fail("explicit formatting must stay local"),
    projects,
  );
  return { run, doc, state, calls, messages, projects };
}

test("format the active configuration in one undoable edit, preserving tags and line endings", async () => {
  const text = "-   alias:   Hall\r\n    actions: !include actions.yaml\r\n";
  for (const scheme of ["file", "vscode-remote"]) {
    const { run, calls, state } = fixture(scheme, text);
    await run();
    assert.equal(state.reads, 1);
    assert.deepEqual(calls, [
      { undoStopBefore: true, undoStopAfter: true },
      {
        start: 0,
        end: text.length,
        value: "- alias: Hall\r\n  actions: !include actions.yaml\r\n",
      },
    ]);
  }
});

test("managed drafts use local draft formatting without sending templates or reading the workspace", async () => {
  const text = "variables:\n    lamp:   '{{states(\"light.hall\")}}'\n";
  const { run, calls, state } = fixture("spook", text);
  await run();
  assert.equal(state.reads, 0);
  assert.deepEqual(calls[1], {
    start: 0,
    end: text.length,
    value: "variables:\n  lamp: '{{states(\"light.hall\")}}'\n",
  });
});

test("ignore unknown, unsafe and unchanged documents", async () => {
  for (const scheme of ["spook", "file"]) {
    const other = fixture(scheme, "alias:   Hall");
    other.state.recognized = false;
    await other.run();
    assert.deepEqual(other.calls, []);
    assert.equal(other.messages.length, 1);
    for (const text of ["alias: Hall\n", "alias: [", "a: &a 1\nb: *missing"]) {
      const { run, calls } = fixture(scheme, text);
      await run();
      assert.deepEqual(calls, []);
    }
  }
});

test("a stale source, changed tab, closed document or revoked trust prevents edits", async () => {
  for (const stale of ["source", "version", "editor", "closed", "trust"]) {
    const { run, calls, state, doc } = fixture("file", "alias:   Hall");
    const pending = run();
    if (stale === "source") state.current = false;
    if (stale === "version") doc.version++;
    if (stale === "editor") window.activeTextEditor = undefined;
    if (stale === "closed") doc.isClosed = true;
    if (stale === "trust") workspace.isTrusted = false;
    await pending;
    assert.deepEqual(calls, [], stale);
  }
  const { run, state, calls } = fixture("file", "alias:   Hall");
  workspace.isTrusted = false;
  await run();
  assert.equal(state.reads, 0);
  assert.deepEqual(calls, []);
});

test("only file-backed configuration can format aliases", async () => {
  const text = "a:   &a 1\nb:   *a\n";
  const draft = fixture("spook", text);
  await draft.run();
  assert.deepEqual(draft.calls, []);
  const file = fixture("file", text);
  await file.run();
  assert.deepEqual(file.calls[1], {
    start: 0,
    end: text.length,
    value: "a: &a 1\nb: *a\n",
  });
});

test("only included files can forward a tagged scalar in explicit, document and range formatting", async () => {
  const text = '!include    "nested file.yaml" # keep\r\n';
  const output = text.replace("    ", " ");
  const { run, doc, state, calls, projects } = fixture("file", text);
  registerConfigurationFormatting({
    doc,
    source: projects.get,
    selector: [],
  } as unknown as Parameters<typeof registerConfigurationFormatting>[0]);
  const whole = () =>
    languages.full.provideDocumentFormattingEdits(doc, {}, {});
  const range = { start: 0, end: text.length };
  const selection = () =>
    languages.selection.provideDocumentRangeFormattingEdits(doc, range, {}, {});
  await run();
  assert.deepEqual(calls, []);
  assert.deepEqual(await whole(), []);
  assert.deepEqual(await selection(), []);
  state.included = true;
  await run();
  assert.deepEqual(calls[1], { ...range, value: output });
  assert.equal((await whole())[0].text, output);
  assert.deepEqual(await selection(), [{ range, text: output }]);
  const pending = selection();
  doc.version++;
  assert.deepEqual(await pending, []);
  state.current = false;
  assert.deepEqual(await whole(), []);
});

function linked(scheme: string, text: string, area = "root") {
  const { doc, state } = fixture(scheme, text);
  const sent: string[] = [];
  let active = true;
  const remote = {
    client: {
      result: { capabilities: ["template.format"] },
      async request(type: string, { template }: { template: string }) {
        assert.equal(type, "spook/template/format");
        sent.push(template);
        return {
          changed: true,
          formatted: template.replace("{{", "{{ ").replace("}}", " }}"),
        };
      },
    },
  };
  const source = {
    path: "configuration.yaml",
    current: () => state.current,
    data: { area: () => area, domain: () => undefined, parents: () => [] },
  };
  const args = [
    { doc, selector: [], source: async () => source },
    async () => (active ? { current: () => active } : undefined),
    () => remote,
  ] as unknown as Parameters<typeof registerConfigurationFormatting>;
  workspace.getConfiguration = (section: string) => ({
    get(key: string) {
      assert.equal(section + "." + key, "spook.yaml.format");
      return state.format;
    },
  });
  registerConfigurationFormatting(...args);
  return {
    sent,
    state,
    unlink: () => {
      active = false;
    },
    whole: () => languages.full.provideDocumentFormattingEdits(doc, {}, {}),
    range: (start: number, end: number) =>
      languages.selection.provideDocumentRangeFormattingEdits(
        doc,
        { start, end },
        {},
        {},
      ),
  };
}

test("linked and mounted formatting sends only recognized expressions and preserves list prefixes", async () => {
  const text = `automation:
  - alias: Lamp
    triggers: []
    actions:
      - action: light.turn_on
        data:
          brightness: "{{a}}"
  - alias: Another
    triggers: []
    actions:
      - action: light.turn_on
        data:
          brightness: "{{b}}"
other:
  key: !secret abc
  message: "{{private}}"
`;
  for (const scheme of ["file", "spook-config"]) {
    const h = linked(scheme, text);
    const all = await h.whole();
    assert.deepEqual(h.sent, ["{{a}}", "{{b}}"]);
    assert.equal(
      all[0].text,
      text.replace("{{a}}", "{{ a }}").replace("{{b}}", "{{ b }}"),
    );
    h.sent.length = 0;
    const start = text.indexOf('"{{b}}"');
    assert.deepEqual(await h.range(start, start + 7), [
      { range: { start, end: start + 7 }, text: '"{{ b }}"' },
    ]);
    assert.deepEqual(h.sent, ["{{b}}"]);
    h.sent.length = 0;
    assert.deepEqual(await h.range(start + 1, start + 6), []);
    h.unlink();
    assert.deepEqual(await h.whole(), []);
    assert.deepEqual(h.sent, []);
  }
});

test("without templates the YAML is still formatted and nothing is sent", async () => {
  const text = `script:
  hallway:
    alias:   Hall
    sequence:
      - action: light.turn_on
        data:
          brightness: "{{a}}"
`;
  const h = linked("file", text);
  h.state.format = "yaml";
  const [{ text: formatted }] = await h.whole();
  assert.equal(formatted, text.replace("alias:   Hall", "alias: Hall"));
  assert.deepEqual(h.sent, []);
});

test("template formatting discards a late result after unlink", async () => {
  const h = linked(
    "file",
    `script:
  hallway:
    sequence:
      - action: light.turn_on
        data:
          brightness: "{{a}}"
`,
  );
  const result = h.whole();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(h.sent, ["{{a}}"]);
  h.unlink();
  assert.deepEqual(await result, []);
});

test("do not transmit Jinja from an anchored script collection or restricted workspace", async () => {
  const script = `script: &shared
  hallway:
    sequence:
      - action: light.turn_on
        data:
          brightness: "{{a}}"
copy: *shared
`;
  const anchored = linked("file", script);
  await anchored.whole();
  assert.deepEqual(anchored.sent, []);
  const restricted = linked(
    "spook-config",
    script.replace(" &shared", "").replace("copy: *shared", ""),
  );
  workspace.isTrusted = false;
  await restricted.whole();
  assert.deepEqual(restricted.sent, []);
});
