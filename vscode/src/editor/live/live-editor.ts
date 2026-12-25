import {
  commands,
  type Disposable,
  type ExtensionContext,
  type TextDocument,
  type TextDocumentChangeEvent,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import type { Entity } from "../home/entities.ts";
import { practiceRemote, practiceScheme } from "../practice/hallway.ts";
import { pickCheck } from "./checks-picker.ts";
import { conditionFeed } from "./condition-feed.ts";
import { conditionValues } from "./condition-rule.ts";
import type { LineEnds } from "./line-ends.ts";
import { registerLinkedLive } from "./linked-live.ts";
import { LiveDraft } from "./live-draft.ts";
import { type LineMark, liveFeedback, liveMarks } from "./live-marks.ts";
import { type About, highContrast, livePainter } from "./live-paint.ts";

const verdictSource = () =>
  t("Evaluated by Home Assistant. No actions are run.");
const practiceSource = () =>
  t(
    "Practice home. Its sensors have fixed values. Nothing is switched or saved.",
  );

const feedback = () =>
  liveFeedback(workspace.getConfiguration("spook.live").get("feedback"));

type View = {
  live: LiveDraft;
  timer?: ReturnType<typeof setTimeout>;
  // It brings its own home, so no connection comes, goes or changes for it.
  practice?: boolean;
  // Until then it was drawn a moment ago, and an answer can wait its turn.
  settling?: ReturnType<typeof setTimeout>;
  behind?: boolean;
};

type ResolveFile = Parameters<typeof registerLinkedLive>[2];
type LinkedSection = Parameters<LiveDraft["updateLinked"]>[0];

// The live checks of every document in view, and the marks they draw.
class LiveChecks implements Disposable {
  private readonly views = new Map<TextDocument, View>();
  private readonly readings = conditionFeed(() => this.paintViews(false));
  private readonly practiceReadings = conditionFeed(() =>
    this.paintViews(true),
  );
  readonly files: ReturnType<typeof registerLinkedLive>;
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private readonly painter: ReturnType<typeof livePainter>;
  private remote?: Remote;
  // The home whose connection dropped, and the readings from that moment.
  private away?: { home: string; values: Entity[] };

  constructor(
    context: ExtensionContext,
    lookup: (uri: Uri) => Draft | undefined,
    resolve: ResolveFile,
    painter: ReturnType<typeof livePainter>,
  ) {
    this.lookup = lookup;
    this.painter = painter;
    this.files = registerLinkedLive(
      context,
      () => this.remote,
      resolve,
      (doc, section) => this.checkSection(doc, section),
      (doc) => this.remove(doc),
    );
    context.subscriptions.push(
      commands.registerCommand("spook.showLiveChecks", () => this.showChecks()),
      window.onDidChangeVisibleTextEditors(() => this.sync()),
      workspace.onDidCloseTextDocument((doc) => this.remove(doc)),
      // Changing the language of a document closes and opens it. For a tab from
      // before a reload no connection comes along later to look again.
      workspace.onDidOpenTextDocument((doc) => {
        if (doc.uri.scheme === practiceScheme) this.sync();
      }),
      window.onDidChangeActiveColorTheme(() => this.paintAll()),
      workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration("spook.live.feedback") ||
          event.affectsConfiguration("workbench.reduceMotion")
        )
          this.sync();
      }),
      workspace.onDidSaveTextDocument((doc) => this.repaint(doc)),
      workspace.onDidChangeTextDocument((event) => this.edited(event)),
    );
  }

  dispose() {
    this.changeHome();
    for (const doc of this.views.keys()) this.detach(doc);
  }

  private paintAll() {
    for (const doc of this.views.keys()) this.paint(doc);
  }

  private paintViews(practice: boolean) {
    for (const [doc] of this.viewsOf(practice)) this.paint(doc);
  }

  // One sensor can change the answer of a lot of conditions, and each of those
  // comes by itself. The first is drawn at once, the others together.
  private paintSoon(doc: TextDocument) {
    const view = this.views.get(doc);
    if (!view) return;
    if (view.settling) {
      view.behind = true;
      return;
    }
    view.behind = false;
    this.paint(doc);
    view.settling = setTimeout(() => {
      view.settling = undefined;
      if (view.behind) this.paintSoon(doc);
    }, 100);
  }

  private watch(
    doc: TextDocument,
    client: ConstructorParameters<typeof LiveDraft>[0],
  ) {
    return new LiveDraft(
      client,
      () => this.paint(doc),
      () => this.paintSoon(doc),
    );
  }

  private viewsOf(practice: boolean) {
    return Array.from(this.views).filter(
      ([, view]) => !!view.practice === practice,
    );
  }

  private conditionsOf(practice: boolean) {
    return this.viewsOf(practice).flatMap(([, { live }]) =>
      live.connected
        ? live.indicators.flatMap((item) => item.condition ?? [])
        : [],
    );
  }

  private followConditions() {
    this.readings.follow(this.remote?.client, this.conditionsOf(false));
  }

  private update(doc: TextDocument, { live, practice }: View) {
    live.update(doc.getText());
    if (practice)
      this.practiceReadings.follow(
        practiceRemote.client,
        this.conditionsOf(true),
      );
    else this.followConditions();
  }

  // What the condition looked at, now or when the connection dropped.
  private evidence({ condition, earlier }: LineMark, view?: View) {
    if (view?.practice)
      return conditionValues(condition, this.practiceReadings.values());
    const values = earlier ? this.away?.values : this.readings.values();
    return conditionValues(condition, values ?? []);
  }

  private source({ earlier }: LineMark, view?: View) {
    if (view?.practice) return practiceSource();
    return earlier ? t("No connection since {0}.", earlier) : verdictSource();
  }

  private isLocal(doc: TextDocument) {
    return doc.isDirty || !!this.lookup(doc.uri)?.snapshot;
  }

  private aboutOf(doc: TextDocument, view?: View): About {
    return {
      local: this.isLocal(doc),
      practice: view?.practice,
      evidence: (mark) => this.evidence(mark, view),
      source: (mark) => this.source(mark, view),
    };
  }

  private marksFor(doc: TextDocument, view?: View) {
    if (!view) return { lines: [], templates: [] };

    const { live, practice } = view;
    return liveMarks(
      // What a practice home cannot decide gets no mark. It has nothing to
      // connect to or to wait for either.
      live.indicators.filter((item) => !practice || !item.pending),
      {
        feedback: practice ? "results" : feedback(),
        practice,
        local: this.isLocal(doc),
        file: doc.uri.scheme !== "spook",
        reduceMotion: workspace
          .getConfiguration("workbench")
          .get("reduceMotion"),
        highContrast: highContrast(),
      },
    );
  }

  paint(doc: TextDocument) {
    const view = this.views.get(doc);
    this.painter.paint(doc, this.marksFor(doc, view), this.aboutOf(doc, view));
  }

  // For a document that may have no checks at all.
  repaint(doc: TextDocument) {
    if (this.views.has(doc)) this.paint(doc);
  }

  private edited({ document, contentChanges }: TextDocumentChangeEvent) {
    const view = this.views.get(document);
    if (!view || !contentChanges.length) return;
    view.live.move(document, contentChanges);
    this.paint(document);

    // The file checks follow their project, which hears of this edit too.
    const home =
      view.practice || (this.remote && document.uri.scheme === "spook");
    if (!home) return;
    clearTimeout(view.timer);
    view.timer = setTimeout(() => {
      view.timer = undefined;
      this.update(document, view);
    }, 250);
  }

  private async showChecks() {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const view = this.views.get(doc);
    if (!view) {
      void window.showInformationMessage(
        t("Live checks aren’t ready for this document."),
      );
      return;
    }
    await pickCheck(
      editor,
      this.marksFor(doc, view).lines,
      this.aboutOf(doc, view),
      () => this.views.get(doc) === view,
    );
  }

  private detach(doc: TextDocument) {
    const view = this.views.get(doc);
    if (!view) return;
    clearTimeout(view.timer);
    clearTimeout(view.settling);
    view.live.dispose();
    this.views.delete(doc);
    this.paint(doc);
  }

  private remove(doc: TextDocument) {
    if (!this.views.has(doc)) return;
    this.detach(doc);
    this.followConditions();
  }

  private checkSection(doc: TextDocument, section: LinkedSection) {
    if (!this.remote) return;
    const view: View = this.views.get(doc) ?? {
      live: this.watch(doc, this.remote.client),
    };
    this.views.set(doc, view);
    view.live.updateLinked(section);
    // Only now it is sure that the file still belongs to this home.
    view.live.resume(this.remote.client);
    this.followConditions();
  }

  // Opening the practice home asks for these checks, so they also run with live
  // checks off. They never leave this computer.
  private practise(doc: TextDocument) {
    if (this.views.has(doc)) return this.paint(doc);
    const live = this.watch(doc, practiceRemote.client);
    const view: View = { live, practice: true };
    this.views.set(doc, view);
    this.update(doc, view);
  }

  private checkDraft(doc: TextDocument, remote: Remote) {
    const draft = this.lookup(doc.uri);
    if (!draft || draft.kind === "dashboard" || draft.home !== remote.home)
      return this.detach(doc);
    if (this.views.has(doc)) return this.paint(doc);

    const live = this.watch(doc, remote.client);
    this.views.set(doc, { live });
    live.update(doc.getText());
  }

  // Brings the checks in line with the open editors, the home and the settings.
  private sync() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of this.views.keys())
      if (!visible.has(doc)) this.detach(doc);
    for (const doc of visible)
      if (doc.uri.scheme === practiceScheme) this.practise(doc);

    // Off means no subscriptions at all, not just hidden marks.
    const off = feedback() === "off";
    if (this.away && !this.remote && !off) {
      this.paintAll();
      return;
    }
    if (!this.remote || off) {
      for (const [doc] of this.viewsOf(false)) this.detach(doc);
      this.files.stop();
      this.followConditions();
      return;
    }
    this.files.autoStart();
    for (const doc of visible) {
      if (doc.uri.scheme !== "spook") {
        this.repaint(doc);
        continue;
      }
      this.checkDraft(doc, this.remote);
    }
    this.followConditions();
  }

  // The connection dropped by itself. What was known stays in place, and no
  // longer claims to be about now.
  private lose() {
    if (!this.remote) return;
    // A second drop can come before the first new reading.
    const values = this.readings.values();
    this.away = {
      home: this.remote.home,
      values: values.length ? values : (this.away?.values ?? []),
    };
    const now = new Date();
    for (const [, view] of this.viewsOf(false)) {
      clearTimeout(view.timer);
      view.timer = undefined;
      view.live.lose(now);
    }
    this.files.lose();
    this.remote = undefined;
    this.readings.follow(undefined, []);
    this.sync();
  }

  // Back at the same home: every mark waits in place for its own new answer.
  // A file waits until it is sure that it still belongs to this home.
  private resume(next: Remote) {
    this.remote = next;
    for (const [doc, { live }] of this.viewsOf(false)) {
      if (doc.uri.scheme !== "spook") continue;
      // First what the text says now, so nothing is asked for what is gone.
      live.update(doc.getText());
      live.resume(next.client);
    }
    this.sync();
  }

  // What Home Assistant refused while it started, it can take now.
  homeStarted() {
    for (const [, { live }] of this.viewsOf(false)) live.retry();
    this.followConditions();
  }

  changeHome(next?: Remote, lost = false) {
    if (!next && lost) return this.lose();
    if (next && next.home === (this.remote?.home ?? this.away?.home)) {
      this.lose();
      return this.resume(next);
    }

    for (const [doc] of this.viewsOf(false)) this.detach(doc);
    this.files.stop();
    this.away = undefined;
    this.readings.follow(undefined, []);
    this.remote = next;
    this.sync();
  }
}

export function registerLiveEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve: ResolveFile,
  ends: LineEnds,
) {
  const painter = livePainter(context, ends);
  const checks = new LiveChecks(context, lookup, resolve, painter);
  // The painter goes last: the checks still draw when they go.
  context.subscriptions.push(checks, painter);
  ends.onDidChange("live", (doc) => checks.repaint(doc));

  return {
    changeHome: (next?: Remote, lost?: boolean) =>
      checks.changeHome(next, lost),
    homeStarted: () => checks.homeStarted(),
    paint: (doc: TextDocument) => checks.paint(doc),
    refreshFiles: checks.files.refresh,
    stopFiles: checks.files.stop,
  };
}
