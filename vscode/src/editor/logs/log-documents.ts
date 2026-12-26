import { type Disposable, EventEmitter, Uri, window, workspace } from "vscode";

import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import { tellAway } from "../away-notice.ts";
import type { DiagnosticsView } from "../diagnostics/diagnostics-view.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { type HomeLog, type LogText, readLog } from "./home-logs.ts";
import { goTo, lineOfStart, textApplied } from "./log-place.ts";
import { redactLog } from "./log-redaction.ts";

const scheme = "spook-log";

type OpenLog = {
  log: HomeLog;
  uri: Uri;
  text: string;
  hasEarlier: boolean;
  // With the earlier lines the person asked for. A refresh keeps them.
  earlier: boolean;
  // What is on its way. One at a time, and `done` is true when the text came.
  reading?: { earlier: boolean; done: Promise<boolean> };
};

function addressOf(name: string) {
  return Uri.from({
    scheme,
    authority: crypto.randomUUID(),
    path: "/" + name.replace(/[\\/:]+/g, " ") + ".log",
  });
}

function textOf({ text, hasEarlier }: LogText) {
  const clean = redactLog(text);
  if (hasEarlier) return t("[Earlier lines are not shown]") + "\n" + clean;
  return clean || t("[This log is empty]");
}

// The logs that are open, each in a read-only tab. They are kept nowhere else,
// and only for as long as their tab is there.
export class LogDocuments implements Disposable {
  private readonly view: DiagnosticsView;
  private readonly open = new Map<string, OpenLog>();
  private readonly changed = new EventEmitter<Uri>();
  private readonly registered: Disposable[];

  constructor(view: DiagnosticsView) {
    this.view = view;
    this.registered = [
      this.changed,
      workspace.registerTextDocumentContentProvider(scheme, {
        onDidChange: this.changed.event,
        // VS Code brings a tab back after a restart, and the log is gone then.
        provideTextDocumentContent: (uri) =>
          this.open.get(uri.toString())?.text ??
          t("[Open this log again with “Spook: Open Log…”]"),
      }),
      workspace.onDidCloseTextDocument((doc) => {
        // Changing the language of a tab closes and opens the same document.
        if (doc.uri.scheme === scheme && doc.isClosed)
          this.forget(doc.uri.toString());
      }),
    ];
  }

  // Shows the end of a log. One that is open already is read again.
  async show(log: HomeLog) {
    const known = [...this.open.values()].find(
      ({ log: { source } }) => source === log.source,
    );
    const open = known ?? {
      log,
      uri: addressOf(log.name),
      text: "",
      hasEarlier: false,
      earlier: false,
    };
    const key = open.uri.toString();
    this.open.set(key, open);

    if (await this.read(open)) await this.showTab(open);
    else if (!open.text) this.forget(key);
  }

  // False for a tab from before a restart, or of another home.
  refresh(uri: Uri) {
    const open = this.open.get(uri.toString());
    if (open) void this.read(open);
    return !!open;
  }

  loadEarlier(uri: Uri) {
    const open = this.open.get(uri.toString());
    return open && this.read(open, true);
  }

  // Nothing of a home stays on screen after the person leaves it.
  clear() {
    const shown = [...this.open.values()];
    this.open.clear();
    this.offerEarlier();
    for (const { uri } of shown) this.changed.fire(uri);
  }

  dispose() {
    for (const item of this.registered) item.dispose();
    this.open.clear();
  }

  private has(open: OpenLog) {
    return this.open.get(open.uri.toString()) === open;
  }

  private documentOf(open: OpenLog) {
    const key = open.uri.toString();
    return workspace.textDocuments.find(({ uri }) => uri.toString() === key);
  }

  private async showTab(open: OpenLog) {
    try {
      const editor = await window.showTextDocument(open.uri, {
        preview: false,
      });
      goTo(editor);
    } catch (error) {
      // Without a tab, nothing says when the text can go.
      if (!this.documentOf(open)) this.forget(open.uri.toString());
      throw error;
    } finally {
      // The person left the home while VS Code made the tab, and that is too
      // early for a tab to hear that its text is gone.
      if (!this.has(open)) this.changed.fire(open.uri);
    }
  }

  // One at a time for a tab. Whoever asks for what is on its way waits for it.
  private read(open: OpenLog, earlier = open.earlier) {
    const running = open.reading;
    if (running && (running.earlier || !earlier)) return running.done;

    const ask = () => this.ask(open, earlier);
    const reading = { earlier, done: running ? running.done.then(ask) : ask() };
    open.reading = reading;
    return reading.done.finally(() => {
      if (open.reading === reading) open.reading = undefined;
    });
  }

  // True when the text is there. It says itself why it is not.
  private async ask(open: OpenLog, earlier: boolean) {
    const { remote, away } = this.view;
    if (away) void tellAway(away);
    if (away || !remote || !this.has(open)) return false;

    try {
      const answer = await takingItsTime(
        readLog(remote, open.log.source, earlier),
      );
      if (this.has(open)) await this.put(open, earlier, answer);
    } catch (error) {
      if (this.has(open)) showFailure(error, t("Could not open this log."));
      return false;
    }
    return this.has(open);
  }

  private async put(open: OpenLog, earlier: boolean, answer: LogText) {
    const older = open.text;
    const isMore = earlier && !open.earlier;
    open.text = textOf(answer);
    open.hasEarlier = answer.hasEarlier;
    open.earlier = earlier;
    this.offerEarlier();

    const doc = this.documentOf(open);
    if (!doc) return;
    if (open.text !== older) {
      const applied = textApplied(doc);
      this.changed.fire(open.uri);
      await applied;
    }

    // Somebody who asked for the earlier lines reads on from where the log
    // started. After a refresh, it is about what is new.
    const line = isMore ? lineOfStart(older, open.text) : undefined;
    for (const editor of window.visibleTextEditors)
      if (editor.document === doc) goTo(editor, line);
  }

  private forget(key: string) {
    if (this.open.delete(key)) this.offerEarlier();
  }

  // Which tabs have a button for the earlier lines.
  private offerEarlier() {
    const offered = [...this.open.values()]
      .filter(({ hasEarlier, earlier }) => hasEarlier && !earlier)
      .map(({ uri }) => uri.toString());
    void setContext("spook.logsWithEarlier", offered);
  }
}
