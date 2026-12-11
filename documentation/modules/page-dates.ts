import {
  addTemplate,
  addTypeTemplate,
  defineNuxtModule,
  useLogger,
} from "@nuxt/kit";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * When each file was last changed, from `git log` output made with
 * `--format=%x00%cI --name-status -M`: every commit is a NUL, its date, and
 * the files it touched with how. Newest first, so the first date seen for a
 * file is the one that counts.
 *
 * A move is not a change. A file that only moved (`R100`) keeps the date of
 * its last real change, so the history of its old path carries on as its
 * own. A move with edits in it is a change like any other.
 */
export function parseGitLog(output: string): Record<string, string> {
  const dates: Record<string, string> = {};

  // An old path, and the path it goes by today. Null when the history on
  // that path belongs to a file that is no longer there.
  const movedTo = new Map<string, string | null>();

  // Paths where a file of today began, by being added or moved there.
  // Anything older on such a path was another file.
  const begun = new Set<string>();

  const current = (path: string): string | null => {
    if (movedTo.has(path)) {
      return movedTo.get(path)!;
    }
    return begun.has(path) ? null : path;
  };

  for (const commit of output.split("\0").slice(1)) {
    const [date, ...lines] = commit.split("\n");

    // The moves of one commit happen at once. Read every path in it against
    // the names from before this commit, or `a > b` next to `b > c` would
    // send both histories to the same file.
    const moves: [string, string | null][] = [];
    const starts: string[] = [];

    for (const line of lines) {
      const [status, ...paths] = line.split("\t");
      if (!status || !paths.length) {
        continue;
      }

      const path = paths.at(-1)!;
      const file = current(path);
      if (status.startsWith("A") || status.startsWith("R")) {
        starts.push(path);
      }
      if (status.startsWith("R")) {
        moves.push([paths[0]!, file]);
        if (status === "R100") {
          continue;
        }
      }

      if (file !== null && !(file in dates)) {
        dates[file] = date!.trim();
      }
    }

    // A path a file began on drops what a newer commit taught about it: the
    // older history there is another file's. Unless this same commit moved
    // a file away from it, which the moves below set again.
    for (const path of starts) {
      begun.add(path);
      movedTo.delete(path);
    }
    for (const [from, to] of moves) {
      movedTo.set(from, to);
    }
  }

  return dates;
}

/**
 * The date of the last commit that changed each file below `directory`, by
 * its path in there. One `git log` for all of them.
 *
 * Nothing at all when that can't be told: outside a Git checkout, or in a
 * shallow clone, where every file would get the date of the one commit
 * there is. A file nobody committed yet has no date either.
 */
export function lastChanged(directory: string): Record<string, string> {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: directory,
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });

  try {
    if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
      return {};
    }

    return parseGitLog(
      git(
        "log",
        "--format=%x00%cI",
        "--name-status",
        "-M",
        "--relative",
        "--",
        ".",
      ),
    );
  } catch {
    return {};
  }
}

/**
 * When each docs page last changed, as `#build/page-dates.mjs`: the commit
 * date of its Markdown file, by the file's path in `content/`. That is
 * `stem.extension` of a page, the same path its "Edit this page" link uses.
 *
 * Search engines and assistants use it to tell a fresh page from a stale
 * one, so it is the date the text changed. Never the date of the build: that
 * would make every page look new every time, and teach them to ignore it.
 */
export default defineNuxtModule({
  meta: { name: "page-dates" },
  setup(_options, nuxt) {
    const content = fileURLToPath(new URL("../content", import.meta.url));
    const dates = lastChanged(content);

    if (!Object.keys(dates).length && !nuxt.options.dev) {
      useLogger("page-dates").warn(
        "No Git history for `content/` (not committed yet, or a shallow clone), so the pages go without a date.",
      );
    }

    addTemplate({
      filename: "page-dates.mjs",
      getContents: () => `export default ${JSON.stringify(dates)};`,
    });

    addTypeTemplate({
      filename: "types/page-dates.d.ts",
      getContents: () =>
        [
          'declare module "#build/page-dates.mjs" {',
          "  const dates: Record<string, string>;",
          "  export default dates;",
          "}",
        ].join("\n"),
    });
  },
});
