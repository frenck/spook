// The part of VS Code the configuration folder needs, and the window of it.
import { AsyncLocalStorage } from "node:async_hooks";

import type { ExtensionContext, FileChangeType, Uri } from "vscode";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { linedDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeMemento } from "../../storage.ts";
import type { fakeHome } from "./home.ts";

// What a window was asked, and what it answers. Every window starts it again.
export const state: any = {};
const said = new AsyncLocalStorage<unknown[]>();

const on = (name: string) => (run: unknown) => {
  (state.handlers[name] ??= []).push(run);
  return { dispose() {} };
};
const say =
  (kind: string) =>
  async (message: string, ...rest: unknown[]) => {
    (said.getStore() ?? state.messages).push({ kind, message, rest });
    return state.answer?.(message, rest);
  };

export const vscode = fakeVscode({
  env: {
    uiKind: 1,
    language: "en",
    openExternal: async (uri) => !!state.opened.push(uri.toString()),
  },
  extensions: { getExtension() {} },
  FileDecoration: class {
    constructor(badge: string, tooltip: string, color: unknown) {
      Object.assign(this, { badge, tooltip, color });
    }
  },
  CancellationError: class extends Error {
    override message = "Canceled";
  },
  commands: {
    executeCommand: async (...command) => void state.commands.push(command),
    registerCommand(id, run) {
      state.handlers[id] = run;
      return { dispose() {} };
    },
  },
  workspace: {
    getConfiguration: (section) => ({
      get: (key: string, fallback: unknown) =>
        state.settings[section + "." + key] ?? fallback,
    }),
    getWorkspaceFolder(uri) {
      return this.workspaceFolders.find((folder: { uri: Uri }) =>
        uri.toString().startsWith(folder.uri.toString()),
      );
    },
    updateWorkspaceFolders(_at, _gone, ...added) {
      state.added.push(...added);
      return state.adds ?? true;
    },
    registerFileSystemProvider(scheme, provider, options) {
      Object.assign(state, { scheme, provider, options });
      return { dispose() {} };
    },
    applyEdit: ({ edits }) => state.edit(edits),
    async encode(text, { encoding }) {
      if (encoding !== "windows1252") throw new Error("Unknown");
      const codes = [...text].map((letter) => letter.charCodeAt(0));
      return Uint8Array.from(codes, (code) => (code < 256 ? code : 63));
    },
    decode: async (bytes, { encoding }) =>
      new TextDecoder(encoding.replace("windows", "windows-")).decode(bytes),
    onDidChangeConfiguration: on("settings"),
    onDidChangeTextDocument: on("change"),
    onDidOpenTextDocument: on("open"),
    onDidCloseTextDocument: on("close"),
    onWillSaveTextDocument: on("saving"),
    onDidSaveTextDocument: on("save"),
    onWillDeleteFiles: on("deleting"),
    onWillCreateFiles: on("creating"),
    onWillRenameFiles: on("renaming"),
    onDidChangeWorkspaceFolders: on("folders"),
    onDidGrantWorkspaceTrust: on("trust"),
  },
  window: {
    state: { focused: true },
    createTreeView: () => (state.notice = { dispose() {} }),
    registerFileDecorationProvider(provider) {
      state.decorations = provider;
      return { dispose() {} };
    },
    onDidChangeActiveTextEditor: on("editor"),
    onDidChangeWindowState: on("focus"),
    showInformationMessage: say("information"),
    showWarningMessage: say("warning"),
    showErrorMessage: say("error"),
    async withProgress(options, work) {
      const progress: any = { options, reports: [] };
      state.progress.push(progress);
      await work(
        { report: (value: unknown) => progress.reports.push(value) },
        {
          onCancellationRequested: (cancel: () => void) =>
            (progress.cancel = cancel),
        },
      );
      progress.done = true;
    },
    tabGroups: {
      async close(tabs: unknown[]) {
        state.closed.push(...tabs);
        return true;
      },
    },
  },
});
const { registerConfigurationFolders } =
  await import("../../../src/editor/configuration-folder/register.ts");
export const { firstFolder } =
  await import("../../../src/editor/configuration-folder/first-folder.ts");
export const { openConfigurationFolder } =
  await import("../../../src/editor/configuration-folder/open.ts");
export const { configurationHome, configurationRoot } =
  await import("../../../src/editor/workspace/home-workspace.ts");
export const { folderRows, largeFolders, searchConfigurationFolder } =
  await import("../../../src/editor/search/folder-search.ts");

export type Doc = {
  uri: Uri;
  text: string;
  version: number;
  isDirty: boolean;
  isClosed: boolean;
  encoding: string;
  getText(): string;
  readonly lineCount: number;
  lineAt(line: number): { text: string };
};
type Place = { line: number; character: number };
type Edit = {
  uri: Uri;
  range: { start: Place; end: Place };
  text: string;
  metadata?: { label: string; needsConfirmation: boolean };
};

export const overwrite = { create: true, overwrite: true };
export const settle = (delay = 10) =>
  new Promise((resolve) => setTimeout(resolve, delay));

