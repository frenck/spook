// A window with drafts, and what survives when it reloads. The files, the drafts
// and the save are the real ones. Only VS Code and the home are not.
import { afterEach } from "node:test";

import type { ExtensionContext, TextDocument, Uri as Address } from "vscode";

import type {
  Draft,
  EditorAPI,
  ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { noSummary } from "../summary/none.ts";

export const { commands, languages, window, workspace, Uri } = fakeVscode();
const { registerFiles } =
  await import("../../../src/editor/workspace/draft-files.ts");
const { draftEdits } =
  await import("../../../src/editor/drafts/save-editor.ts");

export const home = "https://house.example/";

commands.executeCommand = () => {};
languages.registerWorkspaceSymbolProvider = () => {};
languages.setTextDocumentLanguage = async (doc: unknown) => doc;

const say = async (message: string) => void window.messages.push(message);
Object.assign(window, {
  messages: [],
  registerFileDecorationProvider() {},
  showWarningMessage: say,
  showInformationMessage: say,
  setStatusBarMessage: say,
});

const hear = (name: string) => (listener: unknown) => {
  workspace[name] = listener;
};
Object.assign(workspace, {
  registerFileSystemProvider(_: string, provider: unknown) {
    workspace.provider = provider;
    workspace.textDocuments = [];
  },
  registerTextDocumentContentProvider(_: string, provider: unknown) {
    workspace.comparisons = provider;
  },
  onDidOpenTextDocument: hear("opened"),
  onDidChangeTextDocument: hear("typed"),
  onDidSaveTextDocument: hear("saved"),
  onDidCloseTextDocument: hear("closed"),
  async openTextDocument(uri: Address) {
    const live = workspace.textDocuments.find(
      (doc: Tab) => doc.uri.toString() === uri.toString(),
    );
    return live ?? openTab(uri, await read(uri), false);
  },
});

const read = async (uri: Address) =>
  new TextDecoder().decode(await workspace.provider.readFile(uri));
const write = (uri: Address, text: string) =>
  workspace.provider.writeFile(uri, new TextEncoder().encode(text), {
    create: true,
    overwrite: true,
  });

export type Tab = ReturnType<typeof openTab>;

// A tab with this text, without reading the file. That is how VS Code brings
// one back that had unsaved typing.
export function openTab(uri: Address, text: string, isDirty: boolean) {
  const clean = text;
  const changed = (contentChanges: object[]) =>
    workspace.typed({ document: doc, contentChanges });

  const doc = {
    uri,
    languageId: "spook-yaml",
    version: 1,
    isClosed: false,
    isDirty,
    // The file as VS Code knows it, when that is not how it is now.
    meta: undefined as { mtime: number; size: number } | undefined,
    getText: () => text,
    type(next: string) {
      text = next;
      doc.version++;
      doc.isDirty = true;
      changed([{}]);
    },
    dirty() {
      doc.isDirty = true;
      changed([]);
    },
    back() {
      text = clean;
      doc.isDirty = false;
      changed([{}]);
    },
    // Revert File reads the file while the document is still unsaved.
    async revert() {
      text = await read(uri);
      doc.isDirty = false;
      changed([{}]);
    },
    async save() {
      // FileService.validateWriteFile: a newer file of the same size passes.
      const stat = await workspace.provider.stat(uri);
      const { meta } = doc;
      if (meta && meta.mtime < stat.mtime && meta.size !== stat.size)
        return false;
      await write(uri, text);
      doc.isDirty = false;
      return true;
    },
    // TextFileEditorModel calls a version it saved before clean, also while
    // it is still writing a newer one.
    async undoDuringSave() {
      const saving = write(uri, text);
      doc.version++;
      doc.back();
      await saving;
      workspace.saved(doc);
    },
    close() {
      doc.isClosed = true;
      workspace.textDocuments = workspace.textDocuments.filter(
        (other: Tab) => other !== doc,
      );
      workspace.closed(doc);
    },
  };

  workspace.textDocuments.push(doc);
  workspace.opened(doc);
  return doc;
}

const contexts: ExtensionContext[] = [];
// A window that goes away stops its timers. The one for a file that nobody
// opened runs for ten seconds, and a test file is not done before that.
afterEach(() => {
  for (const { subscriptions } of contexts.splice(0))
    for (const item of subscriptions) item?.dispose?.();
});

// What VS Code keeps for Spook. It stays when the window reloads.
export function storage() {
  const state = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const memento = {
    keys: () => [...state.keys()],
    get: (key: string, fallback?: unknown) => state.get(key) ?? fallback,
    async update(key: string, value: unknown) {
      if (value === undefined) state.delete(key);
      else state.set(key, value);
    },
  };
  const context = {
    subscriptions: [],
    globalState: memento,
    workspaceState: memento,
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
  } as unknown as ExtensionContext;
  contexts.push(context);
  return { context, state, secrets };
}

type Edits = Parameters<typeof draftEdits>[0];
type Needed = "globalState" | "api" | "files" | "current";

// The save of a draft, without all that Spook does around it.
export const saving = (options: Pick<Edits, Needed> & Partial<Edits>) =>
  draftEdits({
    stopInspection() {},
    refreshExplorer() {},
    adopted() {},
    paint() {},
    rejected: async () => {},
    summary: noSummary,
    tryNow: async () => {},
    compareOriginal: async () => {},
    landed() {},
    keepVersion() {},
    putBack: { review: async () => {}, offerBefore() {} },
    findVersion: async () => undefined,
    combine: async () => false,
    unanswered: async () => undefined,
    kept() {},
    ...options,
  }).save;

// A home with one automation, that somebody can also change elsewhere.
export function draftHouse() {
  const { state, context } = storage();
  let saved: ManagedDocument = {
    key: "42",
    revision: "r1",
    ownership: "managed",
    config: { alias: "Hall", triggers: [{ trigger: "time", at: "07:00:00" }] },
  };
  const api: EditorAPI = {
    choose: async () => undefined,
    open: async () => saved,
    async save(_home, _kind, _key, revision, config) {
      if (revision !== saved.revision)
        throw Object.assign(new Error("conflict"), { code: "conflict" });
      saved = { ...saved, revision: revision + "+", config };
      return { revision: saved.revision, loaded: true, load_error: null };
    },
  };
  const remote = { home, client: { result: { capabilities: [] } } };

  return {
    // One extension host lifetime: the same storage, fresh in-memory state.
    start() {
      const files = registerFiles(context, api);
      const save = saving({
        globalState: context.globalState,
        api,
        files,
        current: () => remote as never,
      });
      return {
        files,
        save: (tab: object, draft: Draft) => save(tab as TextDocument, draft),
      };
    },
    state,
    api,
    remoteEdit(config: ManagedDocument["config"]) {
      saved = { ...saved, revision: "r2", config };
    },
    saved: () => saved,
  };
}
