import {
  commands,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Section } from "../configuration/sections.ts";
import { linkedSection } from "./linked-section.ts";

type Source = { sections: Section[]; current(): boolean };
type Projection = NonNullable<ReturnType<typeof linkedSection>>;

// Consent belongs to one open file and one connection. It is never stored
// in workspace settings or transferred to another editor on a home switch.
export function registerLinkedLive(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: (doc: TextDocument) => Promise<Source | undefined>,
  show: (doc: TextDocument, section: Projection) => void,
  clear: (doc: TextDocument) => void,
  suspend: (doc: TextDocument) => void,
) {
  let session:
    { doc: TextDocument; remote: Remote; editor: TextEditor } | undefined;
  let active:
    { start: number; end: number; version: number; source: Source } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const enabled = () =>
    workspace.isTrusted &&
    workspace.getConfiguration("spook.live").get("feedback") !== "off";
  const offset = (editor: TextEditor) =>
    editor.document.offsetAt(editor.selection.active);

  function release() {
    clearTimeout(expiry);
    expiry = undefined;
    if (active && session) clear(session.doc);
    active = undefined;
  }

  function stop() {
    ++generation;
    clearTimeout(timer);
    if (!session) return;
    release();
    session = undefined;
    void commands.executeCommand("setContext", "spook.fileChecks", false);
  }

  function display(doc: TextDocument, source: Source, section: Projection) {
    if (active && active.start !== section.start) release();
    clearTimeout(expiry);
    expiry = undefined;
    active = {
      start: section.start,
      end: section.start + section.text.length,
      version: doc.version,
      source,
    };
    show(doc, section);
  }

  async function start() {
    const editor = window.activeTextEditor;
    const remote = current();
    if (!editor || !remote || !enabled() || session) return;
    const doc = editor.document;
    const version = doc.version;
    const request = ++generation;
    const valid = () =>
      request === generation &&
      enabled() &&
      current() === remote &&
      window.activeTextEditor === editor &&
      !doc.isClosed &&
      version === doc.version;
    const source = await resolve(doc);
    if (!valid()) return;
    if (
      !source?.current() ||
      !linkedSection(doc, source.sections, offset(editor))
    ) {
      void window.showInformationMessage(
        "Place the cursor inside a linked YAML automation or script with no blueprint, tags or aliases.",
      );
      return;
    }
    const action = "Start Live Checks";
    const answer = await window.showInformationMessage(
      `Check triggers and conditions in ${doc.uri.path.split("/").pop()} on ${remote.name}?`,
      {
        modal: true,
        detail:
          "Checks follow the automation or script under your cursor in this file. Spook sends supported trigger and condition values, including unsaved edits, to Home Assistant. It skips action templates and never runs actions. Checks stop when you hide this file or disconnect.",
      },
      action,
    );
    if (answer !== action || !valid() || !source.current()) return;
    const section = linkedSection(doc, source.sections, offset(editor));
    if (!section) return;
    session = { doc, remote, editor };
    void commands.executeCommand("setContext", "spook.fileChecks", true);
    display(doc, source, section);
  }

  async function read(request: number) {
    if (!session || request !== generation) return;
    const { doc, remote, editor } = session;
    const version = doc.version;
    const source = await resolve(doc);
    if (request !== generation) return;
    if (!enabled() || doc.isClosed || current() !== remote || !source)
      return stop();
    if (doc.version !== version || !source.current()) return release();
    const section = linkedSection(doc, source.sections, offset(editor));
    if (section) display(doc, source, section);
    else release();
  }

  function refresh() {
    if (!session) return;
    if (!enabled() || current() !== session.remote) return stop();
    const request = ++generation;
    clearTimeout(timer);
    // A project refresh can come from an unrelated file. Hide stale ranges
    // while resolving, but give unchanged watches a chance to keep listening.
    if (active && !expiry) {
      suspend(session.doc);
      expiry = setTimeout(release, 2000);
    }
    timer = setTimeout(
      () =>
        void read(request).catch(() => {
          if (request === generation) stop();
        }),
      250,
    );
  }

  function follow(editor?: TextEditor) {
    if (!session || !editor || session.doc !== editor.document) return;
    session.editor = editor;
    if (active && active.version === session.doc.version) {
      const position = offset(editor);
      if (position < active.start || position > active.end) release();
      else if (active.source.current()) return;
    }
    refresh();
  }

  context.subscriptions.push(
    commands.registerCommand("spook.startFileChecks", start),
    commands.registerCommand("spook.stopFileChecks", stop),
    window.onDidChangeActiveTextEditor(follow),
    window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === window.activeTextEditor) follow(textEditor);
    }),
    window.onDidChangeVisibleTextEditors((editors) => {
      if (!session) return;
      const visible = editors.find(
        (editor) => editor.document === session?.doc,
      );
      if (!visible) stop();
      else if (!editors.includes(session.editor)) follow(visible);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (session?.doc === doc) stop();
    }),
    { dispose: stop },
  );
  return { stop, refresh };
}
