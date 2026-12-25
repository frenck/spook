import {
  type Diagnostic,
  type Disposable,
  languages,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import { helperCode } from "../../helpers/helper-code.ts";
import { noteCode } from "../../roundtrip/losses.ts";
import { type Change, movedRange, sameRange } from "./moved-range.ts";
import { writtenLines } from "./written-lines.ts";

// How long without typing before an unfinished line counts as finished.
const pause = 2000;

type Page = {
  uri: Uri;
  shown: Diagnostic[];
  // What is left of that without what is ignored in the home.
  published: Diagnostic[];
  // The latest answer, while part of it waits for a line to be finished.
  latest?: Diagnostic[];
};

// What a comment loses, or that there is a helper for it, is only worth saying
// once the cursor has left it. A moment without typing, or a save on the way,
// does not tell that.
const untilLeft = new Set<unknown>([noteCode, helperCode]);

// How many lines below its own a mistake in YAML comes to light.
export const evidence = new WeakMap<Diagnostic, number>();

const collections = new Set<{
  // The text of this document changed, so what is in it moves along.
  move(key: string, changes: readonly Change[]): void;
  // Show what no longer waits in this document.
  settle(key: string): void;
  delete(uri: Uri): void;
  weigh(uri: Uri): void;
  sorted(uri: Uri): { shown: Diagnostic[]; quiet: Diagnostic[] };
}>();

// The lines the person typing is working on. There is one cursor to follow, so
// all collections share this.
let writing:
  | {
      key: string;
      lines: number[];
      timer: ReturnType<typeof setTimeout>;
      paused?: boolean;
    }
  | undefined;

function settle(key: string) {
  for (const collection of collections) collection.settle(key);
}

// No typing for a moment. The cursor is still on the line.
function rest() {
  if (!writing) return;
  clearTimeout(writing.timer);
  writing.paused = true;
  settle(writing.key);
}

// The line is finished, so everything known about it may show.
function finish() {
  if (!writing) return;
  const { key, timer } = writing;
  clearTimeout(timer);
  writing = undefined;
  settle(key);
}

function edited(document: TextDocument, changes: readonly Change[]) {
  const key = document.uri.toString();
  for (const collection of collections) collection.move(key, changes);

  const editor = window.activeTextEditor;
  if (editor?.document !== document) return;
  if (writing && writing.key !== key) finish();
  const previous = writing?.paused ? undefined : writing?.lines;
  const lines = writtenLines(editor, changes, previous);
  clearTimeout(writing?.timer);
  writing = lines.length
    ? { key, lines, timer: setTimeout(rest, pause) }
    : undefined;

  // Enter finishes one line and starts the next.
  settle(key);
}

function left() {
  const editor = window.activeTextEditor;
  if (
    writing &&
    (editor?.document.uri.toString() !== writing.key ||
      !editor.selections.some(({ active }) =>
        writing?.lines.includes(active.line),
      ))
  )
    finish();
}

let listeners: Disposable[] = [];

function follow() {
  listeners = [
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) edited(document, contentChanges);
    }),
    window.onDidChangeTextEditorSelection(left),
    window.onDidChangeActiveTextEditor(left),
    workspace.onDidSaveTextDocument(({ uri }) => {
      if (writing?.key === uri.toString()) rest();
    }),
    workspace.onDidCloseTextDocument(({ uri }) => {
      for (const collection of collections) collection.delete(uri);
    }),
  ];
}

function unfollow() {
  clearTimeout(writing?.timer);
  writing = undefined;
  for (const listener of listeners) listener.dispose();
  listeners = [];
}

// Whether this is ignored in the home. Without an answer yet, it stays the way
// it is.
type IsIgnored = (uri: Uri, item: Diagnostic) => boolean | undefined;
let ignored: IsIgnored | undefined;
export function leaveIgnored(next?: IsIgnored) {
  ignored = next;
}

// What is ignored changed, so some lines go and others come back.
export function weighProblems(uri: Uri) {
  for (const collection of collections) collection.weigh(uri);
}

// What shows in this document, and what would without an ignore.
export function sortedProblems(uri: Uri) {
  const all = [...collections].map((collection) => collection.sorted(uri));
  return {
    shown: all.flatMap(({ shown }) => shown),
    quiet: all.flatMap(({ quiet }) => quiet),
  };
}

// For a check that was asked for. Everything Spook knows about this document
// shows at once, also what the other checks still kept back.
export function showEveryProblem(uri: Uri) {
  if (writing?.key === uri.toString()) finish();
}

function same(a: Diagnostic, b: Diagnostic) {
  return (
    a === b ||
    (a.message === b.message &&
      a.severity === b.severity &&
      sameRange(a.range, b.range))
  );
}

