/**
 * Adding your own icons on the Icons tab: SVG files dropped or picked, each
 * cleaned by Spook, looked at, named and saved.
 *
 * The panel is a thin client here. Spook cleans, Spook saves, and saving
 * cleans again. What lives here is what the page needs to ask: which files
 * to send, the name a person types, and whether that name is free.
 */
import {
  UPLOAD_LARGEST,
  type IconSource,
} from "@spook/shared/websocket/local-icons-clean";

/** How many files one drop or pick takes. */
export const UPLOAD_MOST = 20;

/** The way an icon is named: lower case, digits, hyphens between words. */
const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A color the original is drawn in, as Spook writes one. */
const COLOR = /^#[0-9a-f]{6}$/;

export const isIconName = (name: string): boolean => ICON_NAME.test(name);

/** The color to draw a part of the original in: its own, or the text's. */
export const partColor = (color: string | undefined): string =>
  color && COLOR.test(color) ? color : "currentColor";

/** A file that was dropped or picked, and is not an SVG file Spook takes. */
export interface SkippedFile {
  file: string;
  reason: "not_svg" | "too_big";
  /** Its size, in whole KB, rounded up. */
  size: number;
}

/** What a drop or a pick brings: the files to clean, and the ones left out. */
export interface PickedFiles {
  files: File[];
  skipped: SkippedFile[];
  /** Whether there were more than one drop takes. */
  tooMany: boolean;
}

const kilobytes = (file: File) => Math.ceil(file.size / 1024);

const isSvgFile = (file: File) =>
  file.type === "image/svg+xml" || /\.svg$/i.test(file.name);

/**
 * Sorts dropped or picked files into those to clean, and the rest with why.
 * Spook checks again: this only saves sending what it would refuse anyway.
 */
export const pickFiles = (all: readonly File[]): PickedFiles => {
  const files: File[] = [];
  const skipped: SkippedFile[] = [];
  for (const file of all.slice(0, UPLOAD_MOST)) {
    if (!isSvgFile(file)) {
      skipped.push({
        file: file.name,
        reason: "not_svg",
        size: kilobytes(file),
      });
    } else if (file.size > UPLOAD_LARGEST) {
      skipped.push({
        file: file.name,
        reason: "too_big",
        size: kilobytes(file),
      });
    } else {
      files.push(file);
    }
  }
  return { files, skipped, tooMany: all.length > UPLOAD_MOST };
};

/** What `spook/icons/` holds, for the names a new icon can have. */
export interface ExistingIcons {
  icons: readonly string[];
  /** The files Spook cannot use. */
  files: readonly string[];
  /** Old names, and the icon each still draws. */
  aliases: Readonly<Record<string, string>>;
}

/**
 * How a name is taken in `spook/icons/`: by an icon of it, or a file of it
 * that Spook cannot use, which can be replaced, or as the old name of
 * another icon, which cannot. Not by the file being cleaned up itself:
 * that one makes way.
 */
export const nameTaken = (
  name: string,
  existing: ExistingIcons,
  source?: IconSource,
): "replaceable" | "old_name" | undefined => {
  if (existing.aliases[name] !== undefined) {
    return "old_name";
  }

  const file = `${name}.svg`;
  if (source && "file" in source && source.file === file) {
    return undefined;
  }
  return existing.icons.includes(name) ||
    existing.files.some((found) => found.toLowerCase() === file)
    ? "replaceable"
    : undefined;
};

/** The error code of a save that failed, as the panel says it. */
export const saveProblemKey = (code: string): string =>
  [
    "name_taken",
    "too_many",
    "invalid_name",
    "not_found",
    "not_written",
    "folder",
  ].includes(code)
    ? `icons_page.upload.errors.${code}`
    : `icons_page.upload.refusals.${code}`;
