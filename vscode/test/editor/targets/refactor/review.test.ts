import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { QuickPickItem } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent("export class ThemeIcon {} export const window = {};");
const { window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { reviewChanges } =
  await import("../../../../src/editor/targets/refactor/review.ts");
hooks.deregister();

const files = [
  {
    label: "Lights",
    description: "Script",
    changes: [{ line: 0, column: 0 }],
  },
  {
    label: "Lights",
    description: "Automation",
    changes: [1, 1, 6].map((line, column) => ({ line, column })),
  },
];

class Picker {
  items: QuickPickItem[] = [];
  activeItems: QuickPickItem[] = [];
  selectedItems: QuickPickItem[] = [];
  title = "";
  canSelectMany = false;
  value = "";
  accept!: () => void;
  hide!: () => void;
  preview!: (event: { item: QuickPickItem }) => void;
  disposed = false;
  onDidAccept(fn: typeof this.accept) {
    this.accept = fn;
  }
  onDidHide(fn: typeof this.hide) {
    this.hide = fn;
  }
  onDidTriggerItemButton(fn: typeof this.preview) {
    this.preview = fn;
  }
  show() {}
  dispose() {
    this.disposed = true;
    this.hide();
  }
}

const args = [files, "light.old", "light.new", "Home", 2] as const;

test("preview a different file and return with the selection and filter intact", async () => {
  const first = new Picker();
  const second = new Picker();
  const pickers = [first, second];
  window.createQuickPick = () => pickers.shift();
  window.showInformationMessage = (_: string, action: string) => action;
  first.show = () => {
    assert.ok(first.canSelectMany);
    assert.deepEqual(first.selectedItems, []);
    assert.match(first.title, /light.old → light.new · Home · 2 skipped/);
    assert.equal(first.items[0].detail, "1 change · Line 1");
    assert.equal(first.items[1].detail, "3 changes · Lines 2, 7");
    assert.equal(first.items[1].buttons?.[0].tooltip, "Preview changes");
    first.selectedItems = [first.items[0]];
    first.value = "Lights";
    first.preview({ item: first.items[1] });
  };
  second.show = () => {
    assert.equal(second.value, "Lights");
    assert.deepEqual(second.selectedItems, [second.items[0]]);
    second.accept();
  };
  const result = await reviewChanges(...args, async (file) => {
    assert.ok(first.disposed);
    assert.equal(file, files[1]);
  });
  assert.deepEqual(result, [files[0]]);
  assert.ok(second.disposed);
});

test("Enter previews the focused file, restores focus and filter, then accepts only checked files", async () => {
  const first = new Picker();
  const second = new Picker();
  const pickers = [first, second];
  window.createQuickPick = () => pickers.shift();
  window.showInformationMessage = (_: string, action: string) => {
    assert.equal(action, "Back to Review");
    return action;
  };
  first.show = () => {
    first.value = "Lights";
    first.activeItems = [first.items[1]];
    assert.deepEqual(first.selectedItems, []);
    first.accept();
  };
  second.show = () => {
    assert.equal(second.value, "Lights");
    assert.deepEqual(second.activeItems, [second.items[1]]);
    assert.deepEqual(second.selectedItems, []);
    second.selectedItems = [second.items[0]];
    second.accept();
  };
  const previews: typeof files = [];
  const result = await reviewChanges(...args, async (file) => {
    assert.ok(first.disposed);
    previews.push(file);
  });
  assert.deepEqual(previews, [files[1]]);
  assert.deepEqual(result, [files[0]]);
  assert.ok(second.disposed);
});

test("Enter cannot preview or accept files after the home changes", async () => {
  for (const checked of [false, true]) {
    const picker = new Picker();
    let current = true;
    window.createQuickPick = () => picker;
    picker.show = () => {
      picker.activeItems = [picker.items[1]];
      if (checked) picker.selectedItems = [picker.items[0]];
      current = false;
      picker.accept();
    };
    const result = await reviewChanges(
      ...args,
      async () => assert.fail("Previewed a file from the previous home"),
      () => current,
    );
    assert.equal(result, undefined);
    assert.ok(picker.disposed);
  }
});

test("cancel, empty selection and switching homes never return files", async () => {
  for (const action of ["cancel", "empty", "switch", "dismiss"]) {
    const picker = new Picker();
    let current = true;
    window.createQuickPick = () => picker;
    window.showInformationMessage = () => {
      assert.equal(action, "dismiss");
      return undefined;
    };
    picker.show = () => {
      if (action === "empty") return picker.accept();
      picker.selectedItems = picker.items;
      if (action === "cancel") return picker.hide();
      picker.preview({ item: picker.items[0] });
    };
    const result = await reviewChanges(
      ...args,
      async () => {
        current = action !== "switch";
      },
      () => current,
    );
    assert.equal(result, undefined);
    assert.ok(picker.disposed);
  }
});