// A diagnostic collection that leaves a line alone while it is being typed.
// Every check of Spook publishes through one, so Problems, the squiggle and the
// message at the end of the line always tell the same.
export function calmProblems(name: string) {
  const collection = languages.createDiagnosticCollection(name);
  const pages = new Map<string, Page>();
  // An edit made these about text that is gone. A check that merges its older
  // findings must not bring them back.
  const outdated = new WeakSet<Diagnostic>();

  function publish(page: Page, next: Diagnostic[]) {
    page.shown = next;
    const before = page.published;
    page.published = next.filter((item) => {
      const quiet = ignored?.(page.uri, item);
      return quiet === undefined && ignored
        ? before.some((old) => same(old, item))
        : !quiet;
    });
    collection.set(page.uri, page.published);
  }

  // What an unfinished line may have caused: a problem on it, or a YAML error
  // further on, where the parser gave up.
  function waits(item: Diagnostic, lines: number[]) {
    const { code, range } = item;
    const about = typeof code === "object" ? code.value : code;
    if (writing?.paused && !untilLeft.has(about)) return false;
    // The mistake can be above the line that brings it to light.
    const seen = range.start.line + (evidence.get(item) ?? 0);
    return lines.some((line) =>
      code === "yaml.syntax"
        ? Math.max(range.end.line, seen) >= line
        : range.start.line <= line && range.end.line >= line,
    );
  }

  function settlePage(page: Page) {
    const { latest, shown } = page;
    if (!latest) return;
    if (writing?.key !== page.uri.toString()) {
      page.latest = undefined;
      publish(page, latest);
      return;
    }

    const { lines } = writing;
    const waiting = latest.filter(
      (item) => waits(item, lines) && !shown.some((old) => same(old, item)),
    );
    const known = latest.filter((item) => !waiting.includes(item));
    if (!waiting.length) page.latest = undefined;

    // A file that cannot be read says nothing about the lines that did not
    // change, so what was known about those stays.
    if (waiting.some((item) => item.code === "yaml.syntax"))
      known.push(
        ...shown.filter((item) => !known.some((now) => same(now, item))),
      );

    // Every key that is typed ends up here, mostly with nothing new to say.
    const unchanged =
      known.length === shown.length &&
      known.every((item, index) => item === shown[index]);
    if (!unchanged) publish(page, known);
  }

  function move(key: string, changes: readonly Change[]) {
    const page = pages.get(key);
    if (!page) return;
    let changed = false;
    for (const item of new Set([...page.shown, ...(page.latest ?? [])])) {
      const range = movedRange(item.range, changes);
      if (range === item.range) continue;
      changed = true;
      if (range) item.range = range;
      else outdated.add(item);
    }
    if (!changed) return;

    const current = (item: Diagnostic) => !outdated.has(item);
    page.latest = page.latest?.filter(current);
    publish(page, page.shown.filter(current));
  }

  function remove(uri: Uri) {
    if (pages.delete(uri.toString())) collection.delete(uri);
  }

  const problems = {
    set(uri: Uri, items: readonly Diagnostic[]) {
      const key = uri.toString();
      const page = pages.get(key) ?? { uri, shown: [], published: [] };
      pages.set(key, page);
      page.latest = items.filter((item) => !outdated.has(item));
      settlePage(page);
    },
    get: (uri: Uri): readonly Diagnostic[] =>
      pages.get(uri.toString())?.shown ?? [],
    delete: remove,
    clear() {
      if (!pages.size) return;
      pages.clear();
      collection.clear();
    },
    // Forget the documents nothing checks any more.
    keep(documents: Iterable<TextDocument>) {
      const kept = new Set([...documents].map(({ uri }) => uri.toString()));
      for (const [key, { uri }] of pages) if (!kept.has(key)) remove(uri);
    },
    weigh(uri: Uri) {
      const page = pages.get(uri.toString());
      if (page) publish(page, page.shown);
    },
    sorted(uri: Uri) {
      const page = pages.get(uri.toString());
      if (!page) return { shown: [], quiet: [] };
      const { shown, published } = page;
      return {
        shown: published,
        quiet: shown.filter((item) => !published.includes(item)),
      };
    },
    move,
    settle(key: string) {
      const page = pages.get(key);
      if (page) settlePage(page);
    },
    dispose() {
      pages.clear();
      collection.dispose();
      if (collections.delete(problems) && !collections.size) unfollow();
    },
  };
  if (!collections.size) follow();
  collections.add(problems);
  return problems;
}

export type CalmProblems = ReturnType<typeof calmProblems>;
