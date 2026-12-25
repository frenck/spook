import {
  Range,
  Selection,
  TabInputText,
  TabInputTextDiff,
  TextEditorRevealType,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
  type TextEditor,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { same } from "./plan.ts";
import { Refusal, type Reason } from "./refusal.ts";
import { pathAt, readShown, type Trusted } from "./shown.ts";
import { applyEdits } from "./text-change.ts";
import { difference } from "./typed.ts";
import { draftVersions, type Version } from "./versions.ts";

// Home Assistant closes a connection that sends more than 4 MiB at once.
const largest = 3_500_000;

export const isTooLarge = (config: unknown) =>
  new TextEncoder().encode(JSON.stringify(config)).length > largest;

// Nobody does more than this before the first one is in the YAML.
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

// Why the page has nothing more to show. It has the words for it.
export type End = "closed" | "home" | "unsupported";

// Signing in can take a while. A page that reloads is back in seconds.
const opening = 10 * 60_000;
const reloading = 60_000;

type Options = {
  id: string;
  editor: TextEditor;
  // What runs in the home already.
  trusted: () => Trusted;
  ended: (why?: End) => void;
};

// One draft and the page that shows it. The page draws and VS Code writes:
// the only thing that comes back is a change for the YAML.
export function previewSession({ id, editor, trusted, ended }: Options) {
  let doc = editor.document;
  const uri = doc.uri.toString();
  const versions = draftVersions(isFile(doc));
  let column = editor.viewColumn;
  let cursor = doc.offsetAt(editor.selection.active);
  // Somebody put the cursor there, in place of a change that moved it along.
  let moved = true;
  let pointed = "";

  let remote: Remote | undefined;
  let unsubscribe: (() => void) | undefined;
  let there = false;
  let over = false;
  let mistake = false;
  let allowed = false;
  let saidLarge = false;
  let asked = false;
  // How long the page took to draw the last one.
  let drawing = 0;

  let sending: ReturnType<typeof setTimeout> | undefined;
  let pointing: ReturnType<typeof setTimeout> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let changes = Promise.resolve();
  let changing = 0;

  async function send(message: Record<string, unknown>) {
    if (!there || !remote) return;
    try {
      await remote.client.request("spook/editor/preview_send", {
        session: id,
        side: "editor",
        message,
      });
    } catch {
      // The page left just now. It gets everything again once it is back.
    }
  }

  function sendDraft(version: Version) {
    const { number, shown, repeats } = version;
    if (isTooLarge(shown.root.value)) {
      sayTooLarge();
      return send({ note: "large" });
    }
    if (shown.hidden) void ask();
    return send({
      draft: {
        version: number,
        held: shown.held,
        ...(!repeats && { config: shown.root.value }),
        // Where the page can load from, once something new in the draft can
        // put an address together that is not to be seen in the YAML.
        ...(shown.unsure && { origins: trusted().origins }),
        ...(allowed && { allowed }),
      },
    });
  }

  function sayTooLarge() {
    if (saidLarge) return;
    saidLarge = true;
    void window.showWarningMessage(
      t(
        "The dashboard became too large to send to Home Assistant. The preview keeps the last version that fits.",
      ),
    );
  }

  // A card that waits says so itself. A background has no place to do that.
  async function ask() {
    if (asked) return;
    asked = true;
    const show = t("Show it");
    const answer = await window.showInformationMessage(
      t(
        "Something new in this dashboard loads from another address, or is code. The preview leaves it out. Show it, and everything you type after this?",
      ),
      show,
    );
    if (answer === show && !over) showAll();
  }

  function showAll() {
    allowed = true;
    versions.allow();
    update(true);
  }

  function update(again = false) {
    clearTimeout(sending);
    if (!there || over) return;
    const text = doc.getText();
    const known = versions.latest;
    let version: Version;
    if (known?.text === text && !again) version = known;
    else
      try {
        version = versions.add(text, trusted());
        if (again) version.repeats = false;
      } catch {
        // The page keeps the last version that worked, and says so. One that
        // is just open has not seen that one yet.
        if (again && known) void sendDraft({ ...known, repeats: false });
        mistake = true;
        void send({ note: "mistake" });
        return;
      }
    if (version !== known || mistake) {
      mistake = false;
      void sendDraft(version);
    }
    point();
  }

  // Quick, but not on every letter. A page that needs longer gets less.
  function updateSoon() {
    clearTimeout(sending);
    const wait = Math.min(2000, Math.max(300, 2 * drawing));
    sending = setTimeout(() => update(), wait);
  }

  function point() {
    clearTimeout(pointing);
    const version = versions.latest;
    // The next version points for itself.
    if (!version || version.text !== doc.getText()) return;
    const path = versions.pathAt(version, cursor);
    const next = JSON.stringify([version.number, path]);
    if (next === pointed && !moved) return;
    pointed = next;
    void send({ point: { version: version.number, path, moved } });
    moved = false;
  }

  // Shows the YAML of a card that somebody selected on the page.
  async function reveal(from: unknown, path: unknown) {
    if (!Array.isArray(path)) return;
    const offset = versions.placeOf(from, path);
    if (offset === undefined) return;
    const target =
      window.visibleTextEditors.find((open) => open.document === doc) ??
      (await window.showTextDocument(doc, {
        viewColumn: column,
        preserveFocus: true,
        preview: false,
      }));
    if (over) return;
    const place = doc.positionAt(offset);
    target.selection = new Selection(place, place);
    target.revealRange(
      new Range(place, place),
      TextEditorRevealType.InCenterIfOutsideViewport,
    );
  }

  const answer = (change: unknown, fields: Record<string, unknown>) =>
    void send({ answer: { id: change, ...fields } });
  const refuse = (change: unknown, reason: Reason) =>
    answer(change, { ok: false, reason });

  async function take(change: Record<string, unknown>) {
    const { id: number, version: from, config } = change;
    // VS Code only takes an edit for the text it was made for. Typing on
    // while it goes in means planning it once more.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (over) return;
      const before = doc.getText();
      let edits;
      try {
        edits = versions.change(from, config, before);
      } catch (error) {
        return refuse(
          number,
          error instanceof Refusal ? error.reason : "unsafe",
        );
      }

      const after = applyEdits(before, edits);
      const edit = new WorkspaceEdit();
      for (const { start, end, text } of edits)
        edit.replace(
          doc.uri,
          new Range(doc.positionAt(start), doc.positionAt(end)),
          text,
        );
      if (before !== after && !(await workspace.applyEdit(edit))) {
        if (doc.getText() === before) return refuse(number, "locked");
        continue;
      }

      versions.changed(from, before, edits, doc.getText());
      return accept(number, config);
    }
    refuse(number, "moved_on");
  }

  function accept(number: unknown, config: unknown) {
    clearTimeout(sending);
    let version: Version;
    try {
      version = versions.add(doc.getText(), trusted());
    } catch {
      // Typed on already, and halfway something.
      answer(number, { ok: true, same: false });
      update();
      return;
    }
    const isSame = same(version.shown.root.value, config);
    answer(number, { ok: true, version: version.number, same: isSame });
    if (!isSame) void sendDraft({ ...version, repeats: false });
    mistake = false;
    point();
  }

  function receive(message: unknown) {
    if (over || !mapping(message)) return;
    const { change, select, shown, missing, allow } = message;
    if (mapping(change)) {
      if (changing >= mostChanges) return refuse(change.id, "moved_on");
      changing++;
      // One that goes wrong does not stop the ones after it.
      changes = changes
        .then(() => take(change))
        .catch(() => {
          refuse(change.id, "locked");
          updateSoon();
        })
        .finally(() => changing--);
    } else if (mapping(select)) {
      void reveal(select.version, select.path);
    } else if (typeof shown === "number" && Number.isFinite(shown)) {
      drawing = shown;
    } else if (allow === true) {
      showAll();
    } else if (missing === true) {
      end("unsupported");
    }
  }

  // Nobody closes a page with a goodbye. When it stays away, it is gone.
  function waitFor(time: number) {
    clearTimeout(waiting);
    waiting = setTimeout(() => end(), time);
  }

  async function connect(next: Remote) {
    remote = next;
    there = false;
    unsubscribe = undefined;
    waitFor(opening);
    const stop = await next.client.subscribe(
      "spook/editor/inspect",
      { session: id, side: "editor", preview: true },
      (event) => {
        if (over || remote !== next || !mapping(event)) return;
        if ("message" in event) receive(event.message);
        else if (event.ready === true) {
          clearTimeout(waiting);
          there = true;
          moved = true;
          update(true);
        } else if (event.ready === false) {
          there = false;
          waitFor(reloading);
        } else if (event.not_loaded === true) {
          // Spook reloads in Home Assistant. It forgot about this preview.
          there = false;
          unsubscribe = undefined;
          retry(next);
        } else if (event.ended === true) {
          // Somebody lost the rights for this. The page knows.
          there = false;
          end();
        }
      },
    );
    if (over || remote !== next) stop();
    else unsubscribe = stop;
  }

  function retry(next: Remote) {
    // The clock can be the one of a newer connection by now.
    if (over || remote !== next) return;
    clearTimeout(waiting);
    waiting = setTimeout(() => {
      if (!over && remote === next) connect(next).catch(() => retry(next));
    }, 3000);
  }

  const isOurs = (other: TextDocument) => other.uri.toString() === uri;
  const listeners = [
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!isOurs(document) || !contentChanges.length) return;
      // Each one counts in the text before any of them. From the last one up,
      // that is the same as one after the other.
      const typed = contentChanges.map((change) => ({
        start: change.rangeOffset,
        end: change.rangeOffset + change.rangeLength,
        text: change.text,
      }));
      versions.typed(typed.sort((one, other) => other.start - one.start));
      updateSoon();
    }),
    window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
      if (!isOurs(textEditor.document)) return;
      column = textEditor.viewColumn;
      cursor = textEditor.document.offsetAt(textEditor.selection.active);
      // Without a kind, a change above it moved the cursor along.
      if (kind !== undefined) moved = true;
      clearTimeout(pointing);
      pointing = setTimeout(point, 120);
    }),
    // Changing the language of a file closes and opens it as well.
    workspace.onDidOpenTextDocument((opened) => {
      if (!isOurs(opened)) return;
      const [before, after] = [doc.getText(), opened.getText()];
      doc = opened;
      if (before === after) return;
      versions.typed([difference(before, after)]);
      updateSoon();
    }),
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      // A tab that goes to another group closes and opens.
      if (closed.length)
        setTimeout(() => {
          if (!isInTab(uri)) end("closed");
        }, 500);
    }),
  ];

  function end(why?: End) {
    if (over) return;
    const goodbye = why && send({ end: why });
    over = true;
    for (const timer of [sending, pointing, waiting]) clearTimeout(timer);
    for (const listener of listeners) listener.dispose();
    const stop = unsubscribe;
    // The page hears why first, and only then that nobody is there.
    void Promise.resolve(goodbye).then(() => stop?.());
    ended(why);
  }

  // The view with the cursor in it, for the address of the page.
  function view() {
    try {
      const text = doc.getText();
      const { root } = readShown(text, { file: isFile(doc) });
      const [list, index] = pathAt(text, root, cursor);
      return list === "views" ? index : 0;
    } catch {
      return 0;
    }
  }

  return {
    uri,
    view,
    connect,
    end,
    get home() {
      return remote?.home;
    },
    changeHome(next: Remote | undefined, home: string | undefined) {
      if (next === remote) return;
      if (home !== remote?.home) return end("home");
      // A connection that dropped leaves the page as it is.
      if (next) connect(next).catch(() => retry(next));
      else there = false;
    },
  };
}
