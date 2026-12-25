import {
  EventEmitter,
  type TextDocument,
  type TextDocumentChangeEvent,
  type Uri,
  window,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import type { CountRequest } from "./count.ts";
import { countUsers, findingsOf, keptFindings } from "./gather.ts";
import { mayHaveUsers, type Page, type pages } from "./pages.ts";
import type { Subject } from "./subjects.ts";
import { misfitProblems, movedLine, sameView, type View } from "./view.ts";

// The lines and problems in the documents that are open, and when to count
// again.
export class OpenPages {
  private readonly pageOf: ReturnType<typeof pages>["get"];
  private readonly sources: Parameters<typeof countUsers>[3];
  private readonly away: () => Away | undefined;

  private readonly views = new Map<string, View[]>();
  private readonly running = new Map<string, object>();
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly problems = calmProblems("spook.usedBy");
  private readonly changed = new EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(
    pageOf: ReturnType<typeof pages>["get"],
    sources: Parameters<typeof countUsers>[3],
    away: () => Away | undefined,
  ) {
    this.pageOf = pageOf;
    this.sources = sources;
    this.away = away;
  }

  viewsOf(uri: Uri) {
    return this.views.get(uri.toString()) ?? [];
  }

  // The line is asked for before the first count has started.
  startOnce(doc: TextDocument) {
    const key = doc.uri.toString();
    if (!this.views.has(key) && !this.running.has(key)) this.schedule(doc, 0);
  }

  // Only what is on the screen is worth counting. The rest follows as soon as
  // it gets there.
  checkVisible(wait: number) {
    for (const doc of new Set(
      window.visibleTextEditors.map(({ document }) => document),
    ))
      this.schedule(doc, wait);
  }

  move({ document, contentChanges }: TextDocumentChangeEvent) {
    for (const view of this.viewsOf(document.uri))
      view.line = movedLine(view.line, contentChanges);
  }

  close(uri: Uri) {
    const key = uri.toString();
    this.stopWaiting(key);
    this.running.delete(key);
    this.views.delete(key);
  }

  clear() {
    this.views.clear();
    this.problems.clear();
    this.changed.fire();
  }

  dispose() {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.changed.dispose();
    this.problems.dispose();
  }

  async check(doc: TextDocument, exact?: string) {
    const key = doc.uri.toString();
    this.stopWaiting(key);
    const turn = {};
    this.running.set(key, turn);
    const { version } = doc;
    const valid = () =>
      this.running.get(key) === turn &&
      !doc.isClosed &&
      doc.version === version;

    try {
      const page = await this.pageOf(doc);
      if (!valid() || page === "later") return;
      if (!page) return this.forget(doc.uri);
      if (!page.current()) return;

      const { subjects } = page;
      const line = ({ at }: Subject) => doc.positionAt(at).line;
      // The line is there at once, so nothing moves when the answer comes.
      if (!this.views.has(key))
        this.show(
          key,
          subjects.map((subject) => ({
            subject,
            line: line(subject),
            findings: [],
            unchecked: [],
          })),
        );

      const views: View[] = [];
      for (const subject of subjects) {
        const before = this.views
          .get(key)
          ?.find((view) => view.subject.id === subject.id);
        const view = await this.count(page, subject, before, {
          many: subjects.length > 1,
          exact: exact === subject.id,
        });
        if (!valid() || !page.current()) return;
        views.push({ ...view, line: line(subject) });
      }
      this.problems.set(doc.uri, misfitProblems(doc, page, views));
      this.show(key, views);
    } finally {
      if (this.running.get(key) === turn) this.running.delete(key);
    }
  }

  private async count(
    page: Page,
    subject: Subject,
    before: View | undefined,
    request: CountRequest,
  ): Promise<Omit<View, "line">> {
    const old = page.before?.find(({ id }) => id === subject.id);
    // The files of a home that dropped can be out of reach. That takes nothing
    // away from the count.
    const held = this.away() && !page.folders && before?.counted;
    const counted =
      held ||
      (await countUsers(page, subject, request, this.sources)) ||
      before?.counted;
    const { kind, id, name, contract } = subject;
    const about = { subject: { kind, id, name }, counted };
    const users = counted?.users ?? [];
    // Halfway a word it is unknown what the subject asks for, so the last
    // answer stays.
    if (!contract && old?.contract && before)
      return { ...about, ...keptFindings(before, users) };
    return { ...about, ...findingsOf(old?.contract, contract, users) };
  }

  private schedule(doc: TextDocument, wait: number) {
    if (doc.isClosed || !mayHaveUsers(doc)) return;
    const key = doc.uri.toString();
    clearTimeout(this.waiting.get(key));
    this.waiting.set(
      key,
      setTimeout(() => {
        // Something that cannot be read now leaves the line as it was.
        this.check(doc).catch(() => undefined);
      }, wait),
    );
  }

  private stopWaiting(key: string) {
    clearTimeout(this.waiting.get(key));
    this.waiting.delete(key);
  }

  private show(key: string, views: View[]) {
    const same = sameView(this.views.get(key), views);
    this.views.set(key, views);
    if (!same) this.changed.fire();
  }

  private forget(uri: Uri) {
    this.problems.delete(uri);
    if (this.views.delete(uri.toString())) this.changed.fire();
  }
}
