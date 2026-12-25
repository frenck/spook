import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { InputBoxOptions, QuickPickItem } from "vscode";

import { type Home, homeURL } from "../../src/connection/home.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(
    "export const window={}, QuickPickItemKind={Separator:-1};",
  );
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { pickHome } = await import("../../src/desktop/picker.ts");
hooks.deregister();

function picker() {
  const listeners: Record<string, (value?: string) => void> = {};
  const box = {
    items: [] as (QuickPickItem & { home?: string })[],
    activeItems: [],
    selectedItems: [] as QuickPickItem[],
    value: "",
    busy: false,
    onDidHide: (run: () => void) => (listeners.hide = run),
    onDidAccept: (run: () => void) => (listeners.accept = run),
    onDidChangeValue: (run: (value?: string) => void) => (listeners.type = run),
    show() {},
    hide() {},
    dispose() {},
  };
  window.createQuickPick = () => box;
  return {
    box,
    manual: () => box.items.find(({ alwaysShow }) => alwaysShow)!,
    type(value: string) {
      box.value = value;
      listeners.type(value);
    },
    accept(item: QuickPickItem) {
      box.selectedItems = [item];
      listeners.accept();
    },
  };
}

test("a typed address says what it becomes, and needs no second box", async () => {
  const h = picker();
  window.showInputBox = async () => assert.fail("asked for the address again");
  const picked = pickHome([], "desktop");
  h.type("homeassistant.local:8123");
  assert.equal(
    h.manual().description,
    "Connects to http://homeassistant.local:8123/",
  );
  h.accept(h.manual());
  assert.deepEqual(await picked, {
    home: "http://homeassistant.local:8123/",
    only: "http://homeassistant.local:8123/",
  });
});

test("an address that cannot be used goes to the box that explains it", async () => {
  const h = picker();
  let options!: InputBoxOptions;
  window.showInputBox = async (value: InputBoxOptions) => {
    options = value;
    return undefined;
  };
  const picked = pickHome([], "studio");
  h.type("homeassistant.local:8123");
  assert.equal(h.manual().description, undefined);
  h.accept(h.manual());
  assert.equal(await picked, undefined);
  assert.equal(options.value, "homeassistant.local:8123");
  assert.match(
    String(options.validateInput?.("homeassistant.local:8123")),
    /HTTPS/,
  );
});

test("only look around where homes on the network can be reached", async () => {
  const address = homeURL("http://homeassistant.local:8123/");
  const nearby = { home: address, only: address, name: "My Home" };
  const h = picker();
  const picked = pickHome([], "desktop", (found: (home: Home) => void) => {
    found(nearby);
    return () => {};
  });
  assert.equal(h.box.busy, true);
  h.accept(h.box.items.find(({ home }) => home === nearby.home)!);
  assert.deepEqual(await picked, nearby);

  const studio = picker();
  void pickHome([], "studio");
  assert.equal(studio.box.busy, false);
  assert.equal(studio.box.items.length, 1);
});
