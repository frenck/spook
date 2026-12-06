/**
 * `spook/local_icons/clean`: cleans a file into an icon, and shows what came
 * out. Writes nothing. Administrators only.
 *
 * The file is the text of an SVG file, sent along, a picture in base64,
 * which Spook traces first, or one in `spook/icons/` that Spook cannot use,
 * by its file name. A file that cannot be cleaned answers with why, in
 * `refused`: not an error.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** The biggest SVG file Spook takes, in bytes. */
export const UPLOAD_LARGEST = 256 * 1024;

/** The biggest picture Spook takes, in bytes. */
export const PICTURE_LARGEST = 2 * 1024 * 1024;

/** How a picture is traced: the sliders and the toggle of the preview. */
export interface TraceSettings {
  /** How much ink makes a pixel part of the drawing, 1 to 99. */
  threshold: number;
  /** How much the outline is straightened and rounded, 0 to 100. */
  smoothing: number;
  /** Trace the background instead of the drawing. */
  invert: boolean;
}

/** What is asked of the tracer. Left out, the threshold is Spook's pick. */
export type TraceAsked = Partial<TraceSettings>;

/** Something the cleaner changed or guessed, by its code. */
export interface CleaningNote {
  /** Like `outlined`. A string of the panel under `icons_page.upload.notes`. */
  code: string;
  placeholders: Record<string, string>;
}

/**
 * One part of the drawing as the file has it: its shape on the 24 grid,
 * with the file's own padding, its color and how solid. Written by Spook,
 * never taken from the file.
 */
export interface OriginalPart {
  path: string;
  /** Like `#ff0000`. Left out for the color of the text around it. */
  color?: string;
  opacity: number;
}

export interface CleanedIcon {
  path: string;
  /** The light layer, drawn at half strength. Only there when it has one. */
  secondaryPath?: string;
  /** Always `0 0 24 24`. */
  viewBox: string;
  /** Whether it was fitted into the live area, or kept the file's size. */
  fitted: boolean;
  /** Of the file it would be, in bytes. */
  size: number;
  notes: CleaningNote[];
  original: OriginalPart[];
}

/** Why a file cannot be an icon, by its code. */
export interface CleaningRefusal {
  /** Like `text`. A string of the panel under `icons_page.upload.refusals`. */
  code: string;
  placeholders: Record<string, string>;
  /** Why, in English. */
  message: string;
}

export interface LocalIconCleaned {
  /** The name it would get, from the file's name, like `heat-pump`. */
  name: string;
  /** Whether `spook/icons/` has a file of that name already. */
  taken: boolean;
  /** The cleaned icon, or why there is none. */
  icon?: CleanedIcon;
  refused?: CleaningRefusal;
  /**
   * Of a picture: how it was traced, with the threshold Spook picked. Also
   * when it is refused, as long as it was read: another threshold may do.
   */
  trace?: TraceSettings;
}

/**
 * Where a file comes from: the text of an SVG file, a picture in base64,
 * or a file in the folder.
 */
export type IconSource =
  | { content: string; file_name?: string }
  | { picture: string; file_name?: string }
  | { file: string };

/** How to clean it: fitted or not, and for a picture, how to trace it. */
export interface CleanOptions {
  /** Left out, a file on the 24 grid keeps it, any other is fitted. */
  fit?: boolean;
  /** Only for a picture. */
  trace?: TraceAsked;
}

/** The fields of a message for these options, those left out left out. */
export const cleanFields = (
  options: CleanOptions,
): Record<string, boolean | number> => ({
  ...(options.fit === undefined ? {} : { fit: options.fit }),
  ...Object.fromEntries(
    Object.entries(options.trace ?? {}).filter(
      ([, value]) => value !== undefined,
    ),
  ),
});

export const cleanLocalIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  source: IconSource,
  options: CleanOptions = {},
): Promise<LocalIconCleaned> =>
  callSpookCommand<LocalIconCleaned>(hass, "spook/local_icons/clean", {
    ...source,
    ...cleanFields(options),
  });
