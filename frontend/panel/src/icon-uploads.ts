/**
 * Adding your own icons on the Icons tab: SVG files and pictures dropped or
 * picked, each cleaned by Spook (a picture traced first), looked at, named
 * and saved.
 *
 * The panel is a thin client here. Spook cleans, Spook saves, and saving
 * cleans again. What lives here is what the page needs to ask: which files
 * to send, the name a person types, and whether that name is free.
 */
import {
  PICTURE_LARGEST,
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

/** An SVG file, cleaned as it is, or a picture, traced first. */
export type UploadKind = "svg" | "picture";

/** What the file picker offers. */
export const UPLOAD_ACCEPT =
  ".svg,image/svg+xml,.png,image/png,.jpg,.jpeg,image/jpeg,.webp,image/webp,.gif,image/gif";

/** The biggest file of each kind Spook takes, in bytes. */
export const UPLOAD_LARGEST_OF: Readonly<Record<UploadKind, number>> = {
  svg: UPLOAD_LARGEST,
  picture: PICTURE_LARGEST,
};

/** A file that was dropped or picked, and is not one Spook takes. */
export interface SkippedFile {
  file: string;
  reason: "not_supported" | "too_big";
  /** Its size, in whole KB, rounded up. */
  size: number;
  /** The most a file of its kind can be, in KB. */
  limit?: number;
}

/** A file to clean, and what kind it is. */
export interface PickedFile {
  file: File;
  kind: UploadKind;
}

/** What a drop or a pick brings: the files to clean, and the ones left out. */
export interface PickedFiles {
  files: PickedFile[];
  skipped: SkippedFile[];
  /** Whether there were more than one drop takes. */
  tooMany: boolean;
}

const kilobytes = (bytes: number) => Math.ceil(bytes / 1024);

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** What kind of file it is, by its type or its name, or none Spook takes. */
export const uploadKind = (file: File): UploadKind | undefined => {
  if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name)) {
    return "svg";
  }
  if (
    PICTURE_TYPES.includes(file.type) ||
    /\.(?:png|jpe?g|webp|gif)$/i.test(file.name)
  ) {
    return "picture";
  }
  return undefined;
};

/**
 * Sorts dropped or picked files into those to clean, and the rest with why.
 * Spook checks again: this only saves sending what it would refuse anyway.
 */
export const pickFiles = (all: readonly File[]): PickedFiles => {
  const files: PickedFile[] = [];
  const skipped: SkippedFile[] = [];
  for (const file of all.slice(0, UPLOAD_MOST)) {
    const kind = uploadKind(file);
    if (!kind) {
      skipped.push({
        file: file.name,
        reason: "not_supported",
        size: kilobytes(file.size),
      });
    } else if (file.size > UPLOAD_LARGEST_OF[kind]) {
      skipped.push({
        file: file.name,
        reason: "too_big",
        size: kilobytes(file.size),
        limit: kilobytes(UPLOAD_LARGEST_OF[kind]),
      });
    } else {
      files.push({ file, kind });
    }
  }
  return { files, skipped, tooMany: all.length > UPLOAD_MOST };
};

/**
 * A picture, read: in base64 for Spook, and as an address the page shows
 * it from, next to what Spook made of it.
 */
export const readPicture = (
  file: File,
): Promise<{ base64: string; dataUrl: string }> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = String(reader.result);
      resolve({ base64: dataUrl.slice(dataUrl.indexOf(",") + 1), dataUrl });
    });
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(file);
  });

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
