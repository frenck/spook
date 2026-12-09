/**
 * The screenshots, one language at a time.
 *
 * Every language gets a Home Assistant of its own, onboarded in that
 * language, so the names Home Assistant translates itself come out right,
 * next to the names of the home in seed/names/<language>.yml. One at a
 * time: they all use the same container and port.
 *
 * The X-ray shots come from a home of their own, in English only, in a
 * container and on a port of its own (xray-home.ts).
 *
 *   npm run screenshots                     # English
 *   LANGUAGES=en,nl,de npm run screenshots  # one after the other
 *   KEEP=1 npm run screenshots              # leave the last one running
 *
 * Anything after `--` goes to Playwright, like `-- -g repair` for only
 * the repair shots. A home without a shot that matches is not started.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const languages = (process.env.LANGUAGES ?? "en")
  .split(",")
  .map((language) => language.trim())
  .filter(Boolean);

interface Home {
  name: string;
  config: string;
  languages?: string[];
  env?: Record<string, string>;
}

const homes: Home[] = [
  { name: "home", config: "playwright.config.ts" },
  {
    name: "X-ray",
    config: "playwright.xray.config.ts",
    languages: ["en"],
    env: {
      HA_CONTAINER: process.env.HA_XRAY_CONTAINER ?? "spook-screenshots-xray",
      HA_PORT: process.env.HA_XRAY_PORT ?? "18124",
    },
  },
];

const playwright = (home: Home, ...args: string[]) => [
  "playwright",
  "test",
  "--config",
  join(here, home.config),
  ...process.argv.slice(2),
  ...args,
];

/** Whether any shot of a home matches what was asked, without starting it. */
function hasShots(home: Home, language: string): boolean {
  const listed = spawnSync(
    "npx",
    playwright(home, "--list", "--pass-with-no-tests", "--reporter=list"),
    {
      encoding: "utf-8",
      env: { ...process.env, ...home.env, SCREENSHOTS_LANGUAGE: language },
    },
  );
  // With no matching shots allowed, only a listing that broke, like a spec
  // that does not load, fails. It still prints a Total line, of 0.
  if (listed.status !== 0) {
    throw new Error(
      `Could not list the shots of ${home.name} in ${language}:\n${listed.stderr || listed.stdout || listed.error}`,
    );
  }

  // The list reporter goes last, over any other reporter that was asked for,
  // as only it prints the Total line.
  const total = /^Total: (\d+)/m.exec(listed.stdout);
  return Number(total?.[1] ?? 0) > 0;
}

const runs = languages.flatMap((language) =>
  homes
    .filter((home) => !home.languages || home.languages.includes(language))
    .filter((home) => hasShots(home, language))
    .map((home) => ({ home, language })),
);

const failed: string[] = [];

for (const [index, { home, language }] of runs.entries()) {
  const last = index === runs.length - 1;
  const started = Date.now();
  const what = `${language}, ${home.name}`;
  console.log(`\n👻 ${what}: ${index + 1} of ${runs.length}\n`);

  const run = spawnSync("npx", playwright(home), {
    stdio: "inherit",
    env: {
      ...process.env,
      ...home.env,
      SCREENSHOTS_LANGUAGE: language,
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

if (failed.length) {
  console.error(`👻 Shots failed in: ${failed.join("; ")}`);
  process.exit(1);
}
