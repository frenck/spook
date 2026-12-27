import {
  CancellationError,
  type Progress,
  ProgressLocation,
  window,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { countText, listText, locale, t, withoutLinks } from "../../i18n.ts";
import { nameOf } from "./listings.ts";
import {
  addPart,
  type ExpectedFile,
  finishUpload,
  part,
  startUpload,
  stopUpload,
  type WriteResult,
  writeWhole,
} from "./protocol.ts";

// The home does a few things at a time. Leave room for reading beside it.
const atATime = 3;
// Most of what a person drops is there before they can read about it.
const patience = 1_000;
// VS Code sends the files of one drop one after the other.
const between = 1_500;
const namesShown = 5;
// It sends a few at the same time. One question for those is enough.
const together = 300;

type File = { name: string; size: number; sent: number };

// What goes on around a file that goes in parts.
type PartsProgress = {
  signal?: AbortSignal;
  sent?: (bytes: number) => void;
  // Throws when the file is not meant to arrive anymore.
  ready?: () => void;
};

const megabytes = (bytes: number) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    bytes / (1024 * 1024),
  );

// Everything that is on its way to one home, as one thing the person can follow
// and stop. VS Code itself shows that something is copied, but not how far a
// file is, and its cancel does not reach a file it already handed over.
export function transfers(home: () => string) {
  let batch: ReturnType<typeof start> | undefined;
  let running = 0;
  const queue: (() => void)[] = [];

  async function turn() {
    if (running >= atATime)
      await new Promise<void>((resolve) => queue.push(resolve));
    else running++;
  }
  function done() {
    const next = queue.shift();
    if (next) next();
    else running--;
  }

  function start() {
    const controller = new AbortController();
    const arrived: string[] = [];
    const failed: string[] = [];
    const busy = new Set<File>();
    let total = 0;
    let sent = 0;
    let reported = 0;
    let progress: Progress<{ message?: string; increment?: number }>;
    let shown = false;
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    let ending: ReturnType<typeof setTimeout> | undefined;

    const begun = Date.now();
    const showing = setTimeout(open, patience);

    function open() {
      if (shown || !busy.size || Date.now() - begun < patience) return;
      shown = true;
      void window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: t("Uploading to {0}", home()),
          cancellable: true,
        },
        (report, token) => {
          progress = report;
          token.onCancellationRequested(() => controller.abort());
          show();
          return finished;
        },
      );
    }

    function show() {
      if (!shown || !progress) return;
      const [first] = busy;
      const percent = total ? (sent / total) * 100 : 0;
      progress.report({
        message: [
          first && withoutLinks(first.name),
          t("{0} of {1} MB", megabytes(sent), megabytes(total)),
        ]
          .filter(Boolean)
          .join(" · "),
        increment: Math.max(0, percent - reported),
      });
      reported = Math.max(reported, percent);
    }

    // One of a set that did not arrive is easy to miss. Say which.
    function tell() {
      const count = arrived.length + failed.length;
      if (!failed.length || count < 2) return;
      void window.showWarningMessage(
        [
          countText(
            failed.length,
            "{0} file did not arrive on {1}: {2}.",
            "{0} files did not arrive on {1}: {2}.",
            home(),
            names(failed),
          ),
          countText(arrived.length, "{0} file did.", "{0} files did."),
        ].join(" "),
      );
    }

    function endWhenQuiet() {
      if (busy.size || waiting) return;
      ending = setTimeout(() => {
        batch = undefined;
        clearTimeout(showing);
        finish();
        tell();
      }, between);
    }

    // What the person said about files that are there already. One answer can
    // be for the rest of the set.
    let waiting = 0;
    let standing: boolean | undefined;
    let asked: Promise<boolean> | undefined;
    let question: { paths: string[]; answer: Promise<boolean> } | undefined;

    async function ask(paths: string[], earlier?: Promise<boolean>) {
      await Promise.all([
        earlier,
        new Promise((resolve) => setTimeout(resolve, together)),
      ]);
      question = undefined;
      if (standing !== undefined) return standing;

      const all = t("Replace All");
      const replace = t("Replace");
      const choice = await window.showWarningMessage(
        countText(
          paths.length,
          "{0} file is on {1} already. Replace it?",
          "{0} files are on {1} already. Replace them?",
          home(),
        ),
        {
          modal: true,
          detail: names(paths) + "\n\n" + t("You cannot undo this."),
        },
        replace,
        all,
      );
      if (choice !== replace) standing = choice === all;
      return !!choice;
    }

    return {
      signal: controller.signal,
      async mayReplace(path: string) {
        clearTimeout(ending);
        waiting++;
        const paths = question?.paths ?? [];
        paths.push(path);
        question ??= { paths, answer: ask(paths, asked) };
        asked = question.answer;
        const may = await asked;
        waiting--;
        if (!may) failed.push(nameOf(path));
        endWhenQuiet();
        return may;
      },
      add(file: File) {
        clearTimeout(ending);
        busy.add(file);
        total += file.size;
        open();
        show();
      },
      sent(file: File, bytes: number) {
        file.sent += bytes;
        sent += bytes;
        show();
      },
      end(file: File, ok: boolean) {
        busy.delete(file);
        (ok ? arrived : failed).push(file.name);
        if (!ok) total -= file.size - file.sent;
        show();
        endWhenQuiet();
      },
    };
  }

  async function inParts(
    remote: Remote,
    path: string,
    bytes: Uint8Array,
    expected: ExpectedFile,
    { signal, sent, ready }: PartsProgress = {},
  ) {
    const key = await startUpload(remote, path, bytes.length, expected);
    try {
      for (let offset = 0; offset < bytes.length; offset += part) {
        if (signal?.aborted) throw new CancellationError();
        const next = bytes.subarray(offset, offset + part);
        await addPart(remote, key, offset, next);
        sent?.(next.length);
      }
      if (signal?.aborted) throw new CancellationError();
      // The person can have typed in the file while all of this was on its way.
      ready?.();
    } catch (error) {
      // The home also throws it away by itself when the connection drops.
      void stopUpload(remote, key).catch(() => undefined);
      throw error;
    }
    return finishUpload(remote, key, expected);
  }

  return {
    // VS Code on the web does not look in a folder that the person did not open
    // yet. It would write over the files in it without a question.
    mayReplace: (path: string) => (batch ??= start()).mayReplace(path),

    // A save of a person who is typing. It waits for nothing.
    async save(
      remote: Remote,
      path: string,
      bytes: Uint8Array,
      expected: ExpectedFile,
    ): Promise<WriteResult> {
      return bytes.length <= part
        ? writeWhole(remote, path, bytes, expected)
        : inParts(remote, path, bytes, expected);
    },

    // Its turn can take a while. `ready` says whether it is still meant.
    async upload(
      remote: Remote,
      path: string,
      bytes: Uint8Array,
      expected: ExpectedFile,
      ready: () => void,
    ): Promise<WriteResult> {
      batch ??= start();
      const mine = batch;
      const file: File = {
        name: nameOf(path),
        size: bytes.length,
        sent: 0,
      };
      mine.add(file);

      let ok = false;
      await turn();
      try {
        if (mine.signal.aborted) throw new CancellationError();
        ready();
        const sent = (count: number) => mine.sent(file, count);
        let written: WriteResult;
        if (bytes.length <= part) {
          written = await writeWhole(remote, path, bytes, expected);
          sent(bytes.length);
        } else
          written = await inParts(remote, path, bytes, expected, {
            signal: mine.signal,
            sent,
            ready,
          });
        ok = true;
        return written;
      } finally {
        done();
        mine.end(file, ok);
      }
    },
  };
}

function names(files: string[]) {
  const first = files.slice(0, namesShown);
  if (files.length > namesShown)
    first.push(t("{0} more", files.length - namesShown));
  return listText(first);
}
