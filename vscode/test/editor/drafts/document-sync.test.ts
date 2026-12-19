import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1};
  export const status={show(){this.visible=true},hide(){this.visible=false}};
  export const window={
    createStatusBarItem:()=>status,visibleTextEditors:[],
    onDidChangeActiveTextEditor(){},onDidChangeVisibleTextEditors(){},onDidChangeWindowState(){},
  };
  export const workspace={onDidCloseTextDocument(){},onDidSaveTextDocument(){},onDidChangeTextDocument(){}};
`);
const { window, status } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { documentSync } =
  await import("../../../src/editor/drafts/document-sync.ts");
hooks.deregister();

test("a new draft offers creation only on its own home, even after a local save", () => {
  const home = "https://home.example/";
  const document = { uri: {}, isDirty: false };
  window.activeTextEditor = { document };
  const draft = new Draft(
    home,
    { kind: "automation", id: "New automation" },
    { key: "new:private", snapshot: { text: "alias: Hall\n", revision: "" } },
  );
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => draft,
    () => {},
    () => {},
  );
  sync.changeHome({ home: "https://other.example/" } as Remote);
  assert.equal(status.command, "spook.connect");
  assert.match(status.tooltip, /home\.example/);
  sync.changeHome({ home } as Remote);
  for (const dirty of [true, false]) {
    document.isDirty = dirty;
    sync.display();
    assert.equal(status.visible, true);
    assert.match(status.text, /Save to create automation/);
    assert.equal(status.command, "spook.saveDocument");
  }
  draft.revision = "creating";
  sync.display();
  assert.equal(status.command, undefined);
  assert.match(status.text, /unconfirmed/);
  assert.match(status.tooltip, /Check home\.example/);
  sync.changeHome();
  assert.equal(status.command, undefined);
  assert.doesNotMatch(status.tooltip, /new:private/);
  window.activeTextEditor = undefined;
  sync.display();
  assert.equal(status.visible, false);
});

test("new drafts show the selected category before creation, even while disconnected", () => {
  const home = "https://home.example/";
  window.activeTextEditor = { document: { uri: {}, isDirty: true } };
  function draft(name?: string) {
    return new Draft(
      home,
      { kind: "script", id: "New script" },
      {
        key: "new:private",
        snapshot: {
          text: "alias: Hall\n",
          revision: "",
          pendingCategory: name ? { id: "internal-id", name } : undefined,
        },
      },
    );
  }
  let active = draft("Hallway");
  const sync = documentSync(
    { subscriptions: [] } as unknown as ExtensionContext,
    {} as EditorAPI,
    () => active,
    () => {},
    () => {},
  );
  sync.changeHome();
  assert.match(status.text, /Connect to create script · Hallway/);
  assert.match(status.tooltip, /“Hallway”/);
  assert.doesNotMatch(status.tooltip, /internal-id/);
  sync.changeHome({ home } as Remote);
  assert.match(status.text, /Save to create script · Hallway/);
  assert.match(status.tooltip, /“Hallway”/);
  active = draft("Lighting around the kitchen island");
  sync.display();
  assert.match(status.text, /Lighting.*…$/);
  assert.match(status.tooltip, /“Lighting around the kitchen island”/);
  active.revision = "creating";
  sync.display();
  assert.doesNotMatch(status.text, /Lighting/);
  assert.doesNotMatch(status.tooltip, /Lighting/);
  active = draft();
  sync.display();
  assert.equal(status.text, "$(cloud-upload) Save to create script");
  assert.doesNotMatch(status.tooltip, /category/);
  window.activeTextEditor = undefined;
});
