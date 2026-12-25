import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { ScratchView } from "../../../src/editor/scratchpad/page.ts";
import type { Sample } from "../../../src/editor/scratchpad/samples.ts";
import { scratchStore } from "../../../src/editor/scratchpad/store.ts";

// As much of VS Code as the scratchpad needs: files, tabs, a page and the
// questions that somebody can answer.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, commands = {}, workspace = {}, languages = {}, env = {};
  export const ViewColumn = { Active: -1, Beside: -2, One: 1 };
  export const FileType = { File: 1 }, FileChangeType = { Changed: 1 };
  export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2 };
  export const QuickInputButtons = { Back: {} };
  export const ProgressLocation = { Notification: 15, Window: 10 };
  export const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3 };
  export const FileSystemError = {
    FileNotFound: () => new Error("FileNotFound"),
    NoPermissions: () => new Error("NoPermissions"),
  };
  export class Disposable {
    constructor(run) { this.dispose = run; }
    static from(...all) { return new Disposable(() => all.forEach((one) => one.dispose())); }
  }
  export class EventEmitter {
    all = new Set();
    event = (run) => { this.all.add(run); return new Disposable(() => this.all.delete(run)); };
    fire(value) { for (const run of this.all) run(value); }
    dispose() { this.all.clear(); }
  }
  export class Uri {
    constructor(parts) { Object.assign(this, parts); }
    static from(parts) { return new Uri({ authority: "", path: "", ...parts }); }
    static parse(text) {
      const [, scheme, authority, path] = /^([^:]+):\\/\\/([^/]*)(.*)$/.exec(text);
      return new Uri({ scheme, authority, path });
    }
    toString() { return this.scheme + "://" + this.authority + this.path; }
  }
  export class Range { constructor(start, end) { this.start = start; this.end = end; } }
  export class CodeLens { constructor(range, command) { this.range = range; this.command = command; } }
  export class Hover { constructor(contents, range) { this.contents = contents; this.range = range; } }
  export class ThemeIcon { constructor(id) { this.id = id; } }
  export class TabInputText { constructor(uri) { this.uri = uri; } }
  export class TextEdit { static replace(range, newText) { return { range, newText }; } }
  export class Diagnostic {
    constructor(range, message, severity) { Object.assign(this, { range, message, severity }); }
  }
  export class MarkdownString {
    constructor(value = "") { this.value = value; }
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }
  export class WorkspaceEdit {
    edits = [];
    replace(uri, range, text) { this.edits.push({ uri, range, text }); }
  }
