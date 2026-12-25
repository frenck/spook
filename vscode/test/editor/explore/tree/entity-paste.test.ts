import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type {
  CancellationToken,
  DataTransfer,
  DocumentPasteEditContext,
  DocumentPasteEditProvider,
  Range,
  TextDocument,
} from "vscode";

import { sections } from "../../../../src/editor/configuration/sections.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {}, env={clipboard:{}}, window={}, commands={};
  export class DocumentDropEdit {}
  export class DataTransferItem {}
  export const DocumentDropOrPasteEditKind = { Empty: { append: (...parts) => parts.join(".") } };
  export const DocumentPasteTriggerKind = { PasteAs: 1, Automatic: 0 };
  export class DocumentPasteEdit {
    constructor(insertText, title, kind) { Object.assign(this,{insertText,title,kind}); }
  }
  export class WorkspaceEdit {
    edits = [];
    insert(uri, pos, text) { this.edits.push({uri,pos,text}); }
  }
`);
const { languages, env, window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { registerEntityPaste, registerPasteCommand } =
  await import("../../../../src/editor/explore/tree/entity-paste.ts");
hooks.deregister();

function host() {
  let provider: DocumentPasteEditProvider;
  languages.registerDocumentPasteEditProvider = (
    _: unknown,
    edits: DocumentPasteEditProvider,
    metadata: unknown,
  ) => {
    provider = edits;
    assert.deepEqual(metadata, {
      providedPasteEditKinds: ["spook.entityIds"],
      pasteMimeTypes: ["text/plain"],
    });
  };
  const state = {
    reads: 0,
    resolves: 0,
    current: true,
    canceled: false,
    open: true,
    version: 1,
  };
  registerEntityPaste(async (doc, offset) => {
    state.resolves++;
    const text = doc.getText();
    if (text.startsWith("unrelated")) return;
    if (text.startsWith("automation:")) {
      const section = sections(text, undefined).find(
        (row) => row.start <= offset && row.end >= offset,
      );
      return section && { ...section, current: () => state.current };
    }
    return {
      text,
      start: 0,
      kind: text.startsWith("views:") ? "dashboard" : "script",
      current: () => state.current,
    };
  });
  async function paste(
    source: string,
    value: string,
    automatic = false,
    onRead?: () => void,
  ) {
    const pos = source.indexOf("^");
    const doc = {
      uri: "file",
      offsetAt: () => pos,
      getText: () => source.replace("^", ""),
      get version() {
        return state.version;
      },
      get isClosed() {
        return !state.open;
      },
    } as unknown as TextDocument;
    const transfer = {
      get(mime: string) {
        assert.equal(mime, "text/plain");
        state.reads++;
        return {
          async asString() {
            onRead?.();
            return value;
          },
        };
      },
    } as unknown as DataTransfer;
    const edits = await provider.provideDocumentPasteEdits!(
      doc,
      [{ start: pos, isEmpty: true } as unknown as Range],
      transfer,
      { triggerKind: automatic ? 0 : 1 } as DocumentPasteEditContext,
      {
        get isCancellationRequested() {
          return state.canceled;
        },
      } as CancellationToken,
    );
    if (!edits) return;
    assert.equal(edits.length, 1);
    assert.equal(edits[0].insertText, "");
    const {
      edits: [change],
    } = edits[0].additionalEdit as unknown as {
      edits: { uri: string; pos: number; text: string }[];
    };
    assert.deepEqual(change, { uri: "file", pos, text: change.text });
    return change.text;
  }
  return { paste, state };
}

const target =
  "sequence:\n  - action: light.turn_on\n    target:\n      entity_id:";
test("manual Paste As formats a single ID or deduplicated list without changing comments", async () => {
  const { paste } = host();
  assert.equal(await paste(target + "^", "light.hall"), " light.hall");
  assert.equal(
    await paste(target + " [^] # keep", "light.hall, light.bed"),
    "light.hall, light.bed",
  );
  assert.equal(await paste(target + ' "^"', "light.hall"), "light.hall");
  assert.equal(
    await paste(target + " '^'", "light.hall, light.bed"),
    undefined,
  );
  assert.equal(
    await paste(target + " ^# keep", "light.hall, light.bed"),
    "[light.hall, light.bed] ",
  );
  assert.equal(
    await paste(target + " ^", '- light.hall\n- "light.bed"\n- light.hall'),
    "\n        - light.hall\n        - light.bed",
  );
  assert.equal(
    await paste(target + "\n        - ^", "[light.hall, light.bed]"),
    "light.hall\n        - light.bed",
  );
});
test("linked sections retain absolute indentation and CRLF, including offline", async () => {
  const { paste } = host();
  const linked =
    "automation:\r\n  - alias: Hall\r\n    triggers:\r\n      - trigger: state\r\n        entity_id: ^\r\n    actions: []";
  assert.equal(
    await paste(linked, "light.hall\r\nlight.bed\r\n"),
    "\r\n          - light.hall\r\n          - light.bed",
  );
});
test("dashboard entity values stay singular and entity lists stay sequences", async () => {
  const { paste } = host();
  const cards = "views:\n  - cards:\n      - type: ";
  assert.equal(
    await paste(cards + "tile\n        entity: ^", "light.hall"),
    "light.hall",
  );
  assert.equal(
    await paste(cards + "tile\n        entity: ^", "light.hall, light.bed"),
    undefined,
  );
  assert.equal(
    await paste(cards + "entities\n        entities: ^", "light.hall"),
    "\n          - light.hall",
  );
});
test("ordinary paste and unrelated editors never inspect the clipboard", async () => {
  const { paste, state } = host();
  assert.equal(await paste(target + " ^", "light.hall", true), undefined);
  assert.equal(state.resolves, 0);
  for (const source of [
    "unrelated: true\n" + target + " ^",
    target + " light.other^",
    "message: |\n  entity_id: ^",
    "variables:\n  target:\n    entity_id: ^",
    "views:\n  - cards:\n      - type: custom:opaque\n        entities: ^",
    target.replace("target:", "target: &shared") + " ^",
    target + " !secret ^",
  ])
    assert.equal(await paste(source, "light.hall"), undefined, source);
  assert.equal(state.reads, 0);
});
test("mixed data, commands, templates, oversized lists and stale reads never insert anything", async () => {
  const { paste, state } = host();
  for (const value of [
    "",
    "light.hall, bad",
    "light.hall\n# private",
    "command:run",
    "1.2",
    "light._invalid",
    "{{ states.light }}",
    "$(pwd)",
    "light.hall\n".repeat(101),
  ]) {
    assert.equal(await paste(target + " ^", value), undefined, value);
  }
  for (const key of ["version", "open", "current", "canceled"] as const) {
    const snapshot = { ...state };
    assert.equal(
      await paste(target + " ^", "light.hall", false, () => {
        if (key === "version") state.version++;
        else state[key] = !state[key];
      }),
      undefined,
      key,
    );
    Object.assign(state, snapshot);
  }
});

test("explicit browser command only reads for recognized targets and drops stale edits", async () => {
  let invoke: () => Promise<void>;
  commands.registerCommand = (name: string, handler: () => Promise<void>) => {
    assert.equal(name, "spook.pasteEntityIds");
    invoke = handler;
  };
  let reads = 0;
  let text =
    "sequence:\n  - action: light.turn_on\n    target:\n      entity_id:";
  const start = { isEqual: (other: unknown) => other === start };
  const doc = { version: 1, offsetAt: () => text.length };
  const edits: string[] = [];
  window.showInformationMessage = () => {};
  window.activeTextEditor = {
    document: doc,
    selection: { start, isEmpty: true },
    selections: [{}],
    edit: (apply: (e: object) => void) => {
      apply({ insert: (_: unknown, v: string) => edits.push(v) });
      return true;
    },
  };
  registerPasteCommand(async () => ({
    kind: "script",
    text,
    start: 0,
    current: () => true,
  }));
  env.clipboard.readText = async () => {
    reads++;
    return "light.one,light.two";
  };
  await invoke!();
  assert.deepEqual(edits, ["\n        - light.one\n        - light.two"]);
  env.clipboard.readText = async () => {
    reads++;
    doc.version++;
    return "light.other";
  };
  await invoke!();
  text = "description:";
  await invoke!();
  assert.equal(reads, 2);
  assert.equal(edits.length, 1);
});
