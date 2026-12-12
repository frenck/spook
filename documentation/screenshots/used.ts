/**
 * Which screenshots the website uses, and which sections go without one.
 *
 * Read from the sources, the way somebody would look for them: in the
 * English pages and data files, as a translation uses the same ones, in the
 * pages that are not Markdown, in the share cards, and in the gallery of the
 * themes.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { SHARE_SCREENSHOTS } from "../app/utils/shareScreenshots.ts";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A part of a page that has a heading of its own. */
export interface Section {
  // The file, from the folder of the website.
  file: string;
  heading: string;
  // The chapter it is in: the pages of the integrations have one for the
  // Actions, the Triggers, the Conditions and the Repairs Spook adds.
  chapter?: string;
  hasShot: boolean;
}

function filesIn(folder: string, extension: string): string[] {
  return readdirSync(join(site, folder), {
    recursive: true,
    encoding: "utf-8",
  })
    .filter((name) => name.endsWith(extension))
    .map((name) => join(folder, name))
    .sort();
}

function read(file: string): string {
  return readFileSync(join(site, file), "utf-8");
}

/**
 * The screenshots on the share cards. What draws those cannot read AVIF, so
 * the tool saves a copy of these that it can.
 */
export function shareShots(): Set<string> {
  const onPages = filesIn("app", ".vue").flatMap((file) => [
    ...read(file).matchAll(/\bshareScreenshot\("([\w-]+)"\)/g),
  ]);
  const onTours = filesIn("content/data/tour", ".yml").map(
    (file) => parse(read(file)).hero.screenshot as string,
  );
  return new Set([
    ...Object.values(SHARE_SCREENSHOTS),
    ...onPages.map(([, name]) => name!),
    ...onTours,
  ]);
}

/** Every screenshot the website uses, with the files that use it. */
export function usedShots(): Map<string, Set<string>> {
  const used = new Map<string, Set<string>>();
  const use = (name: string, file: string) =>
    used.set(name, (used.get(name) ?? new Set()).add(file));
  const collect = (file: string, pattern: RegExp) => {
    for (const [, name] of read(file).matchAll(pattern)) {
      use(name!, file);
    }
  };

  for (const file of filesIn("content", ".md")) {
    collect(file, /::(?:screenshot|theme-card)\{[^}]*?\bname="([\w-]+)"/g);
  }
  for (const file of filesIn("content/data", ".yml")) {
    collect(file, /^[\s-]*screenshot:\s*"?([\w-]+)"?\s*$/gm);
  }
  for (const file of filesIn("app", ".vue")) {
    collect(file, /<(?:Lazy)?(?:Content)?Screenshot\b[^>]*?\sname="([\w-]+)"/g);
    collect(file, /\bscreenshot\('([\w-]+)', /g);
  }
  for (const name of shareShots()) {
    use(name, "a share card");
  }

  const { themes } = JSON.parse(read("shared/data/themes.json"));
  for (const { shot } of themes as { shot: string }[]) {
    use(`${shot}-dashboard`, "shared/data/themes.json");
  }
  return used;
}

/** Every page that is Markdown, also one without a single heading. */
export function pages(): string[] {
  return filesIn("content", ".md");
}

/**
 * Every section of the pages, each down to where the next heading of any
 * level starts.
 */
export function sections(): Section[] {
  return pages().flatMap((file) => {
    let chapter: string | undefined;

    // Without the code: a comment in it starts with a # too.
    return read(file)
      .replace(/^ *(`{3,})[\s\S]*?^ *\1 *$/gm, "")
      .split(/^(?=#{2,} )/m)
      .slice(1)
      .map((text) => {
        const [, level, title] = text.match(/^(#+) (.*)/)!;
        // Without the anchor some headings name themselves: `{#snooze}`.
        const heading = title!.replace(/\s*\{#.*\}\s*$/, "").trim();
        if (level === "##") {
          chapter = heading;
        }
        return {
          file,
          heading,
          chapter: level === "##" ? undefined : chapter,
          hasShot: text.includes("::screenshot{"),
        };
      });
  });
}

/**
 * The sections that are better off without a screenshot, and why: by file,
 * then by heading, with a `*` for every file or for the rest of one.
 */
export function withoutShot(): Record<string, Record<string, string>> {
  return parse(read("screenshots/without-shot.yml")) ?? {};
}
