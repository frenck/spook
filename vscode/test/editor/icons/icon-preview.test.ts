import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext, TextDocument } from "vscode";

import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {
    activeColorTheme: { kind: 2 },
    createTextEditorDecorationType() {return {}},
    onDidChangeVisibleTextEditors() {},
    onDidChangeTextEditorVisibleRanges(fn) { window.scrolled = fn; },
    onDidChangeActiveColorTheme() {},
  };
  export const workspace = {
    onDidChangeConfiguration(fn) { workspace.changed = fn; }
  };
  export const FileType={}, FileSystemError=class{}, MarkdownString=class{};
  export const ColorThemeKind={Dark:2,HighContrast:3};
  export const Uri={parse:value=>value};
  export class Range {constructor(start,end){Object.assign(this,{start,end})}}
`);
const { window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(id, ctx, next) {
    return id === "vscode" ? { url: api, shortCircuit: true } : next(id, ctx);
  },
});
const { registerIconPreview } =
  await import("../../../src/editor/icons/icon-preview.ts");
hooks.deregister();

function host(text = "icon: mdi:home") {
  const doc = {
    uri: { scheme: "spook" },
    version: 1,
    getText: () => text,
    positionAt: (i: number) => ({
      line: text.slice(0, i).split("\n").length - 1,
    }),
  } as unknown as TextDocument;
  const painted: number[] = [];
  let lines: number[] = [];
  const editor = {
    document: doc,
    visibleRanges: [{ start: { line: 0 }, end: { line: 30 } }],
    setDecorations(
      _: unknown,
      decorations: { range: { start: { line: number } } }[],
    ) {
      painted.push(decorations.length);
      lines = decorations.map(({ range }) => range.start.line);
    },
  };
  window.visibleTextEditors = [editor];
  let enabled: boolean | undefined;
  workspace.getConfiguration = (section: string, uri: unknown) => {
    assert.equal(section, "spook.icons");
    assert.equal(uri, doc.uri);
    return {
      get(key: string, fallback: boolean) {
        assert.equal(key, "preview");
        return enabled ?? fallback;
      },
    };
  };
  const draws = new Map([["mdi:home", "M0 0L1 1"]]);
  let resolveCalls = 0;
  let load = async () => draws;
  const { preview } = registerIconPreview(
    { subscriptions: [] } as unknown as ExtensionContext,
    async () => {
      resolveCalls++;
      return {
        data: { icons: load } as unknown as HomeData,
        text: doc.getText(),
        start: 0,
        current: () => true,
      };
    },
  );
  return {
    painted,
    lines: () => lines,
    scroll(line: number) {
      editor.visibleRanges = [{ start: { line }, end: { line: line + 30 } }];
      window.scrolled();
    },
    calls: () => resolveCalls,
    refresh: () => preview(doc),
    toggle(value: boolean) {
      enabled = value;
      workspace.changed({
        affectsConfiguration: (name: string) => name === "spook.icons.preview",
      });
    },
    pause() {
      let release!: () => void;
      load = () =>
        new Promise((resolve) => {
          release = () => resolve(draws);
        });
      return () => release();
    },
  };
}

test("inline previews default on and clear immediately without resolving disabled documents", async () => {
  const h = host();
  await h.refresh();
  assert.deepEqual(h.painted, [1]);
  h.toggle(false);
  assert.deepEqual(h.painted, [1, 0]);
  await h.refresh();
  assert.equal(h.calls(), 1);
  h.toggle(true);
  await setImmediate();
  assert.equal(h.calls(), 2);
  assert.equal(h.painted.at(-1), 1);
});

test("disabling previews while icons load prevents a late repaint", async () => {
  const h = host();
  const release = h.pause();
  const pending = h.refresh();
  await setImmediate();
  h.toggle(false);
  release();
  await pending;
  assert.deepEqual(h.painted, [0]);
});

test("the icons in view are drawn, wherever that is in the file", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host("- icon: mdi:home\n".repeat(300));
  await h.refresh();
  assert.deepEqual([h.lines()[0], h.lines().at(-1)], [0, 50]);

  h.scroll(100);
  h.scroll(200);
  t.mock.timers.tick(150);
  await setImmediate();
  assert.deepEqual([h.lines()[0], h.lines().at(-1)], [180, 243]);
  assert.equal(h.calls(), 2);
});
