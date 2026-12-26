import {
  commands,
  type CommentController,
  CommentMode,
  comments,
  type CommentThread,
  CommentThreadCollapsibleState,
  CommentThreadState,
  type Disposable,
  type Range,
  TabInputText,
  TabInputTextDiff,
  type Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Inventory } from "../targets/target-health.ts";
import { reportError } from "../workspace/document-commands.ts";
import {
  type KnownHome,
  needsHome,
  summaryOf,
  type SummaryText,
} from "./lines.ts";
import { readVersion, type Shape, type Version } from "./version.ts";

// How long to wait after the last key.
const quiet = 500;

// A difference that opens with its summary moves nothing. But a home that is
// slow is no reason to keep the person waiting.
const patience = 1000;

export type Texts = {
  before: string;
  after: string;
  shape: Shape;
  // The home the document belongs to, while it is connected.
  home: () => HomeData | undefined;
  // Asks what the new version would do now, compared to the saved one.
  tryNow?: () => Promise<void>;
};

type Pair = { original: Uri; modified: Uri };

type Summary = Omit<Texts, "before" | "after"> & {
  before: string;
  was?: Version;
  after: string;
  told?: SummaryText;
  // One of the two has a mistake in its YAML. What is told is from before that.
  broken?: boolean;
  // What the home had the last time it was asked.
  heard?: { inventory: Inventory; since: number };
  turn: number;
};

type SummaryThread = Summary &
  Pair & { thread?: CommentThread; timer?: ReturnType<typeof setTimeout> };

const sameText = (a: string, b: string) =>
  a.replaceAll("\r\n", "\n") === b.replaceAll("\r\n", "\n");

const sameUri = (a: Uri, b: Uri) => a.toString() === b.toString();

