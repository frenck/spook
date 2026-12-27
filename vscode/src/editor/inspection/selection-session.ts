import {
  commands,
  Disposable,
  languages,
  Selection,
  type TextEditor,
  TextEditorRevealType,
  type ViewColumn,
  window,
  workspace,
} from "vscode";

import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { inspectionIndex, type Path } from "./inspection.ts";

type Pairing = {
  client: EditorClient;
  // How the browser and the editor find each other.
  session: string;
  editor: TextEditor;
  draft: Draft;
  // The saved version, as YAML. The browser shows that one.
  saved: string;
  active: () => boolean;
  end: () => void;
};

const isPath = (value: unknown): value is Path =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === "string" || typeof part === "number");

// Starts a session that keeps the selection in a draft and the one in a paired
// browser the same. Gives what stops it, or nothing when it is over already.
export async function selectionSession(pairing: Pairing) {
  const session = new SelectionSession(pairing);
  return (await session.start()) ? () => session.dispose() : undefined;
}

class SelectionSession {
  private readonly pairing: Pairing;
  private readonly fields: { session: string; side: "editor" };
  private readonly index: ReturnType<typeof inspectionIndex>;
  private readonly revision: string;
  // Where the editor was, also after it moved or closed.
  private readonly column: ViewColumn | undefined;
  private unsubscribe: (() => void) | undefined;
  private listeners: Disposable | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private restore: ReturnType<typeof setTimeout> | undefined;
  // The last place that the browser was sent to.
  private previous = "";

  constructor(pairing: Pairing) {
    const { session, editor, saved, draft } = pairing;
    this.pairing = pairing;
    this.fields = { session, side: "editor" };
    this.index = inspectionIndex(editor.document, saved, draft.kind);
    this.revision = draft.revision;
    this.column = editor.viewColumn;
  }

  async start() {
    const { client, active } = this.pairing;
    const unsubscribe = await client.subscribe(
      "spook/editor/inspect",
      this.fields,
      (event) => this.receive(event),
    );
    if (!active() || this.doc.isClosed) {
      unsubscribe();
      return false;
    }
    this.unsubscribe = unsubscribe;
    this.listeners = this.listen();
    this.setCanReveal();
    this.follow();
    return true;
  }

  dispose() {
    void setContext("spook.canReveal", false);
    clearTimeout(this.timer);
    clearTimeout(this.restore);
    this.unsubscribe?.();
    this.listeners?.dispose();
  }

  private get doc() {
    return this.pairing.editor.document;
  }

  private get isOutdated() {
    return this.pairing.draft.revision !== this.revision;
  }

  private listen() {
    const { doc } = this;
    return Disposable.from(
      window.onDidChangeTextEditorSelection(({ textEditor }) => {
        if (textEditor.document === doc) this.follow();
      }),
      workspace.onDidChangeTextDocument(({ document }) => {
        if (document === doc) this.follow();
      }),
      workspace.onDidCloseTextDocument((closed) => {
        if (closed === doc) this.pairing.end();
      }),
      window.onDidChangeVisibleTextEditors(() => this.follow()),
      languages.registerHoverProvider(
        { scheme: "spook" },
        {
          provideHover: (document, position) => {
            if (document === doc) this.follow(doc.offsetAt(position));
            return undefined;
          },
        },
      ),
      commands.registerCommand("spook.revealInspection", () => this.reveal()),
      window.onDidChangeActiveTextEditor(() => this.setCanReveal()),
    );
  }

  private setCanReveal() {
    void setContext(
      "spook.canReveal",
      window.activeTextEditor?.document === this.doc,
    );
  }

  // Something was selected in the browser. Select the same in the draft.
  private receive(event: unknown) {
    const { active, end } = this.pairing;
    if (!active() || !mapping(event)) return;
    if ("not_loaded" in event || this.isOutdated) {
      end();
      return;
    }
    if (!isPath(event.path)) return;
    const span = this.index.rangeFor(event.path);
    if (span) void this.select(span);
    else
      window.setStatusBarMessage(
        "$(info) " + t("No matching item in this draft"),
        3000,
      );
  }

  private async select(span: { start: number; end: number }) {
    const { doc } = this;
    const { version } = doc;
    const editor = await window.showTextDocument(doc, {
      viewColumn: this.column,
      preview: false,
    });
    if (
      !this.pairing.active() ||
      doc.isClosed ||
      doc.version !== version ||
      this.isOutdated
    )
      return;
    const range = rangeOf(doc, span);
    editor.selection = new Selection(range.start, range.end);
    editor.revealRange(range, TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private pathIn(editor: TextEditor, offset?: number) {
    return this.index.pathAt(
      offset ?? this.doc.offsetAt(editor.selection.start),
    );
  }

  private point(path: Path, reveal?: true) {
    return this.pairing.client.request("spook/editor/point", {
      ...this.fields,
      path,
      ...(reveal && { reveal }),
    });
  }

  private async reveal() {
    const { active } = this.pairing;
    const editor = window.activeTextEditor;
    if (!active() || editor?.document !== this.doc || this.isOutdated) return;
    const path = this.pathIn(editor);
    if (!path.length) {
      window.setStatusBarMessage(
        "$(info) " + t("Select an item that matches the saved configuration"),
        3500,
      );
      return;
    }
    clearTimeout(this.restore);
    clearTimeout(this.timer);
    this.previous = JSON.stringify(path);
    try {
      await this.point(path, true);
    } catch {
      if (active())
        void window.showWarningMessage(
          t(
            "Could not reach the paired browser. Open Inspect in Home Assistant again.",
          ),
        );
    }
  }

  // Sends the browser to what is selected here, or for a moment to what the
  // mouse is over.
  private follow(hover?: number) {
    clearTimeout(this.restore);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.pointAt(hover), 120);
  }

  private pointAt(hover?: number) {
    const { active, end } = this.pairing;
    if (!active()) return;
    if (this.isOutdated) {
      end();
      return;
    }
    const editor = window.visibleTextEditors.find(
      ({ document }) => document === this.doc,
    );
    const path = editor ? this.pathIn(editor, hover) : [];
    // VS Code has no hover-ended event. Return to the caret after a peek.
    if (hover !== undefined)
      this.restore = setTimeout(() => this.follow(), 1800);
    const next = JSON.stringify(path);
    if (next === this.previous) return;
    this.previous = next;
    void this.point(path).catch(end);
  }
}
