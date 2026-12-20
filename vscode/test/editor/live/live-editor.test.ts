import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand() {} }, workspace = {}, window = {};
  export const Uri = { joinPath() {} }, ColorThemeKind = {};
  export class ThemeColor {}
  export class Selection {}
  export class Range {}
  export function cardMarkdown() {}
`);
const { workspace, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "../hover/hover-markdown.ts"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerLiveEditor } =
  await import("../../../src/editor/live/live-editor.ts");
hooks.deregister();

for (const hide of [true, false]) {
  test(`${hide ? "hiding both editors" : "disabling feedback"} releases both condition drafts without resubscribing`, async () => {
    const visible = new Set<(editors: unknown[]) => void>();
    const editors = ["hall", "kitchen"].map((room) => ({
      document: {
        uri: { scheme: "spook", path: room },
        getText: () => `conditions:
  - condition: numeric_state
    entity_id: sensor.${room}
    below: 20`,
        lineCount: 4,
        lineAt: () => ({
          range: {
            union() {
              return this;
            },
          },
        }),
      },
      setDecorations() {},
    }));
    const idle = () => ({ dispose() {} });
    let feedback = "all";
    Object.assign(window, {
      activeColorTheme: { kind: 1 },
      visibleTextEditors: editors,
      createTextEditorDecorationType: idle,
      onDidChangeActiveTextEditor: idle,
      onDidChangeTextEditorSelection: idle,
      onDidChangeVisibleTextEditors: (fn: (editors: unknown[]) => void) =>
        visible.add(fn),
      onDidChangeActiveColorTheme: idle,
    });
    let config!: (event: {
      affectsConfiguration(key: string): boolean;
    }) => void;
    Object.assign(workspace, {
      isTrusted: true,
      getConfiguration: () => ({
        get: (key: string, fallback: unknown) =>
          key === "feedback" ? feedback : fallback,
      }),
      onDidChangeConfiguration: (fn: typeof config) => {
        config = fn;
      },
      onDidCloseTextDocument: idle,
      onDidChangeTextDocument: idle,
      onDidSaveTextDocument: idle,
    });
    const calls: { type: string; ids?: string[]; stops: number }[] = [];
    const remote = {
      home: "home",
      client: {
        async subscribe(type: string, fields: { entity_ids?: string[] }) {
          const call = { type, ids: fields.entity_ids, stops: 0 };
          calls.push(call);
          return () => {
            call.stops++;
          };
        },
      },
    } as unknown as Remote;
    const live = registerLiveEditor(
      { subscriptions: [] } as unknown as ExtensionContext,
      () => ({ home: "home", kind: "automation" }) as Draft,
      async () => undefined,
    );
    live.changeHome(remote);
    await Promise.resolve();
    const active = calls.filter((call) => !call.stops);
    assert.equal(
      active.filter((call) => call.type === "subscribe_condition").length,
      2,
    );
    assert.deepEqual(
      active.find((call) => call.type === "subscribe_entities")?.ids,
      ["sensor.hall", "sensor.kitchen"],
    );
    assert.equal(
      calls.filter((call) => call.type === "subscribe_entities").length,
      1,
    );
    const before = calls.length;
    if (hide) {
      window.visibleTextEditors = [];
      for (const listener of visible) listener(window.visibleTextEditors);
    } else {
      feedback = "off";
      config({ affectsConfiguration: (key) => key === "spook.live.feedback" });
    }
    await Promise.resolve();
    assert.deepEqual(calls.slice(before), []);
    assert.ok(calls.every((call) => call.stops === 1));
  });
}
