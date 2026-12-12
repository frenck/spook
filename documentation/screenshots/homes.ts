/**
 * The homes the shots come from, and which shots each of them makes.
 *
 * Four, each in a container of its own: the small home with a few mistakes in
 * seed/, the everyday home that is doing fine in seed-everyday/, the broken
 * home with all of them in seed-broken/, and the house full of devices in
 * seed-xray/. The first three take turns on one port.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export interface Home {
  name: string;
  config: string;
  env?: Record<string, string>;
}

export const homes: Home[] = [
  { name: "home", config: "playwright.config.ts" },
  { name: "everyday", config: "playwright.everyday.config.ts" },
  { name: "broken", config: "playwright.broken.config.ts" },
  {
    name: "X-ray",
    config: "playwright.xray.config.ts",
    env: {
      HA_CONTAINER: process.env.HA_XRAY_CONTAINER ?? "spook-screenshots-xray",
      HA_PORT: process.env.HA_XRAY_PORT ?? "18124",
    },
  },
];

/** The command line of Playwright for the shots of a home, after `npx`. */
export function playwright(home: Home, ...args: string[]): string[] {
  return ["playwright", "test", "--config", join(here, home.config), ...args];
}

/** What Playwright runs with, for a home in a language. */
export function environment(home: Home, language: string): NodeJS.ProcessEnv {
  return { ...process.env, ...home.env, SCREENSHOTS_LANGUAGE: language };
}

/**
 * The shots of a home that match what was asked, without starting it. By
 * name, so a shot counts once, not once for light and once for dark.
 */
export function shotsOf(
  home: Home,
  language: string,
  asked: string[] = [],
): Set<string> {
  // The list reporter goes last, over any other reporter that was asked for,
  // as only it prints a line per shot.
  const listed = spawnSync(
    "npx",
    playwright(
      home,
      ...asked,
      "--list",
      "--pass-with-no-tests",
      "--reporter=list",
    ),
    { encoding: "utf-8", env: environment(home, language) },
  );
  // With no matching shots allowed, only a listing that broke, like a spec
  // that does not load, fails.
  if (listed.status !== 0) {
    throw new Error(
      `Could not list the shots of ${home.name} in ${language}:\n${listed.stderr || listed.stdout || listed.error}`,
    );
  }

  // Like `  [en light] › shots.spec.ts:2569:3 › action-zone-create`.
  const names = [...listed.stdout.matchAll(/^\s+\[.*› ([\w-]+)$/gm)];
  return new Set(names.map(([, name]) => name!));
}
