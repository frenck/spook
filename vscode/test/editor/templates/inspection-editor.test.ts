import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={registerCommand(id,fn){this[id]=fn}};
export const window={
  onDidChangeActiveTextEditor(fn){this.activate=fn},
  onDidChangeTextEditorSelection(fn){this.select=fn},
};
export const workspace={isTrusted:true,
  onDidChangeTextDocument(fn){this.edit=fn},
  onDidCloseTextDocument(fn){this.close=fn},
  registerTextDocumentContentProvider(_,provider){this.provider=provider}
};
export class Uri {
  static from({authority}){return authority}
  static parse(value){return Object.assign(new Uri(),{toString:()=>value})}
}
export const ViewColumn={Beside:2};
export class EventEmitter {fire(){}}
`);
const { commands, Uri, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerTemplateInspection } =
  await import("../../../src/editor/templates/inspect.ts");
hooks.deregister();

function host(
  source: Partial<CompletionSource> = {},
  expression = "{{ 1 }}",
  file = "",
) {
  const opened: string[] = [];
  const subscriptions: ((event: unknown) => void)[] = [];
  const sent: unknown[] = [];
  let stops = 0;
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: {
      async subscribe(
        _: string,
        fields: { template: string },
        listener: (event: unknown) => void,
      ) {
        assert.equal(fields.template, expression);
        sent.push(fields);
        subscriptions.push(listener);
        return () => stops++;
      },
    },
  } as unknown as Remote;
  const document = {
    version: 2,
    uri: { path: "/test.yaml", toString: () => "spook://test" },
    offsetAt: Number,
    getText: () => file,
  };
  const selection = {
    start: 11,
    end: 11,
    isEmpty: true,
    isEqual(other: unknown) {
      return other === this;
    },
  };
  const editor = { document, selection };
  window.activeTextEditor = editor;
  window.showTextDocument = (uri: string) => opened.push(uri);
  const clear = registerTemplateInspection(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      data: {} as HomeData,
      text: "value: " + JSON.stringify(expression),
      start: 0,
      ...source,
      current: () => true,
    }),
  );
  const render = commands["spook.renderTemplate"] as (
    guard?: unknown,
  ) => Promise<void>;
  return {
    sent,
    editor,
    document,
    clear,
    render,
    subscriptions,
    opened,
    stops: () => stops,
  };
}

test("manual previews explain missing run context even when a fallback succeeds", async () => {
  for (const kind of ["script", "automation"] as const) {
    const h = host({ kind }, "{{ forecast | default('none') }}");
    const pending = h.render();
    await Promise.resolve();
    h.subscriptions[0]({ result: "none" });
    await pending;
    const text = workspace.provider.provideTextDocumentContent(h.opened[0]);
    assert.match(text, /runs no actions/);
    assert.match(text, kind === "script" ? /script inputs/ : /trigger data/);
    assert.match(text, /action responses/);
    assert.match(text, /Try in Scratchpad/);
    assert.match(text, /recorded run/);
    assert.match(text, /Text\n\nnone$/);
  }
});

test("keep template errors and scope the run note to scripts and automations", async () => {
  for (const source of [
    { kind: "script" },
    { kind: "dashboard" },
    { kind: "automation", templateFlow: true },
  ] as const) {
    const h = host(source, "{{ forecast }}");
    const pending = h.render();
    await Promise.resolve();
    h.subscriptions[0]({ level: "ERROR", error: "forecast is undefined" });
    await pending;
    const text = workspace.provider.provideTextDocumentContent(h.opened[0]);
    assert.match(text, /Template error\n\nforecast is undefined$/);
    assert.equal(text.includes("runs no actions"), source.kind === "script");
  }
});

test("a superseded result never steals the preview", async () => {
  const h = host();
  const first = h.render();
  await Promise.resolve();
  const second = h.render();
  await Promise.resolve();
  h.subscriptions[0]({ result: "old" });
  h.subscriptions[1]({ result: "new" });
  await Promise.all([first, second]);
  assert.equal(h.stops(), 2);
  assert.equal(h.opened.length, 1);
  const read = () => workspace.provider.provideTextDocumentContent(h.opened[0]);
  assert.equal(read(), "Home\n\nText\n\nnew");
  h.clear();
  assert.equal(read(), "");
});

test("cancel the subscription when the editor, selection, text or home changes", async () => {
  for (const change of ["editor", "selection", "text", "home"]) {
    const h = host();
    const result = h.render();
    await Promise.resolve();
    if (change === "editor") window.activate(undefined);
    if (change === "selection") window.select({ textEditor: h.editor });
    if (change === "text")
      workspace.edit({ document: h.document, contentChanges: [{}] });
    if (change === "home") h.clear();
    h.subscriptions[0]({ result: "stale" });
    await result;
    assert.equal(h.stops(), 1);
    assert.deepEqual(h.opened, []);
  }
});

test("an old refactor or changed document cannot send a different expression", async () => {
  const h = host();
  const guard = { uri: h.document.uri, start: 11, end: 11, version: 2 };
  for (const mismatch of [
    { version: 1 },
    { start: 12 },
    { end: 13 },
    { uri: "spook://other" },
  ])
    await h.render({ ...guard, ...mismatch });
  const result = h.render(guard);
  h.document.version++;
  await result;
  assert.equal(h.subscriptions.length, 0);
});

test("the right-click menu renders the template in its own file only", async () => {
  const h = host();
  await h.render(Uri.parse("spook://other"));
  assert.equal(h.subscriptions.length, 0);

  const pending = h.render(Uri.parse("spook://test"));
  await Promise.resolve();
  h.subscriptions[0]({ result: "1" });
  await pending;
  assert.equal(h.opened.length, 1);
});

test("inspect and render use the actual line break between linked sections", async () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const [ending, expected] of [
      ["", "{{ name }}"],
      [newline + "- alias: Next", "{{ name }}\n"],
      [newline + newline + "- alias: Next", "{{ name }}\n\n"],
    ]) {
      const file =
        [
          "- alias: Before",
          "- alias: Current",
          "  description: |+",
          "    {{ name }}",
        ].join(newline) + ending;
      const section = sections(file, "automation")[1];
      assert.ok(section.start > 0);
      const h = host(
        { ...section, documentEntities: () => [] },
        expected,
        file,
      );
      h.editor.selection.start = h.editor.selection.end = file.indexOf("{");
      await commands["spook.decodeTemplate"]();
      assert.equal(
        workspace.provider.provideTextDocumentContent(h.opened[0]),
        expected + "\n\nEscaped value\n\n" + JSON.stringify(expected),
      );
      assert.equal(h.subscriptions.length, 0);
      const pending = h.render();
      await Promise.resolve();
      h.subscriptions[0]({ result: "rendered" });
      await pending;
      assert.equal(h.stops(), 1);
    }
  }
});

test("a scratch renders whole or in part, with its sample values", async () => {
  const text = "{% set a = 1 %}\n{{ a + trigger.n }}";
  const samples = { trigger: { n: 2 } };
  const part = text.indexOf("trigger.n");
  for (const [start, end, expected] of [
    [3, 3, text],
    [part, part + 9, "{{ trigger.n }}"],
    [text.indexOf("{{"), text.length, "{{ a + trigger.n }}"],
  ] as const) {
    const h = host({ jinja: true, text, samples }, expected);
    Object.assign(h.editor.selection, { start, end, isEmpty: start === end });
    const pending = h.render();
    await Promise.resolve();
    h.subscriptions[0]({ result: 3 });
    await pending;
    assert.deepEqual((h.sent[0] as { variables: unknown }).variables, samples);
    assert.equal(h.opened.length, 1);
  }
});
