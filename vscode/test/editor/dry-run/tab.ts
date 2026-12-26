import type { TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { Position, TextDocument, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { Editor } from "../../../src/editor/dry-run/subject.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { Piece } from "../../../src/editor/why/speaker.ts";
import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { entityList, type Raw } from "./told.ts";

// An editor with a home behind it, as much as the tab needs of both.
const { window, commands, workspace, languages } = fakeVscode();

const { registerTry } = await import("../../../src/editor/dry-run/command.ts");
const { registerTryHover } =
  await import("../../../src/editor/dry-run/alias-hover.ts");

type Row = {
  text: Piece[];
  more: Piece[][];
  rows: Row[];
  buttons: { label: string; target: number; describe: string }[];
};
export type View = {
  heading: string;
  result: string;
  rows: Row[];
  notes: string[];
  version: number;
  focus: boolean;
  status: string;
  about: string;
  stale: boolean;
  hint: boolean;
  devices: boolean;
  other: string;
  values: {
    key: string;
    label: string;
    value: string;
    notes: string[];
    mark: string;
    input?: { as: string };
  }[];
  really: boolean;
  mood?: string;
  main: string;
  asking: boolean;
  offline: boolean;
};

export const homeUrl = "https://home.test/";

export type Doc = ReturnType<typeof makeDoc>;

function makeDoc(uri: string, text: string) {
  const doc = fakeDocument(() => doc.text, {
    uri: { scheme: uri.split(":")[0], toString: () => uri },
    text,
    // Counts as its offset as well, so a test can compare it to one.
    positionAt(offset: number) {
      const before = doc.text.slice(0, offset).split("\n");
      const line = before.length - 1;
      const character = before[line].length;
      return { line, character, valueOf: () => offset };
    },
    lineAt: (position: number) => {
      const start = doc.text.lastIndexOf("\n", position - 1) + 1;
      return { text: doc.text.slice(start).split("\n")[0] };
    },
  });
  return doc;
}

export function editor(
  context: TestContext,
  { capabilities = ["editor.dry_run"] } = {},
) {
  // Only the wait after typing goes by a clock.
  context.mock.timers.reset();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: Raw[] = [];
  const answers: {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  }[] = [];
  const docs = new Map<string, Doc>();
  const drafts = new Map<string, Partial<Draft>>();
  const domains = new Map<string, string>();
  const went: { uri: string; at: number }[] = [];
  const said: string[] = [];

  function makeRemote(home = homeUrl) {
    return fakeRemote({
      home,
      name: "Home",
      timeZone: "Europe/Amsterdam",
      capabilities,
      request(type: string, fields: Raw) {
        if (type !== "spook/editor/dry_run") throw new Error(type);
        requests.push(structuredClone(fields));
        return new Promise((resolve, reject) =>
          answers.push({ resolve, reject }),
        );
      },
    });
  }

  function makePanel() {
    let gone = () => {};
    const panel = {
      viewColumn: 2,
      views: [] as View[],
      reveals: 0,
      disposed: false,
      send: (_: unknown) => {},
      reveal: () => panel.reveals++,
      dispose() {
        panel.disposed = true;
        gone();
      },
      onDidDispose: (run: () => void) => (gone = run),
      webview: {
        html: "",
        onDidReceiveMessage: (run: (message: unknown) => void) =>
          (panel.send = run),
        postMessage: (view: View) => panel.views.push(structuredClone(view)),
      },
    };
    return panel;
  }
  const panels: ReturnType<typeof makePanel>[] = [];
  let edited = new Set<(event: object) => void>();
  Object.assign(window, {
    activeTextEditor: undefined,
    createWebviewPanel() {
      panels.push(makePanel());
      return panels.at(-1);
    },
    showWarningMessage: async (message: string) => void said.push(message),
    showErrorMessage: async (message: string) => void said.push(message),
    showInformationMessage: async (message: string) => void said.push(message),
    async showTextDocument(
      doc: Doc,
      options: { selection: { start: number } },
    ) {
      went.push({ uri: String(doc.uri), at: Number(options.selection.start) });
    },
  });
  Object.defineProperty(workspace, "textDocuments", {
    configurable: true,
    get: () => [...docs.values()],
  });
  Object.assign(workspace, {
    async openTextDocument(uri: Uri) {
      const doc = docs.get(String(uri));
      if (!doc) throw new Error("This file is gone.");
      return doc;
    },
    onDidChangeTextDocument(run: (event: object) => void) {
      edited.add(run);
      return { dispose: () => edited.delete(run) };
    },
  });
  Object.assign(commands, {
    executeCommand: async () => {},
  });

  let current: Remote | undefined = makeRemote();
  const data = {
    canTry: capabilities.includes("editor.dry_run"),
    entities: async () => entityList,
  } as unknown as HomeData;
  const editorOf: Editor = {
    lookup: (uri) => drafts.get(String(uri)) as Draft | undefined,
    async resolve(doc) {
      const domain = domains.get(String(doc.uri));
      if (!domain) return;
      return {
        sections: documentSections(doc, domain),
        current: () => domains.has(String(doc.uri)),
      };
    },
  };
  const tab = registerTry(
    () => current,
    () => data,
    editorOf,
  );
  let hover!: {
    provideHover(
      doc: unknown,
      position: unknown,
      token: object,
    ): Promise<
      | { contents: { value: string }; range: { start: number; end: number } }
      | undefined
    >;
  };
  languages.registerHoverProvider = (_: unknown, own: typeof hover) => {
    hover = own;
    return { dispose() {} };
  };
  registerTryHover(() => data, editorOf);

  const open = (uri: string, text: string) => {
    const doc = makeDoc(uri, text);
    docs.set(uri, doc);
    return doc;
  };

  const h = {
    requests,
    panels,
    went,
    said,
    drafts,
    domains,
    makeRemote,
    draft(text: string, more: Partial<Draft> = {}) {
      const doc = open("spook://home/automations/hall.yaml", text);
      drafts.set(String(doc.uri), {
        kind: "automation",
        home: homeUrl,
        key: "187",
        isNew: false,
        ...more,
      });
      return doc;
    },
    file(text: string, domain = "automation") {
      const doc = open(`file:///config/${domain}s.yaml`, text);
      domains.set(String(doc.uri), domain);
      return doc;
    },
    view: () => panels.at(-1)!.views.at(-1)!,
    // The command, with the cursor at some text.
    async ask(doc: Doc, at = "alias") {
      const offset = doc.text.indexOf(at);
      window.activeTextEditor = {
        document: doc as unknown as TextDocument,
        selection: { active: offset as unknown as Position },
      };
      await commands["spook.tryNow"]();
      await setImmediate();
    },
    async run(...args: unknown[]) {
      window.activeTextEditor = undefined;
      await commands["spook.tryNow"](...args);
      await setImmediate();
    },
    // From the lines above a difference.
    async compare(doc: Doc, suggested?: Parameters<typeof tab.compare>[1]) {
      await tab.compare(doc, suggested);
      await setImmediate();
    },
    hover: (doc: Doc, at: string, token = {}) =>
      hover.provideHover(doc, doc.text.indexOf(at) + 1, token),
    async answer(value: unknown) {
      const answer = answers.shift();
      if (!answer) throw new Error("Nobody asked.");
      if (value instanceof Error) answer.reject(value);
      else answer.resolve(value);
      await setImmediate();
    },
    async send(message: object) {
      panels.at(-1)!.send(message);
      await setImmediate();
    },
    async type(doc: Doc, from: string, to: string) {
      const offset = doc.text.indexOf(from);
      doc.text = doc.text.replace(from, to);
      doc.version++;
      const change = {
        rangeOffset: offset,
        rangeLength: from.length,
        text: to,
      };
      for (const run of edited)
        run({ document: doc, contentChanges: [change] });
      await setImmediate();
    },
    async wait(milliseconds: number) {
      context.mock.timers.tick(milliseconds);
      await setImmediate();
    },
    async connect(next?: Remote, away?: string) {
      current = next;
      tab.changeHome(next, away);
      await setImmediate();
    },
    remote: () => current!,
    showLine(row: Row) {
      return h.send({
        target: row.buttons[0].target,
        version: h.view().version,
      });
    },
  };
  context.after(() => {
    edited = new Set();
  });
  return h;
}
