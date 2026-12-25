import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { QuickPickItem, TextEditor } from "vscode";

import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
    export const commands = {}, window = {}, Uri = { parse: value => value };
    export class Range { constructor(start,end){this.start=start;this.end=end} }
  `);
const { window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { chooseDocumentIcon, pickIcon } =
  await import("../../../src/editor/icons/icon-picker.ts");
hooks.deregister();

function open(override?: { icon?: string; current?: () => boolean }) {
  const text = "icon: mdi:home\nicon_on: 'hass:zzz' # keep";
  const edits: string[] = [];
  const batches: string[][] = [];
  const editor = {
    document: {
      version: 1,
      getText: () => text,
      positionAt: (offset: number) => offset,
    },
    selection: { active: 6 },
    async edit(apply: Function) {
      apply({
        replace({ start, end }: { start: number; end: number }, id: string) {
          edits.push(text.slice(0, start) + id + text.slice(end));
        },
      });
      return true;
    },
  };
  const data = {
    iconCatalog: async () => [
      { id: "mdi:zzz", keywords: [] },
      { id: "custom:desk_lamp", keywords: ["reading"] },
      ...Array.from({ length: 42 }, (_, i) => ({
        id: "mdi:lamp-" + i,
        keywords: [],
      })),
    ],
    async icons(ids: string[]) {
      batches.push(ids);
      return new Map(ids.map((id) => [id, "M0 0L1 1"]));
    },
  };
  let accept!: () => Promise<void>;
  let hide!: () => void;
  let change!: (query: string) => void;
  const picker = {
    title: "",
    items: [] as QuickPickItem[],
    selectedItems: [] as QuickPickItem[],
    busy: false,
    show() {},
    hide: () => hide(),
    dispose() {},
    onDidChangeValue(fn: typeof change) {
      change = fn;
    },
    onDidHide(fn: typeof hide) {
      hide = fn;
    },
    onDidAccept(fn: typeof accept) {
      accept = fn;
    },
  };
  window.activeTextEditor = override ? undefined : editor;
  window.createQuickPick = () => picker;
  window.showWarningMessage = () => {};
  const result = override
    ? chooseDocumentIcon(
        data as unknown as HomeData,
        "Choose an icon for Hall",
        override.icon,
        override.current ?? (() => true),
      )
    : undefined;
  if (!override)
    pickIcon(
      editor as unknown as TextEditor,
      data as unknown as HomeData,
      () => true,
      text.indexOf("zzz"),
    );
  return {
    picker,
    result,
    edits,
    batches,
    editor,
    change,
    hide,
    select(index: number) {
      picker.selectedItems = [picker.items[index]];
      return accept();
    },
  };
}

test("pin the current alias, page through drawings and replace only the hovered icon", async () => {
  const { picker, edits, batches, select } = open();
  await setImmediate();
  assert.match(picker.items[0].description!, /hass:zzz · Current/);
  const paths = picker.items[0].iconPath as { light: unknown; dark: unknown };
  assert.ok(paths.light && paths.dark);
  assert.notEqual(paths.light, paths.dark);
  assert.match(picker.items[40].label, /Show more/);
  await select(40);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [40, 4],
  );
  assert.deepEqual(edits, []);
  const id = picker.items[41].description;
  await select(41);
  assert.deepEqual(edits, [`icon: mdi:home\nicon_on: '${id}' # keep`]);
});

test("search a custom set by keyword and ignore acceptance while busy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { picker, edits, change, select } = open();
  await setImmediate();
  change("custom:reading");
  await select(1);
  assert.deepEqual(edits, []);
  t.mock.timers.tick(150);
  await setImmediate();
  assert.deepEqual(
    picker.items.map((item) => item.label),
    ["Desk lamp"],
  );
  await select(0);
  assert.deepEqual(edits, [
    "icon: mdi:home\nicon_on: 'custom:desk_lamp' # keep",
  ]);
});

test("cancel pending results and reject edits after the document changes", async () => {
  const cancelled = open();
  cancelled.hide();
  await setImmediate();
  assert.deepEqual(cancelled.picker.items, []);
  const { editor, edits, select } = open();
  await setImmediate();
  editor.document.version++;
  await select(1);
  assert.deepEqual(edits, []);
});

test("choose a document icon by keyword without an active editor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { picker, change, result, select, edits } = open({});
  await setImmediate();
  assert.equal(picker.title, "Choose an icon for Hall");
  assert.ok(!picker.items.some((item) => item.label.includes("default icon")));
  change("reading");
  t.mock.timers.tick(150);
  await setImmediate();
  assert.equal(picker.items.length, 1);
  assert.ok(picker.items[0].iconPath);
  await select(0);
  assert.equal(await result, "custom:desk_lamp");
  assert.deepEqual(edits, []);
});

test("resetting a document override is distinct from paging and cancelling", async () => {
  const { picker, batches, result, select } = open({ icon: "hass:zzz" });
  await setImmediate();
  assert.match(picker.items[0].description!, /hass:zzz · Current/);
  assert.match(picker.items[1].label, /Use default icon/);
  await select(41);
  assert.equal(new Set(batches.flat()).size, 44);
  assert.equal(picker.items.length, 45);
  await select(1);
  assert.equal(await result, null);

  const cancelled = open({ icon: "mdi:zzz" });
  cancelled.hide();
  assert.equal(await cancelled.result, undefined);
  await setImmediate();
  assert.deepEqual(cancelled.picker.items, []);
});

test("a stale document picker cannot select or reset an override", async () => {
  for (const index of [1, 2]) {
    let current = true;
    const { result, select } = open({
      icon: "mdi:zzz",
      current: () => current,
    });
    await setImmediate();
    current = false;
    await select(index);
    assert.equal(await result, undefined);
  }
});
