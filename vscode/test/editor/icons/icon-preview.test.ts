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

function host() {
  const doc = {
    uri: { scheme: "spook" },
    getText: () => "icon: mdi:home",
    positionAt: (i: number) => i,
  } as unknown as TextDocument;
  const painted: number[] = [];
  window.visibleTextEditors = [
    {
      document: doc,
      setDecorations(_: unknown, decorations: unknown[]) {
        painted.push(decorations.length);
      },
    },
  ];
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
