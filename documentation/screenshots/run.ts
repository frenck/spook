/**
 * The screenshots, one language at a time.
 *
 * Every language gets a Home Assistant of its own, onboarded in that
 * language, so the names Home Assistant translates itself come out right,
 * next to the names of the home in seed/names/<language>.yml. One at a
 * time: they all use the same container and port.
 *
 * The X-ray shots come from a home of their own, in a container and on a
 * port of its own (xray-home.ts).
 *
 *   npm run screenshots                     # English
 *   LANGUAGES=en,nl,de npm run screenshots  # one after the other
 *   HOMES=broken,X-ray npm run screenshots  # not all four homes
 *   KEEP=1 npm run screenshots              # leave the last one running
 *
 * Anything after `--` goes to Playwright, like `-- -g repair` for only
 * the repair shots. A home without a shot that matches is not started.
 */
import { spawnSync } from "node:child_process";
import { environment, homes, playwright, shotsOf } from "./homes.ts";
import { convertHandMade } from "./pictures.ts";

// What goes to Playwright as it is, like `-g repair`.
const asked = process.argv.slice(2);

function list(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const languages = list(process.env.LANGUAGES ?? "en");

// The homes to go through: all of them, unless some are named.
const everyHome = homes.map(({ name }) => name);
const wanted = list(process.env.HOMES ?? everyHome.join(","));
const unknown = wanted.filter((name) => !everyHome.includes(name));
if (unknown.length) {
  console.error(
    `No home ${unknown.join(", ")}. There is ${everyHome.join(", ")}.`,
  );
  process.exit(2);
}

const runs = languages.flatMap((language) =>
  homes
    .filter(({ name }) => wanted.includes(name))
    .filter((home) => shotsOf(home, language, asked).size > 0)
    .map((home) => ({ home, language })),
);

const failed: string[] = [];

for (const [index, { home, language }] of runs.entries()) {
  const last = index === runs.length - 1;
  const started = Date.now();
  const what = `${language}, ${home.name}`;
  console.log(`\n👻 ${what}: ${index + 1} of ${runs.length}\n`);

  const run = spawnSync("npx", playwright(home, ...asked), {
    stdio: "inherit",
    env: {
      ...environment(home, language),
      // Only the last one stays, the next one replaces the others.
      KEEP: last ? (process.env.KEEP ?? "") : "",
    },
  });

  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  console.log(`\n👻 ${what}: done in ${minutes} minutes\n`);
  // One shot that fails in one language is no reason to skip the others.
  if (run.status !== 0) {
    failed.push(what);
  }
}

for (const language of languages) {
  const made = homes.flatMap((home) => [...shotsOf(home, language)]);
  await convertHandMade(language, new Set(made));
}

if (failed.length) {
  console.error(`👻 Shots failed in: ${failed.join("; ")}`);
  process.exit(1);
}