`);
const vscode = await import(api);
const { window, commands, workspace, languages, env, EventEmitter, Uri } =
  vscode;
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { registerScratchpad } =
  await import("../../../src/editor/scratchpad/register.ts");
hooks.deregister();

type Address = { scheme: string; authority: string; path: string };
type Provider = {
  stat(uri: Address): Promise<{ mtime: number; size: number }>;
  readFile(uri: Address): Promise<Uint8Array>;
  writeFile(uri: Address, content: Uint8Array): Promise<void>;
};
type Problem = { range: { start: number; end: number }; message: string };

function makeDoc(uri: Address, text: string) {
  const doc = {
    uri,
    text,
    version: 1,
    isDirty: false,
    isClosed: false,
    // Everything that changed it, so a test can count the undo steps.
    changes: 0,
    getText: () => doc.text,
    offsetAt: (position: number) => position,
    positionAt: (offset: number) => offset,
    save: async () => true,
  };
  return doc;
}
export type Doc = ReturnType<typeof makeDoc>;

type Tab = { input: { uri: Address }; group: { viewColumn: number } };

// What VS Code keeps on this device, for every window of it.
export function device() {
  const secrets = new Map<string, string>();
  const state = new Map<string, unknown>();
  const changes = new EventEmitter();
  return {
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => {
        secrets.set(key, value);
        changes.fire({ key });
      },
      onDidChange: changes.event,
    },
    globalState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => void state.set(key, value),
    },
    kept: secrets,
  };
}
export type Device = ReturnType<typeof device>;

export const otherWindow = ({ secrets, globalState }: Device) =>
  scratchStore(secrets, globalState as never);

export function editor(
  context: TestContext,
  {
    kept = device(),
    files = {} as Record<string, string>,
    feedback = "decorations",
    trusted = true,
    connected = true,
  } = {},
) {
  context.mock.timers.reset();
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e12 });

  const event = <T>() =>
    new EventEmitter() as {
      event: unknown;
      fire: (value: T) => void;
    };
  const typed = event<object>();
  const opened = event<Doc>();
  const closed = event<Doc>();
  const tabsChanged = event<object>();
  const activeChanged = event<object | undefined>();
  const windowState = event<object>();
  const settings = event<object>();
  const trust = event<void>();

  const docs = new Map<string, Doc>();
  const tabs: Tab[] = [];
  const said: string[] = [];
  const asked: { message: string; choices: string[] }[] = [];
  const answers: (string | undefined)[] = [];
  const ran: unknown[][] = [];
  const run: Record<string, (guard?: unknown) => Promise<unknown>> = {};
  const providers: Record<string, Provider> = {};
  const contents: Record<string, (uri: Address) => string> = {};
  const problems = new Map<string, Problem[]>();
  const pickers: ReturnType<typeof makePicker>[] = [];
  const names: (string | undefined)[] = [];
  let refusedName: string | undefined;
  let askHome = true;
  let clipboard: string | undefined;
  let editing = true;
  let format!: (
    doc: Doc,
    options: unknown,
    token: object,
  ) => Promise<{ newText: string }[] | undefined>;
  let lenses!: (doc: Doc) => Promise<{ command: { title: string } }[]>;

  async function documentAt(uri: Address) {
    const known = docs.get(String(uri));
    if (known && !known.isClosed) return known;
    const provider = providers[uri.scheme];
    if (!provider && files[String(uri)] === undefined) throw new Error("gone");
    const text = provider
      ? new TextDecoder().decode(await provider.readFile(uri))
      : files[String(uri)];
    const doc = makeDoc(uri, text);
    doc.save = async () => {
      if (provider)
        await provider.writeFile(uri, new TextEncoder().encode(doc.text));
      doc.isDirty = false;
      return true;
    };
    docs.set(String(uri), doc);
    opened.fire(doc);
    return doc;
  }

  async function show(uri: Address, viewColumn = 1) {
    const document = await documentAt(uri);
    if (!tabs.some(({ input }) => String(input.uri) === String(uri))) {
      const column = viewColumn < 0 ? 1 : viewColumn;
      tabs.push({
        input: new vscode.TabInputText(uri),
        group: { viewColumn: column },
      });
    }
    const selection = { start: 0, end: 0, isEmpty: true };
    const editor = { document, selection, viewColumn: 1 };
    window.activeTextEditor = editor;
    window.visibleTextEditors = [editor];
    activeChanged.fire(editor);
    return editor;
  }

  function close(gone: Tab[]) {
    for (const tab of gone) tabs.splice(tabs.indexOf(tab), 1);
    for (const { input } of gone) {
      const doc = docs.get(String(input.uri));
      if (!doc) continue;
      doc.isClosed = true;
      docs.delete(String(input.uri));
      closed.fire(doc);
      if (window.activeTextEditor?.document === doc)
        window.activeTextEditor = undefined;
    }
    tabsChanged.fire({ closed: gone });
  }

  function change(doc: Doc, start: number, end: number, text: string) {
    doc.text = doc.text.slice(0, start) + text + doc.text.slice(end);
    doc.version++;
    doc.changes++;
    doc.isDirty = true;
    typed.fire({
      document: doc,
      contentChanges: [{ rangeOffset: start, rangeLength: end - start, text }],
    });
  }

  const message = async (text: string, ...rest: unknown[]) => {
    said.push(text);
    const choices = rest.filter((one) => typeof one === "string");
    if (!choices.length) return;
    asked.push({ message: text, choices });
    const answer = answers.shift();
    if (answer !== undefined) assert.ok(choices.includes(answer), answer);
    return answer;
  };

  function makePicker() {
    type Item = { label: string; buttons?: { tooltip: string }[] };
    const handlers: Record<string, (value?: unknown) => void> = {};
    const on = (name: string) => (run: () => void) => (handlers[name] = run);
    return {
      items: [] as Item[],
      selectedItems: [] as Item[],
      handlers,
      open: false,
      onDidTriggerButton: on("button"),
      onDidTriggerItemButton: on("itemButton"),
      onDidAccept: on("accept"),
      onDidHide: on("hide"),
      show() {
        this.open = true;
      },
      hide() {
        this.open = false;
        handlers.hide();
      },
      dispose() {},
    };
  }

  function makePanel() {
    const handlers: Record<string, (value?: unknown) => void> = {};
    const on = (name: string) => (run: () => void) => (handlers[name] = run);
    const panel = {
      visible: true,
      gone: false,
      views: [] as ScratchView[],
      reveal() {},
      dispose() {
        panel.gone = true;
        handlers.dispose();
      },
      onDidDispose: on("dispose"),
      onDidChangeViewState: on("state"),
      see(visible: boolean) {
        panel.visible = visible;
        handlers.state();
      },
      send: (message: object) => handlers.message(message),
      webview: {
        html: "",
        onDidReceiveMessage: on("message"),
        postMessage: (view: ScratchView) =>
          panel.views.push(structuredClone(view)),
      },
    };
    return panel;
  }
  const panels: ReturnType<typeof makePanel>[] = [];

  Object.assign(window, {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    activeColorTheme: { kind: 2 },
    tabGroups: {
      all: [{ viewColumn: 1, tabs }],
      close: async (gone: Tab[]) => close(gone),
      onDidChangeTabs: tabsChanged.event,
    },
    showTextDocument: (
      what: Doc | Address,
      { viewColumn }: { viewColumn?: number } = {},
    ) => show("uri" in what ? what.uri : what, viewColumn),
    createWebviewPanel: (type: string) => {
      assert.equal(type, "spook.scratchpad");
      panels.push(makePanel());
      return panels.at(-1);
    },
    createQuickPick: () => {
      pickers.push(makePicker());
      return pickers.at(-1);
    },
    async showInputBox({
      validateInput,
    }: {
      validateInput: (value: string) => string | undefined;
    }) {
      const name = names.shift();
      refusedName = name === undefined ? undefined : validateInput(name);
      return refusedName ? undefined : name;
    },
    withProgress: (_: unknown, work: () => unknown) => work(),
    setStatusBarMessage: (text: string) => void said.push(text),
    showInformationMessage: message,
    showWarningMessage: message,
    showErrorMessage: message,
    onDidChangeActiveTextEditor: activeChanged.event,
    onDidChangeWindowState: windowState.event,
  });
  Object.assign(workspace, {
    isTrusted: trusted,
    openTextDocument: documentAt,
    getConfiguration: (section: string) => ({
      get: (key: string, fallback: unknown) =>
        ({
          "spook.live.feedback": feedback,
          "spook.checks.askHome": askHome,
        })[section + "." + key] ?? fallback,
    }),
    async applyEdit({
      edits,
    }: {
      edits: {
        uri: Address;
        range: { start: number; end: number };
        text: string;
      }[];
    }) {
      if (!editing) return false;
      for (const { uri, range, text } of edits)
        change(docs.get(String(uri))!, range.start, range.end, text);
      return true;
    },
    registerFileSystemProvider(scheme: string, provider: Provider) {
      providers[scheme] = provider;
      return { dispose() {} };
    },
    registerTextDocumentContentProvider(
      scheme: string,
      provider: { provideTextDocumentContent: (uri: Address) => string },
    ) {
      contents[scheme] = provider.provideTextDocumentContent;
      return { dispose() {} };
    },
    onDidChangeTextDocument: typed.event,
    onDidOpenTextDocument: opened.event,
    onDidCloseTextDocument: closed.event,
    onDidChangeConfiguration: settings.event,
    onDidGrantWorkspaceTrust: trust.event,
  });
  Object.defineProperty(workspace, "textDocuments", {
    configurable: true,
    get: () => [...docs.values()],
  });
  Object.assign(languages, {
    createDiagnosticCollection: () => ({
      set: (uri: Address, found: Problem[]) => problems.set(String(uri), found),
      delete: (uri: Address) => problems.delete(String(uri)),
      clear: () => problems.clear(),
      dispose() {},
    }),
    registerCodeLensProvider(
      _: unknown,
      provider: { provideCodeLenses: typeof lenses },
    ) {
      lenses = provider.provideCodeLenses;
      return { dispose() {} };
    },
    registerDocumentFormattingEditProvider(
      _: unknown,
      provider: { provideDocumentFormattingEdits: typeof format },
    ) {
      format = provider.provideDocumentFormattingEdits;
      return { dispose() {} };
    },
    registerHoverProvider: () => ({ dispose() {} }),
  });
  Object.assign(commands, {
    registerCommand(id: string, work: (typeof run)[string]) {
      run[id.replace("spook.", "")] = work;
      return { dispose() {} };
    },
    executeCommand: async (...args: unknown[]) => void ran.push(args),
  });
  env.clipboard = { writeText: async (text: string) => (clipboard = text) };

  // What it is asked once, and what it says to that.
  const requests: [string, unknown][] = [];
  const replies: Record<string, unknown> = {};
  // A home that answers when the test says so.
  const questions: {
    template: string;
    variables: unknown;
    emit: (event: unknown) => void;
    ended: boolean;
  }[] = [];
  const makeRemote = (name = "Home") =>
    ({
      home: "https://" + name.toLowerCase() + ".test/",
      address: "https://" + name.toLowerCase() + ".test/",
      name,
      client: {
        result: { capabilities: ["template.check", "template.format"] },
        async subscribe(
          _: string,
          fields: { template: string; variables: unknown },
          emit: (event: unknown) => void,
        ) {
          const question = { ...fields, emit, ended: false };
          questions.push(question);
          return () => void (question.ended = true);
        },
        async request(type: string, fields: unknown) {
          requests.push([type, fields]);
          return replies[type] ?? { findings: [] };
        },
      },
    }) as unknown as Remote;

  let current: Remote | undefined = connected ? makeRemote() : undefined;
  let away: Away | undefined;
  let sample: Sample | undefined;
  const source = { kind: "automation", data: {} };
  const scratchpad = registerScratchpad(
    {
      ...kept,
      subscriptions: { push: () => {} },
    } as unknown as ExtensionContext,
    {
      current: () => current,
      away: () => away,
      resolve: async (doc) =>
        ({
          ...source,
          text: doc.getText(),
          start: 0,
          current: () => true,
        }) as never,
      pick: async () => sample,
    },
  );

  const pass = async (milliseconds = 0) => {
    await settle();
    context.mock.timers.tick(milliseconds);
    await settle();
    await settle();
  };

  return {
    kept,
    docs,
    tabs,
    said,
    asked,
    answers,
    names,
    ran,
    questions,
    requests,
    replies,
    pickers,
    panels,
    problems,
    scratchpad,
    makeRemote,
    pass,
    close,
    // One name that somebody typed, and why it could not be.
    get refusedName() {
      return refusedName;
    },
    get clipboard() {
      return clipboard;
    },
    get active(): Doc {
      return window.activeTextEditor?.document;
    },
    place(offset: number) {
      window.activeTextEditor.selection = {
        start: offset,
        end: offset,
        isEmpty: true,
      };
    },
    readOnly: () => (editing = false),
    record: (next: Sample) => (sample = next),
    async run(id: string) {
      const done = run[id]();
      await pass();
      await done;
      if (panels.length && !panels.at(-1)!.views.length)
        panels.at(-1)!.send({ action: "ready" });
      await pass();
    },
    async open(uri: string) {
      return (await show(Uri.parse(uri))).document;
    },
    async write(doc: Doc, text: string) {
      change(doc, 0, doc.text.length, text);
      await pass();
    },
    change,
    // VS Code saves a scratch by itself, a moment after somebody typed.
    async save(doc: Doc) {
      await doc.save();
      await pass();
    },
    scratches: () =>
      tabs.filter(({ input }) => input.uri.scheme === "spook-scratch"),
    lenses: async (doc: Doc) =>
      (await lenses(doc)).map(({ command }) =>
        command.title.replace(/^\$\([a-z-]+\) /, ""),
      ),
    format: async (doc: Doc) =>
      (await format(doc, undefined, { isCancellationRequested: false }))?.[0]
        .newText,
    compared: (uri: Address) => contents[uri.scheme](uri),
    read: async (doc: Doc) =>
      new TextDecoder().decode(
        await providers["spook-scratch"].readFile(doc.uri),
      ),
    stat: (doc: Doc) => providers["spook-scratch"].stat(doc.uri),
    focusWindow: () => windowState.fire({ focused: true }),
    async trust() {
      workspace.isTrusted = true;
      trust.fire();
      await pass();
    },
    async connect(next: Remote | undefined, lost?: Away) {
      const before = (current ?? away)?.home;
      current = next;
      away = lost;
      if (before !== (next ?? lost)?.home) scratchpad.goodbye();
      scratchpad.changeHome();
      await pass();
    },
    async askHome(on: boolean) {
      askHome = on;
      settings.fire({
        affectsConfiguration: (name: string) => name === "spook.checks.askHome",
      });
      await pass();
    },
    async settings(value: string) {
      feedback = value;
      settings.fire({
        affectsConfiguration: (name: string) => name === "spook.live.feedback",
      });
      await pass();
    },
    async view() {
      await pass(1000);
      return panels.at(-1)!.views.at(-1)!;
    },
    // A page says what the view that it shows is about.
    async send(message: object) {
      const panel = panels.at(-1)!;
      panel.send({ about: panel.views.at(-1)?.about, ...message });
      await pass();
    },
  };
}
