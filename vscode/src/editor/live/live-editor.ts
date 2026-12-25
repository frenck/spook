import {
  commands,
  type ExtensionContext,
  type TextDocument,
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

export function registerLiveEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve: Parameters<typeof registerLinkedLive>[2],
  ends: LineEnds,
) {
  const painter = livePainter(context, ends);

  type View = {
    live: LiveDraft;
    timer?: ReturnType<typeof setTimeout>;
    // It brings its own home, so no connection comes, goes or changes for it.
    practice?: boolean;
    // Until then it was drawn a moment ago, and an answer can wait its turn.
    settling?: ReturnType<typeof setTimeout>;
    behind?: boolean;
  };
  const views = new Map<TextDocument, View>();
  let remote: Remote | undefined;
  // The home whose connection dropped, and the readings from that moment.
  let away: { home: string; values: Entity[] } | undefined;
  const paintAll = () => {
    for (const doc of views.keys()) paint(doc);
  };
  const paintViews = (practice: boolean) => {
    for (const [doc] of viewsOf(practice)) paint(doc);
  };
  const readings = conditionFeed(() => paintViews(false));
  const practiceReadings = conditionFeed(() => paintViews(true));

  // One sensor can change the answer of a lot of conditions, and each of those
  // comes by itself. The first is drawn at once, the others together.
  function paintSoon(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    if (view.settling) {
      view.behind = true;
      return;
    }
    view.behind = false;
    paint(doc);
    view.settling = setTimeout(() => {
      view.settling = undefined;
      if (view.behind) paintSoon(doc);
    }, 100);
  }

  function watch(
    doc: TextDocument,
    client: ConstructorParameters<typeof LiveDraft>[0],
  ) {
    return new LiveDraft(
      client,
      () => paint(doc),
      () => paintSoon(doc),
    );
  }

  function viewsOf(practice: boolean) {
    return Array.from(views).filter(([, view]) => !!view.practice === practice);
  }

  function conditionsOf(practice: boolean) {
    return viewsOf(practice).flatMap(([, { live }]) =>
      live.connected
        ? live.indicators.flatMap((item) => item.condition ?? [])
        : [],
    );
  }

  function followConditions() {
    readings.follow(remote?.client, conditionsOf(false));
  }
  function update(doc: TextDocument, { live, practice }: View) {
    live.update(doc.getText());
    if (practice)
      practiceReadings.follow(practiceRemote.client, conditionsOf(true));
    else followConditions();
  }

  const feedback = () =>
    liveFeedback(workspace.getConfiguration("spook.live").get("feedback"));

  // What the condition looked at, now or when the connection dropped.
  function evidence({ condition, earlier }: LineMark, view?: View) {
    if (view?.practice)
      return conditionValues(condition, practiceReadings.values());
    const values = earlier ? away?.values : readings.values();
    return conditionValues(condition, values ?? []);
  }

  function source({ earlier }: LineMark, view?: View) {
    if (view?.practice) return practiceSource();
    return earlier ? t("No connection since {0}.", earlier) : verdictSource();
  }

  const isLocal = (doc: TextDocument) =>
    doc.isDirty || !!lookup(doc.uri)?.snapshot;

  function aboutOf(doc: TextDocument, view?: View): About {
    return {
      local: isLocal(doc),
      practice: view?.practice,
      evidence: (mark) => evidence(mark, view),
      source: (mark) => source(mark, view),
    };
  }

  function marksFor(doc: TextDocument, view: View | undefined) {
    const practice = view?.practice;
    return view
      ? // What a practice home cannot decide gets no mark. It has nothing to
        // connect to or to wait for either.
        liveMarks(
          view.live.indicators.filter((item) => !practice || !item.pending),
          {
            feedback: practice ? "results" : feedback(),
            practice,
            local: isLocal(doc),
            file: doc.uri.scheme !== "spook",
            reduceMotion: workspace
              .getConfiguration("workbench")
              .get("reduceMotion"),
            highContrast: highContrast(),
          },
        )
      : { lines: [], templates: [] };
  }

  function paint(doc: TextDocument) {
    const view = views.get(doc);
    painter.paint(doc, marksFor(doc, view), aboutOf(doc, view));
  }

  async function showChecks() {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const view = views.get(doc);
    if (!view) {
      void window.showInformationMessage(
        t("Live checks aren’t ready for this document."),
      );
      return;
    }
    await pickCheck(
      editor,
      marksFor(doc, view).lines,
      aboutOf(doc, view),
      () => views.get(doc) === view,
    );
  }

  function detach(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    clearTimeout(view.timer);
    clearTimeout(view.settling);
    view.live.dispose();
    views.delete(doc);
    paint(doc);
  }

  function remove(doc: TextDocument) {
    if (!views.has(doc)) return;
    detach(doc);
    followConditions();
  }

  const files = registerLinkedLive(
    context,
    () => remote,
    resolve,
    (doc, section) => {
      if (!remote) return;
      const view: View = views.get(doc) ?? {
        live: watch(doc, remote.client),
      };
      views.set(doc, view);
      view.live.updateLinked(section);
      // Only now it is sure that the file still belongs to this home.
      view.live.resume(remote.client);
      followConditions();
    },
    remove,
  );

  // Somebody asked for this one, so it also works with live checks off. They
  // never leave this computer.
  function practise(doc: TextDocument) {
    if (views.has(doc)) return paint(doc);
    const live = watch(doc, practiceRemote.client);
    const view: View = { live, practice: true };
    views.set(doc, view);
    update(doc, view);
  }

  function sync() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of views.keys()) if (!visible.has(doc)) detach(doc);
    for (const doc of visible)
      if (doc.uri.scheme === practiceScheme) practise(doc);

    // Off means no subscriptions at all, not just hidden marks.
    const off = feedback() === "off";
    if (away && !remote && !off) {
      paintAll();
      return;
    }
    if (!remote || off) {
      for (const [doc] of viewsOf(false)) detach(doc);
      files.stop();
      followConditions();
      return;
    }
    files.autoStart();
    for (const doc of visible) {
      if (doc.uri.scheme !== "spook") {
        if (views.has(doc)) paint(doc);
        continue;
      }
      const draft = lookup(doc.uri);
      if (!draft || draft.kind === "dashboard" || draft.home !== remote.home) {
        detach(doc);
        continue;
      }
      if (views.has(doc)) {
        paint(doc);
        continue;
      }
      const live = watch(doc, remote.client);
      views.set(doc, { live });
      live.update(doc.getText());
    }
    followConditions();
  }

  // The connection dropped by itself. What was known stays in place, and no
  // longer claims to be about now.
  function lose() {
    if (!remote) return;
    // A second drop can come before the first new reading.
    const values = readings.values();
    away = {
      home: remote.home,
      values: values.length ? values : (away?.values ?? []),
    };
    const now = new Date();
    for (const [, view] of viewsOf(false)) {
      clearTimeout(view.timer);
      view.timer = undefined;
      view.live.lose(now);
    }
    files.lose();
    remote = undefined;
    readings.follow(undefined, []);
    sync();
  }

  // Back at the same home: every mark waits in place for its own new answer.
  // A file waits until it is sure that it still belongs to this home.
  function resume(next: Remote) {
    remote = next;
    for (const [doc, { live }] of viewsOf(false)) {
      if (doc.uri.scheme !== "spook") continue;
      // First what the text says now, so nothing is asked for what is gone.
      live.update(doc.getText());
      live.resume(next.client);
    }
    sync();
  }

  // What was refused can have been too early.
  function homeStarted() {
    for (const [, { live }] of viewsOf(false)) live.retry();
    followConditions();
  }

  function changeHome(next?: Remote, lost = false) {
    if (!next && lost) return lose();
    if (next && next.home === (remote?.home ?? away?.home)) {
      lose();
      return resume(next);
    }

    for (const [doc] of viewsOf(false)) detach(doc);
    files.stop();
    away = undefined;
    readings.follow(undefined, []);
    remote = next;
    sync();
  }

  context.subscriptions.push(
    commands.registerCommand("spook.showLiveChecks", showChecks),
    window.onDidChangeVisibleTextEditors(sync),
    workspace.onDidCloseTextDocument(remove),
    // Changing the language of a document closes and opens it. For a tab from
    // before a reload no connection comes along later to look again.
    workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme === practiceScheme) sync();
    }),
    window.onDidChangeActiveColorTheme(paintAll),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.live.feedback") ||
        event.affectsConfiguration("workbench.reduceMotion")
      )
        sync();
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (views.has(doc)) paint(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const view = views.get(document);
      if (!view || !contentChanges.length) return;
      view.live.move(document, contentChanges);
      paint(document);

      // The file checks follow their project, which hears of this edit too.
      const home = view.practice || (remote && document.uri.scheme === "spook");
      if (!home) return;
      clearTimeout(view.timer);
      view.timer = setTimeout(() => {
        view.timer = undefined;
        update(document, view);
      }, 250);
    }),
    {
      dispose() {
        changeHome();
        for (const doc of views.keys()) detach(doc);
      },
    },
    // After the last time that something is drawn.
    painter,
  );
  ends.onDidChange("live", (doc) => {
    if (views.has(doc)) paint(doc);
  });
  return {
    changeHome,
    homeStarted,
    paint,
    refreshFiles: files.refresh,
    stopFiles: files.stop,
  };
}
