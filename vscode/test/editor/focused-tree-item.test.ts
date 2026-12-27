import assert from "node:assert/strict";
import test from "node:test";

import type { TreeView } from "vscode";

import { fakeVscode } from "../fake-vscode.ts";

const { commands } = fakeVscode();

const { focusedTreeItem } =
  await import("../../src/editor/focused-tree-item.ts");

test("F2 follows keyboard focus across a stale selection without opening a row", async () => {
  for (const before of [[], ["A"], ["B"]]) {
    const view = {
      visible: true,
      selection: before,
      async reveal(item: string, options: unknown) {
        assert.deepEqual(options, { select: true, focus: true, expand: false });
        view.selection = [item];
      },
    };
    commands.executeCommand = (command: string) => {
      assert.equal(command, "list.toggleSelection");
      view.selection = before.includes("B") ? [] : [...before, "B"];
    };
    assert.equal(
      await focusedTreeItem(view as unknown as TreeView<string>),
      "B",
    );
    assert.deepEqual(view.selection, ["B"]);
  }
});
test("F2 ignores invisible trees, multiple selection, missing focus and removed items", async () => {
  let calls = 0;
  const view = { visible: false, selection: ["A", "B"] };
  commands.executeCommand = () => {
    calls++;
  };
  const resolve = () => focusedTreeItem(view as unknown as TreeView<string>);
  assert.equal(await resolve(), undefined);
  view.visible = true;
  assert.equal(await resolve(), undefined);
  assert.equal(calls, 0);
  view.selection = ["A"];
  assert.equal(await resolve(), undefined);
  commands.executeCommand = () => {
    view.visible = false;
    view.selection = ["B"];
  };
  assert.equal(await resolve(), undefined);
});
