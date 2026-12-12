/**
 * The screenshots on disk, for what has to know which ones there are: the
 * build of the website, the report, and the tests.
 *
 * They are AVIF. They used to be WebP, and a language still is until the tool
 * has gone over it once, so each language says which of the two it is. When
 * the last one is done, WebP can go from here.
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCREENSHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../public/images/screenshots",
);

export const MODES = ["light", "dark"] as const;

export type Mode = (typeof MODES)[number];

function namesIn(folder: string, extension: string): string[] {
  return existsSync(folder)
    ? readdirSync(folder)
        .filter((file) => file.endsWith(extension))
        .map((file) => file.slice(0, -extension.length))
        .sort()
    : [];
}

/** What the screenshots of a language are: AVIF as soon as one of them is. */
export function formatOf(language: string): "avif" | "webp" {
  return MODES.some(
    (mode) => namesIn(join(SCREENSHOTS, language, mode), ".avif").length > 0,
  )
    ? "avif"
    : "webp";
}

/** The screenshots of a language, in the format it has. */
export function shotsOnDisk(language: string, mode: Mode): string[] {
  return namesIn(join(SCREENSHOTS, language, mode), `.${formatOf(language)}`);
}

/** The screenshots of a language that are still WebP. */
export function webpOnDisk(language: string, mode: Mode): string[] {
  return namesIn(join(SCREENSHOTS, language, mode), ".webp");
}

/** The small WebP copies for the share cards, see `savePicture` in pictures.ts. */
export function shareCopiesOnDisk(language: string): string[] {
  return namesIn(join(SCREENSHOTS, language, "share"), ".webp");
}