// VS Code has no place above a difference. What comes closest is a comment on
// the whole file: it moves with nothing, a keyboard gets there, and it leaves
// with the difference. An empty comment keeps the Comments panel closed, so the
// lines are where the name of its author would be.
export function registerSummary() {
  const shown = new Set<SummaryThread>();
  let controller: CommentController | undefined;
  let visit = 0;

  async function askHome(summary: Summary): Promise<KnownHome> {
    const { heard } = summary;
    const home = summary.home();
    if (!home) return heard ? { ...heard } : { why: "disconnected" };

    const inventory = await home.inventory().catch(() => undefined);
    // The home can be gone before it answers.
    if (inventory && summary.home() === home) {
      summary.heard = { inventory, since: Date.now() };
      return { inventory };
    }
    return summary.heard
      ? { ...summary.heard }
      : { why: summary.home() ? "unreadable" : "disconnected" };
  }

  // Only the last question counts. The others are about older text.
  async function work(summary: Summary) {
    const turn = ++summary.turn;
    const { before, after, shape } = summary;
    if (sameText(before, after)) {
      summary.told = { lines: [t("Nothing changed")] };
      summary.broken = false;
      return true;
    }

    const was = (summary.was ??= readVersion(before, shape));
    const is = readVersion(after, shape);
    if (!was || !is) return (summary.broken = true);

    const home = needsHome(was, is) ? await askHome(summary) : undefined;
    if (turn !== summary.turn) return false;
    summary.told = summaryOf(was, is, home);
    summary.broken = false;
    return true;
  }

  const isPair = (input: unknown, { original, modified }: Pair) =>
    input instanceof TabInputTextDiff &&
    sameUri(input.original, original) &&
    sameUri(input.modified, modified);

  const inFront = () =>
    window.tabGroups.all.map(({ activeTab }) => activeTab?.input);

  // A comment is on a document, not on a difference. When the draft is on the
  // screen in another place too, that one has to stay as it is.
  function sideOf(pair: Pair) {
    const elsewhere = inFront().some(
      (input) =>
        !isPair(input, pair) &&
        ((input instanceof TabInputText && sameUri(input.uri, pair.modified)) ||
          (input instanceof TabInputTextDiff &&
            (sameUri(input.modified, pair.modified) ||
              sameUri(input.original, pair.modified)))),
    );
    return elsewhere ? pair.original : pair.modified;
  }

  function hide(one: SummaryThread) {
    one.thread?.dispose();
    one.thread = undefined;
  }

  function threadOn(uri: Uri) {
    controller ??= comments.createCommentController(
      "spook-summary",
      t("Summary by Spook"),
    );
    // The type asks for a range. Without one, it is about the whole file.
    const thread = controller.createCommentThread(
      uri,
      undefined as unknown as Range,
      [],
    );
    thread.canReply = false;
    thread.state = CommentThreadState.Resolved;
    thread.collapsibleState = CommentThreadCollapsibleState.Expanded;
    return thread;
  }

  function draw(one: SummaryThread) {
    const { told, broken } = one;
    if (!(told || broken) || !inFront().some((input) => isPair(input, one)))
      return hide(one);

    const side = sideOf(one);
    if (one.thread && !sameUri(one.thread.uri, side)) hide(one);
    const thread = (one.thread ??= threadOn(side));

    const label =
      broken && told
        ? t("Summary by Spook, from before the mistake in the YAML")
        : t("Summary by Spook");
    if (thread.label !== label) thread.label = label;
    const name =
      told?.lines.join("\n") ??
      t("No summary: one of the two versions has a mistake in its YAML.");
    if (thread.comments[0]?.author.name !== name)
      thread.comments = [
        { author: { name }, body: "", mode: CommentMode.Preview },
      ];
    // A mistake cannot be tried, and without the button its label fits.
    const context =
      one.tryNow && !broken && !sameText(one.before, one.after)
        ? "canTry"
        : undefined;
    if (thread.contextValue !== context) thread.contextValue = context;
  }

  async function refresh(one: SummaryThread) {
    if ((await work(one)) && shown.has(one)) draw(one);
  }

  function forget(one: SummaryThread) {
    clearTimeout(one.timer);
    shown.delete(one);
    hide(one);
  }

  function redraw() {
    for (const one of shown)
      if (!inFront().some((input) => isPair(input, one))) hide(one);
    for (const one of shown) draw(one);
  }

  const listeners: Disposable[] = [
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      const open = window.tabGroups.all.flatMap(({ tabs }) => tabs);
      for (const one of shown)
        if (
          closed.some(({ input }) => isPair(input, one)) &&
          !open.some(({ input }) => isPair(input, one))
        )
          forget(one);
      redraw();
    }),
    window.tabGroups.onDidChangeTabGroups(redraw),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      for (const one of shown) {
        if (!sameUri(document.uri, one.modified)) continue;
        clearTimeout(one.timer);
        one.timer = setTimeout(() => {
          one.after = document.getText();
          void refresh(one);
        }, quiet);
      }
    }),
    commands.registerCommand(
      "spook.trySummary",
      async (thread?: CommentThread) => {
        const one = [...shown].find((one) => one.thread === thread);
        try {
          if (thread) await one?.tryNow?.();
        } catch (error) {
          await reportError(error);
        }
      },
    ),
  ];

  return {
    // Works it out before the difference opens. What it gives back shows it.
    async prepare(texts: Texts) {
      const summary: Summary = { ...texts, turn: 0 };
      const started = visit;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const working = work(summary);
      await Promise.race([
        working,
        new Promise((resolve) => (timer = setTimeout(resolve, patience))),
      ]);
      clearTimeout(timer);

      return (original: Uri, modified: Uri) => {
        for (const other of shown)
          if (
            sameUri(other.original, original) &&
            sameUri(other.modified, modified)
          )
            forget(other);
        const one: SummaryThread = Object.assign(summary, {
          original,
          modified,
        });
        shown.add(one);

        // It takes a moment to open, and people type on.
        const doc = workspace.textDocuments.find(({ uri }) =>
          sameUri(uri, modified),
        );
        const typed = !!doc && !sameText(doc.getText(), one.after);
        if (typed) one.after = doc.getText();
        if (started !== visit) one.heard = one.told = undefined;
        redraw();
        if (typed || started !== visit) return void refresh(one);
        void working.then(() => shown.has(one) && draw(one));
      };
    },
    // The names of a home go with it. What the person wrote stays.
    changeHome(sameVisit: boolean) {
      if (!sameVisit) visit++;
      for (const one of shown) {
        if (!sameVisit) {
          one.heard = one.told = undefined;
          hide(one);
        }
        if (!sameVisit || (one.told?.waits && one.home())) void refresh(one);
      }
    },
    dispose() {
      for (const listener of listeners) listener.dispose();
      for (const one of shown) forget(one);
      controller?.dispose();
    },
  };
}

export type SummaryAbove = Pick<ReturnType<typeof registerSummary>, "prepare">;
