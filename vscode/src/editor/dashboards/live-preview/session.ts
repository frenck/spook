import {
  type Disposable,
  Range,
  Selection,
  TabInputText,
  TabInputTextDiff,
  type TextDocument,
  type TextEditor,
  TextEditorRevealType,
  type ViewColumn,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { noteMistake } from "../../../log.ts";
import { mapping } from "../../../protocol/values.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { applyEdits, difference } from "../../yaml/spans.ts";
import { same } from "./compare.ts";
import { type End, PageLink } from "./page-link.ts";
import type { Trust } from "./part-reader.ts";
import { type Reason, Refusal } from "./refusal.ts";
import { pathAt, readShown } from "./shown.ts";
import { draftVersions, type Version } from "./versions.ts";

// Home Assistant closes a connection that sends more than 4 MiB at once.
const largest = 3_500_000;

export const isTooLarge = (config: unknown) =>
  new TextEncoder().encode(JSON.stringify(config)).length > largest;

// A person makes fewer changes than this before the first one is in the YAML.
const mostChanges = 20;

export const isFile = (doc: TextDocument) => doc.uri.scheme !== "spook";

// VS Code can keep a document for a while after its last tab is gone.
const isInTab = (uri: string) =>
  window.tabGroups.all.some(({ tabs }) =>
    tabs.some(
      ({ input }) =>
        (input instanceof TabInputText && input.uri.toString() === uri) ||
        (input instanceof TabInputTextDiff &&
          input.modified.toString() === uri),
    ),
  );

type Options = {
  id: string;
  editor: TextEditor;
  // What runs in the home already.
  trusted: () => Trust;
  ended: (why?: End) => void;
};

// One draft and the page that shows it. The page draws and VS Code writes:
// the only thing that comes back is a change for the YAML.
export class PreviewSession {
  readonly uri: string;
  private readonly page: PageLink;
  private readonly trusted: () => Trust;
  private readonly ended: (why?: End) => void;
  private readonly versions: ReturnType<typeof draftVersions>;
  private readonly listeners: Disposable[];
  private doc: TextDocument;
  private column: ViewColumn | undefined;
  private cursor: number;
  // By the person typing, and not by a change above the cursor.
  private moved = true;
  private pointed = "";

  // The page shows a version from before the mistake that is in the YAML now.
  private mistake = false;
  private allowed = false;
  private asked = false;
  private saidLarge = false;
  // How long the page took to draw the last one.
  private drawing = 0;

  private sending: ReturnType<typeof setTimeout> | undefined;
  private pointing: ReturnType<typeof setTimeout> | undefined;
  private changes = Promise.resolve();
  private changing = 0;

  constructor({ id, editor, trusted, ended }: Options) {
    this.doc = editor.document;
    this.uri = this.doc.uri.toString();
    this.versions = draftVersions(isFile(this.doc));
    this.column = editor.viewColumn;
    this.cursor = this.doc.offsetAt(editor.selection.active);
    this.trusted = trusted;
    this.ended = ended;
    this.page = new PageLink(id, {
      opened: () => {
        this.moved = true;
        this.update(true);
      },
      received: (message) => this.receive(message),
      gone: () => this.end(),
    });
    this.listeners = this.listen();
  }

  connect(remote: Remote) {
    return this.page.connect(remote);
  }

  changeHome(next: Remote | undefined, home: string | undefined) {
    const { remote } = this.page;
    if (next === remote) return;
    if (home !== remote?.home) return this.end("home");
    if (next) this.page.reconnect(next);
    else this.page.disconnect();
  }

  // The view with the cursor in it, for the address of the page.
  view() {
    try {
      const text = this.doc.getText();
      const { root } = readShown(text, { file: isFile(this.doc) });
      const [list, index] = pathAt(text, root, this.cursor);
      return list === "views" ? index : 0;
    } catch {
      return 0;
    }
  }

  end(why?: End) {
    if (this.page.isClosed) return;
    this.page.close(why);
    clearTimeout(this.sending);
    clearTimeout(this.pointing);
    for (const listener of this.listeners) listener.dispose();
    this.ended(why);
  }

  private listen() {
    const isOurs = (other: TextDocument) => other.uri.toString() === this.uri;
    return [
      workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (!isOurs(document) || !contentChanges.length) return;
        // Each one counts in the text before any of them. From the last one
        // up, that is the same as one after the other.
        const typed = contentChanges.map((change) => ({
          start: change.rangeOffset,
          end: change.rangeOffset + change.rangeLength,
          text: change.text,
        }));
        this.versions.typed(
          typed.sort((one, other) => other.start - one.start),
        );
        this.updateSoon();
      }),
      window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (!isOurs(textEditor.document)) return;
        this.column = textEditor.viewColumn;
        this.cursor = textEditor.document.offsetAt(textEditor.selection.active);
        // Without a kind, a change above it moved the cursor along.
        if (kind !== undefined) this.moved = true;
        clearTimeout(this.pointing);
        this.pointing = setTimeout(() => this.point(), 120);
      }),
      // Changing the language of a file closes and opens it as well.
      workspace.onDidOpenTextDocument((opened) => {
        if (!isOurs(opened)) return;
        const [before, after] = [this.doc.getText(), opened.getText()];
        this.doc = opened;
        if (before === after) return;
        this.versions.typed([difference(before, after)]);
        this.updateSoon();
      }),
      window.tabGroups.onDidChangeTabs(({ closed }) => {
        // A tab that goes to another group closes and opens.
        if (closed.length)
          setTimeout(() => {
            if (!isInTab(this.uri)) this.end("closed");
          }, 500);
      }),
    ];
  }

  private receive(message: unknown) {
    if (!mapping(message)) return;
    const { change, select, shown, missing, allow } = message;
    if (mapping(change)) this.queue(change);
    else if (mapping(select)) void this.reveal(select.version, select.path);
    else if (typeof shown === "number" && Number.isFinite(shown))
      this.drawing = shown;
    else if (allow === true) this.showAll();
    else if (missing === true) this.end("unsupported");
  }

  private sendDraft({ number, shown, repeats }: Version) {
    if (isTooLarge(shown.root.value)) {
      this.sayTooLarge();
      return this.page.send({ note: "large" });
    }
    if (shown.hidden) void this.askToShow();
    return this.page.send({
      draft: {
        version: number,
        held: shown.held,
        ...(!repeats && { config: shown.root.value }),
        // Where the page can load from, once something new in the draft can
        // put an address together that is not to be seen in the YAML.
        ...(shown.unsure && { origins: this.trusted().origins }),
        ...(this.allowed && { allowed: true }),
      },
    });
  }

  private sayTooLarge() {
    if (this.saidLarge) return;
    this.saidLarge = true;
    void window.showWarningMessage(
      t(
        "The dashboard became too large to send to Home Assistant. The preview keeps the last version that fits.",
      ),
    );
  }

  // A card that waits says so itself. A background has no place to do that.
  private async askToShow() {
    if (this.asked) return;
    this.asked = true;
    const show = t("Show it");
    const answer = await window.showInformationMessage(
      t(
        "Something new in this dashboard loads from another address, or is code. The preview leaves it out. Show it, and everything you type after this?",
      ),
      show,
    );
    if (answer === show && !this.page.isClosed) this.showAll();
  }

  private showAll() {
    this.allowed = true;
    this.versions.allow();
    this.update(true);
  }

  private update(again = false) {
    clearTimeout(this.sending);
    if (!this.page.isOpen || this.page.isClosed) return;
    const text = this.doc.getText();
    const known = this.versions.latest;
    let version: Version;
    if (known?.text === text && !again) version = known;
    else
      try {
        version = this.versions.add(text, this.trusted());
        if (again) version.repeats = false;
      } catch {
        // The page keeps the last version that worked, and says so. One that
        // is just open has not seen that one yet.
        if (again && known) void this.sendDraft({ ...known, repeats: false });
        this.mistake = true;
        void this.page.send({ note: "mistake" });
        return;
      }
    if (version !== known || this.mistake) {
      this.mistake = false;
      void this.sendDraft(version);
    }
    this.point();
  }

  // Quick, but not on every letter. A page that needs longer gets less.
  private updateSoon() {
    clearTimeout(this.sending);
    const wait = Math.min(2000, Math.max(300, 2 * this.drawing));
    this.sending = setTimeout(() => this.update(), wait);
  }

  private point() {
    clearTimeout(this.pointing);
    const version = this.versions.latest;
    // The next version points for itself.
    if (!version || version.text !== this.doc.getText()) return;
    const path = this.versions.pathAt(version, this.cursor);
    const next = JSON.stringify([version.number, path]);
    if (next === this.pointed && !this.moved) return;
    this.pointed = next;
    void this.page.send({
      point: { version: version.number, path, moved: this.moved },
    });
    this.moved = false;
  }

  // Shows the YAML of a card that was selected on the page.
  private async reveal(from: unknown, path: unknown) {
    if (!Array.isArray(path)) return;
    const offset = this.versions.placeOf(from, path);
    if (offset === undefined) return;
    const doc = this.doc;
    const target =
      window.visibleTextEditors.find((open) => open.document === doc) ??
      (await window.showTextDocument(doc, {
        viewColumn: this.column,
        preserveFocus: true,
        preview: false,
      }));
    if (this.page.isClosed) return;
    const place = this.doc.positionAt(offset);
    target.selection = new Selection(place, place);
    target.revealRange(
      new Range(place, place),
      TextEditorRevealType.InCenterIfOutsideViewport,
    );
  }

  // One change at a time, in the order that the page sent them.
  private queue(change: Record<string, unknown>) {
    if (this.changing >= mostChanges) return this.refuse(change.id, "moved_on");
    this.changing++;
    // One that goes wrong does not stop the ones after it.
    this.changes = this.changes
      .then(() => this.take(change))
      .catch((error: unknown) => {
        noteMistake("live dashboard", error);
        this.refuse(change.id, "locked");
        this.updateSoon();
      })
      .finally(() => this.changing--);
  }

  private async take({ id, version: from, config }: Record<string, unknown>) {
    // VS Code only takes an edit for the text it was made for. Typing on
    // while it goes in means planning it once more.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.page.isClosed) return;
      const doc = this.doc;
      const before = doc.getText();
      let edits;
      try {
        edits = this.versions.change(from, config, before);
      } catch (error) {
        return this.refuse(
          id,
          error instanceof Refusal ? error.reason : "unsafe",
        );
      }

      const after = applyEdits(before, edits);
      const edit = new WorkspaceEdit();
      for (const change of edits)
        edit.replace(doc.uri, rangeOf(doc, change), change.text);
      if (before !== after && !(await workspace.applyEdit(edit))) {
        if (this.doc.getText() === before) return this.refuse(id, "locked");
        continue;
      }

      this.versions.changed(from, before, edits, this.doc.getText());
      return this.accept(id, config);
    }
    this.refuse(id, "moved_on");
  }

  private accept(change: unknown, config: unknown) {
    clearTimeout(this.sending);
    let version: Version;
    try {
      version = this.versions.add(this.doc.getText(), this.trusted());
    } catch {
      // Typed on already, and halfway something.
      this.answer(change, { ok: true, same: false });
      this.update();
      return;
    }
    const isSame = same(version.shown.root.value, config);
    this.answer(change, { ok: true, version: version.number, same: isSame });
    if (!isSame) void this.sendDraft({ ...version, repeats: false });
    this.mistake = false;
    this.point();
  }

  private refuse(change: unknown, reason: Reason) {
    this.answer(change, { ok: false, reason });
  }

  private answer(change: unknown, fields: Record<string, unknown>) {
    void this.page.send({ answer: { id: change, ...fields } });
  }
}
