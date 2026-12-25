import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { ResolveSource } from "../../../src/editor/completion/source.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const window={},commands={},TextEditorRevealType={InCenterIfOutsideViewport:1};
 export class Selection {constructor(anchor,active){this.anchor=anchor;this.active=active}}
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { registerDashboardNavigation } =
  await import("../../../src/editor/dashboards/navigation.ts");
hooks.deregister();

const text = `views:
  - title: Downstairs
    cards:
      - type: tile
        entity: light.desk
      - type: tile
        entity: light.hall`;

function fixture(scheme = "spook", resolve?: ResolveSource, yaml = text) {
  const cursor = { line: 4, offset: yaml.indexOf("desk") };
  const calls: string[] = [];
  const doc = {
    uri: { scheme },
    version: 1,
    getText: () => yaml,
    offsetAt: () => cursor.offset,
    positionAt: (offset: number) => ({
      line: yaml.slice(0, offset).split("\n").length - 1,
      offset,
    }),
  };
  const editor = {
    document: doc,
    selection: { active: cursor },
    revealRange: () => calls.push("reveal"),
  };
  window.activeTextEditor = editor;
  commands.registerCommand = (name: string, run: () => void) => {
    commands[name] = run;
  };
  commands.executeCommand = async (
    name: string,
    args: { selectionLines?: number[] },
  ) => {
    if (name === "vscode.executeFoldingRangeProvider")
      return [
        { start: 0, end: 6 },
        { start: 3, end: 4 },
        { start: 5, end: 6 },
      ];
    calls.push(name + " " + (args?.selectionLines ?? []).join(","));
  };
  const messages: string[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  let live = true;
  registerDashboardNavigation(
    { subscriptions: [] } as unknown as ExtensionContext,
    resolve ??
      (async (document, offset) => {
        assert.equal(document.uri.scheme, scheme);
        assert.equal(offset, cursor.offset);
        return { kind: "dashboard", start: 0, text: yaml, current: () => live };
      }),
  );
  return {
    calls,
    doc,
    editor,
    cursor,
    messages,
    invalidate: () => {
      live = false;
    },
  };
}

test("focus keeps the cursor and jumping to another card unfolds it without folding other rows", async () => {
  const { calls, editor, cursor } = fixture();
  await commands["spook.focusDashboardCard"]();
  assert.equal(editor.selection.active, cursor);
  assert.deepEqual(calls, ["editor.unfold 0,3", "editor.fold 5", "reveal"]);
  calls.length = 0;
  window.showQuickPick = (items: { label: string }[]) =>
    items.find((row) => row.label.includes("light.hall"));
  await commands["spook.navigateDashboard"]();
  assert.equal(editor.selection.active.offset, text.indexOf("light.hall"));
  assert.deepEqual(calls, ["editor.unfold 0,5", "reveal"]);
});

test("cancel, stale picks and changed editors leave both tabs untouched", async () => {
  const { doc, calls } = fixture();
  window.showQuickPick = () => undefined;
  await commands["spook.navigateDashboard"]();
  window.showQuickPick = (items: unknown[]) => {
    doc.version++;
    return items[0];
  };
  await commands["spook.navigateDashboard"]();
  commands.executeCommand = async () => {
    window.activeTextEditor = undefined;
  };
  await commands["spook.focusDashboardCard"]();
  assert.deepEqual(calls, []);
});

test("declared local and remote YAML dashboards navigate and focus without a connected home", async () => {
  for (const scheme of ["file", "vscode-remote"]) {
    const { editor, calls, messages } = fixture(scheme);
    await commands["spook.focusDashboardCard"]();
    assert.deepEqual(calls, ["editor.unfold 0,3", "editor.fold 5", "reveal"]);
    window.showQuickPick = (items: { label: string; detail?: string }[]) =>
      items.find(
        ({ label, detail }) =>
          detail === "Downstairs" && label.includes("light.hall"),
      );
    await commands["spook.navigateDashboard"]();
    assert.equal(editor.selection.active.offset, text.indexOf("light.hall"));
    assert.deepEqual(messages, []);
  }
});

test("do not infer a dashboard from an unrelated file containing views", async () => {
  for (const kind of [undefined, "automation"] as const) {
    const { calls, messages } = fixture(
      "file",
      async () =>
        kind && {
          text,
          start: 0,
          kind,
          current: () => true,
        },
    );
    window.showQuickPick = () => assert.fail("not a dashboard");
    await commands["spook.navigateDashboard"]();
    assert.deepEqual(calls, []);
    assert.equal(messages.length, 1);
  }
});

test("stop when the document changes during resolution or the dashboard declaration expires", async () => {
  const stale = fixture("file", async () => {
    stale.doc.version++;
    return { kind: "dashboard", text, start: 0, current: () => true };
  });
  window.showQuickPick = () => assert.fail("stale source");
  await commands["spook.navigateDashboard"]();
  assert.deepEqual(stale.calls, []);

  const { calls, invalidate } = fixture("vscode-remote");
  window.showQuickPick = (items: unknown[]) => {
    invalidate();
    return items[0];
  };
  await commands["spook.navigateDashboard"]();
  assert.deepEqual(calls, []);
});

test("search descriptions retain human titles, searchable actions and escaped icon syntax", async () => {
  const yaml = `views:
  - title: Home
    cards:
      - type: button
        name: Read $(star)
        entity: light.desk
        tap_action: {action: perform-action, perform_action: light.turn_on}
        hold_action: {action: navigate, navigation_path: /my-home/night}`;
  const { editor } = fixture("spook", undefined, yaml);
  window.showQuickPick = (
    items: { label: string; detail: string }[],
    options: { matchOnDetail: boolean },
  ) => {
    assert.equal(options.matchOnDetail, true);
    const [view, button] = items;
    assert.ok(button.label.includes("Read \\$(star)"));
    assert.ok(view.detail.includes("Read \\$(star)"));
    for (const term of ["light.desk", "light.turn_on", "/my-home/night"]) {
      assert.ok(view.detail.includes(term));
      assert.ok(button.detail.includes(term));
    }
    return button;
  };
  await commands["spook.navigateDashboard"]();
  assert.equal(editor.selection.active.offset, yaml.indexOf("Read"));
});

test("references stay inside the current card and select only the literal path offline", async () => {
  const yaml = text.replace(
    "light.desk",
    `light.desk
        tap_action: {action: navigate, navigation_path: '/my-home/night?token=private#hidden'}`,
  );
  const { editor, calls } = fixture("file", undefined, yaml);
  window.showQuickPick = (items: { label: string }[]) => {
    assert.equal(items.length, 2);
    assert.match(items[0].label, /light.desk/);
    assert.match(items[1].label, /my-home\/night/);
    assert.doesNotMatch(JSON.stringify(items), /private|hidden|light.hall/);
    return items[1];
  };
  await commands["spook.showDashboardReferences"]();
  const { anchor, active } = window.activeTextEditor.selection;
  assert.equal(yaml.slice(anchor.offset, active.offset), "/my-home/night");
  assert.equal(editor.selection.active, active);
  assert.deepEqual(calls, ["reveal"]);
});

test("view and root references include all occurrences with names and searchable identifiers", async () => {
  const yaml = text.replace("light.hall", "light.desk");
  for (const offset of [0, yaml.indexOf("Downstairs")]) {
    const { cursor, editor } = fixture(
      "spook",
      async () => ({
        kind: "dashboard",
        text: yaml,
        start: 0,
        current: () => true,
        data: {
          targets: async () => ({ lookup: () => ({ name: "Desk $(star)" }) }),
        } as unknown as import("../../../src/editor/home/home-data.ts").HomeData,
      }),
      yaml,
    );
    cursor.offset = offset;
    window.showQuickPick = (
      items: { label: string; description: string }[],
    ) => {
      assert.equal(items.length, 2);
      assert.ok(items[0].label.includes("Desk \\$(star)"));
      assert.match(items[0].description, /light.desk.*Line 5/);
      assert.match(items[1].description, /Line 7/);
      return items[1];
    };
    await commands["spook.showDashboardReferences"]();
    assert.equal(
      editor.selection.active.offset,
      yaml.lastIndexOf("light.desk") + 10,
    );
  }
});

test("cancel, stale declarations, edits and switched editors cannot select references", async () => {
  for (const why of ["cancel", "home", "edit", "switch"]) {
    const { calls, doc, invalidate } = fixture();
    window.showQuickPick = (items: unknown[]) => {
      if (why === "cancel") return;
      if (why === "home") invalidate();
      if (why === "edit") doc.version++;
      if (why === "switch") window.activeTextEditor = undefined;
      return items[0];
    };
    await commands["spook.showDashboardReferences"]();
    assert.deepEqual(calls, []);
  }
});

test("a custom card never falls back to references in sibling cards", async () => {
  const { messages } = fixture(
    "file",
    undefined,
    text.replace("tile", "custom:tile"),
  );
  window.showQuickPick = () => assert.fail("no known references");
  await commands["spook.showDashboardReferences"]();
  assert.match(messages[0], /this card/);
});

test("empty and strategy dashboards explain missing parts and still offer to unfold", async () => {
  for (const command of [
    "spook.navigateDashboard",
    "spook.focusDashboardCard",
  ]) {
    for (const yaml of [
      "strategy: {type: original-states}",
      "views: [{strategy: {type: custom:rooms}}]",
      "views: []",
    ]) {
      const { calls } = fixture("spook", undefined, yaml);
      window.showQuickPick = (items: { label: string; detail: string }[]) => {
        assert.equal(items.length, 1);
        assert.match(items[0].label, /Show entire dashboard/);
        if (yaml.includes("strategy")) {
          assert.match(items[0].detail, /Home Assistant generates.*strategy/);
        } else {
          assert.match(items[0].detail, /views list/);
          assert.doesNotMatch(items[0].detail, /strategy/);
        }
        return items[0];
      };
      await commands[command]();
      assert.deepEqual(calls, ["editor.unfoldAll "]);
    }
  }
});