// One window. With the same stored values it is that window after a reload.
export function openWindow(
  server: ReturnType<typeof fakeHome>,
  {
    stored = new Map<string, unknown>(),
    bound = new Map<string, unknown>(),
    mounted = true,
    connected = true,
    // Nobody opened a configuration folder on this computer before.
    first = false,
  } = {},
) {
  const { window, workspace } = vscode;
  // A window can still say something after its test, like which files did not
  // arrive. That is no message of the next window.
  const messages: unknown[] = [];
  said.enterWith(messages);
  Object.assign(state, {
    handlers: {},
    commands: [],
    messages,
    progress: [],
    closed: [],
    opened: [],
    added: [],
    answer: undefined,
    adds: undefined,
    settings: {},
    connected: [],
  });
  Object.assign(workspace, {
    isTrusted: true,
    textDocuments: [],
    workspaceFolders: [],
    workspaceFile: undefined,
  });
  window.tabGroups.all = [];
  window.terminals = [];
  window.state.focused = true;

  if (!first) bound.set("spook.configurationFolderTold", true);
  const context = {
    subscriptions: [],
    globalState: fakeMemento(bound),
    workspaceState: fakeMemento(stored),
  } as unknown as ExtensionContext;

  let current: Remote | undefined = connected ? server.connect() : undefined;
  const root = configurationRoot(context, server.connect());
  if (mounted)
    workspace.workspaceFolders = [{ uri: root, name: "Canal House" }];

  const events: { type: FileChangeType; uri: Uri }[] = [];
  const folders = registerConfigurationFolders(
    context,
    () => current,
    undefined,
    async (home) => void state.connected.push(home),
    (changes) => events.push(...changes),
  );
  folders.update(current);
  state.edit = async ([{ uri, range, text, metadata }]: Edit[]) => {
    const doc: Doc = workspace.textDocuments.find(
      (doc: Doc) => doc.uri.toString() === uri.toString(),
    );
    const { version } = doc;
    await settle(0);
    // VS Code refuses an edit of text that changed in the meantime.
    if (doc.version !== version) return false;

    const offset = ({ line, character }: Place) =>
      doc.text.split("\n").slice(0, line).join("\n").length +
      (line ? 1 : 0) +
      character;
    const [from, to] = [offset(range.start), offset(range.end)];
    // It leaves out an edit that changes nothing, unless it has a label.
    if (!metadata && doc.text.slice(from, to) === text) return true;
    doc.text = doc.text.slice(0, from) + text + doc.text.slice(to);
    doc.isDirty = true;
    doc.version++;
    tell("change", { document: doc });
    return true;
  };

  const tell = (name: string, value?: unknown) => {
    for (const listen of state.handlers[name] ?? []) listen(value);
  };

  return {
    state,
    window,
    workspace,
    context,
    folders,
    events,
    stored,
    bound,
    root,
    provider: state.provider,
    at: (path: string): Uri => vscode.Uri.joinPath(root, path),
    get remote() {
      return current!;
    },
    waitsFor: () =>
      state.commands.findLast(
        ([, key]: string[]) => key === "spook.configurationFolderWaitsFor",
      )?.[2],
    messages: () =>
      state.messages.map(({ message }: { message: string }) => message),

    open(path: string, text: string, isDirty = false): Doc {
      const doc: Doc = linedDocument(() => doc.text, {
        uri: vscode.Uri.joinPath(root, path),
        text,
        isDirty,
        encoding: "utf8",
      });
      workspace.textDocuments.push(doc);
      tell("open", doc);
      return doc;
    },
    show(doc: Doc, text: string, isDirty = true) {
      const version = doc.version + (doc.text === text ? 0 : 1);
      Object.assign(doc, { text, isDirty, version });
      tell("change", { document: doc });
    },
    // What VS Code does before it deletes a file, moves or copies one over it,
    // or puts an upload there: it says so, and then stops calling the text in
    // the editor unsaved. The question it asked does not mention that text.
    async over(
      path: string,
      work: () => Promise<unknown>,
      announce = "deleting",
    ) {
      const uri = vscode.Uri.joinPath(root, path);
      tell(announce, {
        files: announce === "renaming" ? [{ newUri: uri }] : [uri],
      });
      for (const doc of workspace.textDocuments as Doc[]) {
        const below = (doc.uri.path + "/").startsWith(uri.path + "/");
        if (!below || !doc.isDirty) continue;
        doc.isDirty = false;
        tell("change", { document: doc });
      }
      await state.provider.delete(uri, { recursive: true });
      await work();
    },
    close(doc: Doc) {
      doc.isClosed = true;
      workspace.textDocuments = workspace.textDocuments.filter(
        (other: Doc) => other !== doc,
      );
      tell("close", doc);
    },
    // VS Code compares them side by side, with a document of its own.
    compare(doc: Doc, text: string) {
      const original = {
        ...doc,
        uri: doc.uri.with({ scheme: "conflictResolution", query: "{}" }),
        text,
        getText: (): string => original.text,
        isDirty: false,
      };
      workspace.textDocuments.push(original);
      const input = new vscode.TabInputTextDiff(original.uri, doc.uri);
      window.tabGroups.all = [{ tabs: [{ input, isActive: true }] }];
      return original;
    },
    async save(
      doc: Doc,
      bytes = new TextEncoder().encode(doc.text),
      reason = vscode.TextDocumentSaveReason.Manual,
    ) {
      tell("saving", { document: doc, reason });
      await state.provider.writeFile(doc.uri, bytes, overwrite);
      doc.isDirty = false;
      tell("change", { document: doc });
      tell("save", doc);
    },
    focus(focused: boolean) {
      window.state.focused = focused;
      tell("focus", { focused });
    },
    // Without an away the home is gone for good: signed out, or another one.
    disconnect(state?: Away["state"]) {
      current = undefined;
      folders.update(
        undefined,
        state && {
          home: server.home,
          name: "Canal House",
          since: 0,
          state,
        },
      );
    },
    reconnect(remote = server.connect()) {
      current = remote;
      folders.update(remote);
    },
  };
}
