/**
 * `spook/local_icons/compose`: what an icon composed from others looks
 * like. An icon to start from and steps in, the paths it makes out, never
 * an SVG file. Writes nothing. Administrators only.
 *
 * Saving is `spook/local_icons/create` with the same recipe: Spook composes
 * it again, and keeps the recipe in the file, so it opens here again.
 *
 * Fixed positions only, the way Material Design Icons places things. No
 * sizes, no nudges: anything finer is an upload.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** The badges, in the order the panel offers them. */
export const BADGES = [
  "alert",
  "plus",
  "check",
  "clock",
  "cog",
  "sync",
  "arrow-right",
  "arrow-left",
  "arrow-up",
  "arrow-down",
] as const;
export type BadgeName = (typeof BADGES)[number];

/** Where a badge goes. An alert always stands on the right. */
export const CORNERS = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left",
] as const;
export type Corner = (typeof CORNERS)[number];

/** Clockwise, in degrees. */
export const ANGLES = [90, 180, 270] as const;
export type Angle = (typeof ANGLES)[number];

/**
 * Two icons in one: side by side at half size, the second drawn over the
 * first, or the second cut out of the first with a gap.
 */
export const COMBINE_HOW = ["beside", "over", "cut"] as const;
export type CombineHow = (typeof COMBINE_HOW)[number];

export type ComposeStep =
  | { type: "off" }
  | { type: "badge"; badge: BadgeName; corner?: Corner; light?: boolean }
  | { type: "rotate"; angle: Angle }
  | { type: "mirror" }
  | { type: "flip" }
  | { type: "combine"; icon: string; how: CombineHow; light?: boolean }
  /** Everything so far becomes the light layer. */
  | { type: "light" };

export type ComposeStepType = ComposeStep["type"];

/** The steps, in the order the panel offers them. */
export const STEP_TYPES: readonly ComposeStepType[] = [
  "off",
  "badge",
  "rotate",
  "mirror",
  "flip",
  "combine",
  "light",
];

/** How many steps one icon takes. */
export const MOST_STEPS = 12;

/** How an icon is made: what it starts from, and what is done to it. */
export interface IconRecipe {
  /** Like `mdi:bell`. */
  base: string;
  steps: ComposeStep[];
}

/** How the browser draws an icon of a set Spook cannot read itself. */
export interface ComposeDrawing {
  path: string;
  secondaryPath?: string;
  viewBox?: string;
}

/** Something composing changed on its own, like shrinking a wide icon. */
export interface ComposeNote {
  code: string;
  placeholders: Record<string, string>;
}

export interface ComposedIcon {
  path: string;
  secondaryPath?: string;
  viewBox: string;
  /** How big its file is, in bytes. */
  size: number;
  notes: ComposeNote[];
}

/** Why a recipe makes no icon, like an icon there is no drawing of. */
export interface ComposeRefusal {
  code: string;
  placeholders: Record<string, string>;
  /** In English, for the log. */
  message: string;
}

/** One of the two. */
export interface ComposeAnswer {
  icon?: ComposedIcon;
  refused?: ComposeRefusal;
}

export const composeIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  recipe: IconRecipe,
  drawings?: Record<string, ComposeDrawing>,
): Promise<ComposeAnswer> =>
  callSpookCommand<ComposeAnswer>(hass, "spook/local_icons/compose", {
    recipe,
    ...(drawings && Object.keys(drawings).length ? { drawings } : {}),
  });
