import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, TextDocument } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import {
  Draft,
  parseDraft,
  type DocumentKind,
} from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, window={}, workspace={}, FileSystemError={};
  export class Uri {}
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerCreation } =
  await import("../../../src/editor/drafts/create-editor.ts");
hooks.deregister();

const kinds = ["automation", "script", "dashboard"] as const;
const home = "https://example.test/";
function fixture(connected = true) {
  const handlers = new Map<string, (source?: unknown) => Promise<void>>();
  const effects: string[] = [];
  const drafts: Draft[] = [];
  const opened: {
    doc: TextDocument;
    selection: { start: number; end: number };
    preview: boolean;
  }[] = [];
  const remote = {
    home,
    client: {
      result: {
        capabilities: kinds.flatMap((kind) =>
          ["create", "open", "save"].map((op) => kind + "." + op),
        ),
      },
      request(type: string) {
        effects.push(type);
      },
    },
  } as unknown as Remote;
  let active = connected ? remote : undefined;
  commands.registerCommand = (name: string, handler: () => Promise<void>) =>
    handlers.set(name, handler);
  window.showInputBox = () => {
    effects.push("input");
  };
  window.showQuickPick = () => {
    effects.push("picker");
  };
  window.showWarningMessage = () => effects.push("confirmation");
  window.showErrorMessage = (message: string) => effects.push(message);
  window.showTextDocument = (
    doc: TextDocument,
    options: Omit<(typeof opened)[number], "doc">,
  ) => opened.push({ ...options, doc });
  const duplicate = registerCreation(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    async () => remote,
    async (home, kind, text, label) => {
      assert.ok(label);
      drafts.push(
        new Draft(
          home,
          { kind, id: label },
          { key: "new:local", snapshot: { text, revision: "" } },
        ),
      );
      return {
        getText: () => text,
        positionAt: (offset: number) => offset,
      } as unknown as TextDocument;
    },
  );
  return {
    run: (id: string, source?: unknown) => handlers.get("spook." + id)!(source),
    duplicate,
    remote,
    drafts,
    opened,
    effects,
    switchHome() {
      active = { ...remote, home: "https://other.test/" };
    },
  };
}

test("new commands open the YAML draft with the editable name selected and no prompts or requests", async () => {
  for (const [command, kind, title] of [
    ["newAutomation", "automation", "New automation"],
    ["newScript", "script", "New script"],
    ["newDashboard", "dashboard", "Home"],
  ] as const) {
    const { run, drafts, opened, effects } = fixture();
    await run(command);
    assert.deepEqual(effects, []);
    assert.equal(drafts.length, 1);
    const [draft] = drafts;
    assert.equal(draft.home, home);
    assert.equal(draft.kind, kind);
    assert.ok(draft.isNew);
    const config = parseDraft(draft.text, kind);
    if (kind === "dashboard")
      assert.deepEqual(config, { views: [{ title, cards: [] }] });
    else {
      assert.equal(config.alias, title);
      if (kind === "automation")
        assert.ok(!Object.hasOwn(config, "initial_state"));
    }
    assert.equal(opened.length, 1);
    const [{ doc, selection, preview }] = opened;
    assert.equal(preview, false);
    assert.equal(doc.getText(), draft.text);
    assert.equal(draft.text.slice(selection.start, selection.end), title);
  }
});

function original(kind: DocumentKind, text: string) {
  const draft = new Draft(
    home,
    { kind, id: kind + ".hall" },
    { key: "stored", snapshot: { text: "alias: Saved\n", revision: "abc" } },
  );
  const doc = { getText: () => text } as TextDocument;
  return { draft, doc };
}

test("duplicate opens the editor's current YAML locally without changing the saved draft", async () => {
  for (const kind of kinds) {
    const { duplicate, drafts, opened, effects } = fixture();
    const text =
      kind === "dashboard"
        ? "views: [] # current\n"
        : `alias: Hall # current\n${kind === "automation" ? "actions" : "sequence"}: []\n`;
    const { doc, draft } = original(kind, text);
    await duplicate(doc, draft);
    assert.deepEqual(effects, []);
    assert.equal(draft.text, "alias: Saved\n");
    assert.equal(drafts.length, 1);
    const [copy] = drafts;
    assert.ok(copy.isNew);
    assert.equal(copy.kind, kind);
    assert.equal(copy.home, home);
    assert.equal(opened.length, 1);
    const [{ selection, preview }] = opened;
    assert.equal(preview, false);
    if (kind === "dashboard") {
      assert.equal(copy.text, text);
      assert.equal(selection.start, 0);
      assert.equal(selection.end, 0);
    } else {
      assert.equal(
        copy.text.slice(selection.start, selection.end),
        "Hall copy",
      );
      assert.ok(copy.text.includes("# current"));
      assert.equal(
        parseDraft(copy.text, kind).initial_state,
        kind === "automation" ? false : undefined,
      );
    }
  }
});

test("reject stale Explorer folders, stale home selection and duplication across homes", async () => {
  const connected = fixture();
  connected.switchHome();
  await connected.run("newScript", {
    kind: "script",
    remote: connected.remote,
  });
  const { doc, draft } = original("script", "alias: Hall\nsequence: []");
  await assert.rejects(connected.duplicate(doc, draft), /home/);

  const selecting = fixture(false);
  const pending = selecting.run("newAutomation");
  selecting.switchHome();
  await pending;
  for (const result of [connected, selecting]) {
    assert.deepEqual(result.effects, []);
    assert.deepEqual(result.drafts, []);
    assert.deepEqual(result.opened, []);
  }
});
