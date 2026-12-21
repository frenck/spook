/**
 * What the screenshots of the website are missing, without making any.
 *
 *   npm run screenshots:report             # the numbers
 *   npm run screenshots:report -- --all    # every name behind them
 *
 * It answers four questions: which shots does a page use that are not there,
 * per language and for light and dark; which ones does no page use; which
 * ones does the tool not know how to make; and which sections have none.
 *
 * Ends with an error when a page uses a screenshot that has no English one:
 * that is a hole in the page, in every language.
 */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_LANGUAGE, LANGUAGES } from "../shared/utils/languages.ts";
import {
  formatOf,
  MODES,
  SCREENSHOTS,
  shotsOnDisk,
  type Mode,
} from "./files.ts";
import { homes, shotsOf } from "./homes.ts";
import { pages, sections, usedShots, withoutShot } from "./used.ts";
import { shots as vscodeShots } from "../../vscode/test/activation/studio/screenshot-names.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const all = process.argv.includes("--all");

function megabytes(language: string, mode: Mode, names: Iterable<string>) {
  const format = formatOf(language);
  let bytes = 0;
  for (const name of names) {
    bytes += statSync(
      join(SCREENSHOTS, language, mode, `${name}.${format}`),
    ).size;
  }
  return (bytes / 1e6).toFixed(1);
}

/** A list of names, cut short unless everything was asked for. */
function list(title: string, names: string[]): void {
  console.log(`\n${title}: ${names.length}`);
  const shown = all ? names : names.slice(0, 5);
  for (const name of shown) {
    console.log(`  ${name}`);
  }
  if (shown.length < names.length) {
    console.log(`  and ${names.length - shown.length} more, see --all`);
  }
}

/** Text of the repository that links to a screenshot by its full address. */
function linkedByAddress(): string {
  return execFileSync(
    "git",
    ["grep", "-hoE", "images/screenshots/[A-Za-z-]+/(light|dark)/[a-z0-9-]+"],
    { cwd: root, encoding: "utf-8" },
  );
}

const used = usedShots();
// The VS Code shots come from a tool of their own, in vscode/showcase.
const made = new Set([
  ...homes.flatMap((home) => [...shotsOf(home, "en")]),
  ...vscodeShots.map((name) => `vscode-${name}`),
]);
const usedNames = [...used.keys()].sort();

console.log(`The website uses ${used.size} screenshots.\n`);
console.log(
  "language  mode   there  missing  no page uses    MB used  MB unused",
);
for (const { code } of LANGUAGES) {
  for (const mode of MODES) {
    const there = new Set(shotsOnDisk(code, mode));
    const missing = usedNames.filter((name) => !there.has(name));
    const [inUse, unused] = [true, false].map((wanted) =>
      [...there].filter((name) => used.has(name) === wanted),
    );
    console.log(
      code.padEnd(10) +
        mode.padEnd(7) +
        String(there.size).padStart(5) +
        String(missing.length).padStart(9) +
        String(unused!.length).padStart(14) +
        megabytes(code, mode, inUse!).padStart(11) +
        megabytes(code, mode, unused!).padStart(11),
    );
  }
}

const holes = MODES.flatMap((mode) => {
  const there = new Set(shotsOnDisk(DEFAULT_LANGUAGE, mode));
  return usedNames
    .filter((name) => !there.has(name))
    .map((name) => `${mode} ${name}: ${[...used.get(name)!].join(", ")}`);
});
list("Used by a page, and not there in English", holes);

// English first has all of them, or the website shows a hole. For another
// language it shows the English one until it is made.
for (const { code } of LANGUAGES) {
  if (code !== DEFAULT_LANGUAGE && all) {
    const [light, dark] = MODES.map((mode) => new Set(shotsOnDisk(code, mode)));
    list(
      `Used by a page, and not there in ${code}`,
      usedNames.filter((name) => !light!.has(name) || !dark!.has(name)),
    );
  }
}

list(
  "Used by a page, and no shot of the tool",
  usedNames.filter((name) => !made.has(name)),
);

const links = linkedByAddress();
const unused = [
  ...new Set(
    LANGUAGES.flatMap(({ code }) =>
      MODES.flatMap((mode) => shotsOnDisk(code, mode)),
    ),
  ),
]
  .filter((name) => !used.has(name))
  .sort()
  .map((name) =>
    [
      name,
      made.has(name) ? "(the tool makes it)" : "",
      links.includes(`/${name}\n`) ? "(linked by its address)" : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
list("On disk, and used by no page", unused);
list(
  "Made by the tool, and used by no page",
  [...made].filter((name) => !used.has(name)).sort(),
);

const onPurpose = withoutShot();
const chapters = ["Actions", "Triggers", "Conditions", "Repairs"];
const bare = sections().filter(({ file, heading, chapter, hasShot }) => {
  const reasons = onPurpose[file] ?? {};
  // The rest of a page has one reason, its actions and repairs do not.
  const isRest = !chapters.includes(chapter ?? "");
  return !(
    hasShot ||
    reasons[heading] ||
    onPurpose["*"]?.[heading] ||
    (isRest && reasons["*"])
  );
});
for (const chapter of chapters) {
  list(
    `${chapter} without a screenshot`,
    bare
      .filter((section) => section.chapter === chapter)
      .map(({ file, heading }) => `${file}: ${heading}`),
  );
}

// The rest of the pages that do have one. A page without any is below, as a
// whole.
const withShot = new Set([...used.values()].flatMap((files) => [...files]));
list(
  "Other sections without a screenshot",
  bare
    .filter(
      ({ file, heading, chapter }) =>
        withShot.has(file) && !chapters.includes(chapter ?? heading),
    )
    .map(({ file, heading }) => `${file}: ${heading}`),
);

list(
  "Pages without a single screenshot",
  pages().filter((file) => !withShot.has(file) && !onPurpose[file]),
);

if (holes.length) {
  process.exitCode = 1;
}
