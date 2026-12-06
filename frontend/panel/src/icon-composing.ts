/**
 * Compose on the Icons tab: what the page works out itself. Spook does the
 * drawing; the browser only says what to draw, and hands along the icons
 * of a set Spook cannot read itself, the way it draws them.
 */
import type {
  ComposeDrawing,
  ComposeStep,
  ComposeStepType,
  IconRecipe,
} from "@spook/shared/websocket/local-icons-compose";
import type { IconDrawing } from "./home-assistant-icons";
import { LOCAL_PREFIX } from "./icon-browser";

/** Where composing starts: an icon, or a composed icon to change. */
export interface ComposeStart {
  base: string;
  steps?: ComposeStep[];
  /** The `my:` icon being changed, by its name: saving goes over it. */
  editing?: string;
  keywords?: string[];
}

/** An icon by its full name, like `mdi:bell` or `hue:bulb-group`. */
const FULL_NAME = /^[a-z0-9]+(?:[-_][a-z0-9]+)*:[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

/** Whether this is an icon by its full name, the way Spook takes one. */
export const isFullIconName = (icon: string): boolean =>
  icon.length <= 100 && FULL_NAME.test(icon);

/** A new step of this type, with what Material Design Icons does most. */
export const newStep = (type: ComposeStepType): ComposeStep => {
  switch (type) {
    case "badge":
      return { type, badge: "plus", corner: "bottom-right", light: false };
    case "rotate":
      return { type, angle: 90 };
    case "combine":
      return { type, icon: "", how: "beside", light: false };
    default:
      return { type };
  }
};

/**
 * A step as Spook takes it: only what its type has. An alert has no
 * corner, it always stands on the right.
 */
const tidyStep = (step: ComposeStep): ComposeStep => {
  if (step.type === "badge" && step.badge === "alert") {
    return { type: "badge", badge: "alert", light: step.light ?? false };
  }
  return step;
};

/**
 * The recipe to ask Spook for, or undefined while it is not one yet: no
 * icon to start from, or a combine that names no icon. A step that is
 * still being filled in waits; the others show.
 */
export const readyRecipe = (
  base: string,
  steps: readonly ComposeStep[],
): IconRecipe | undefined => {
  if (!isFullIconName(base)) {
    return undefined;
  }
  return {
    base,
    steps: steps
      .filter((step) => step.type !== "combine" || isFullIconName(step.icon))
      .map(tidyStep),
  };
};

/** Every icon a recipe takes, the base first, each once. */
export const recipeIcons = (recipe: IconRecipe): string[] => [
  ...new Set([
    recipe.base,
    ...recipe.steps.flatMap((step) =>
      step.type === "combine" ? [step.icon] : [],
    ),
  ]),
];

/**
 * How the browser draws the icons of a recipe, for Spook to compose from.
 * Never the `my:` ones: Spook reads those from their files. An icon the
 * browser cannot draw is left out, and Spook says which it misses.
 */
export const drawingsFor = async (
  recipe: IconRecipe,
  draw: (icon: string) => Promise<IconDrawing | undefined>,
): Promise<Record<string, ComposeDrawing>> => {
  const icons = recipeIcons(recipe).filter(
    (icon) => !icon.startsWith(`${LOCAL_PREFIX}:`),
  );
  const drawn = await Promise.all(
    icons.map(async (icon) => {
      try {
        return [icon, await draw(icon)] as const;
      } catch {
        return [icon, undefined] as const;
      }
    }),
  );

  const drawings: Record<string, ComposeDrawing> = {};
  for (const [icon, drawing] of drawn) {
    if (drawing?.path) {
      drawings[icon] = {
        path: drawing.path,
        ...(drawing.secondaryPath
          ? { secondaryPath: drawing.secondaryPath }
          : {}),
        ...(drawing.viewBox ? { viewBox: drawing.viewBox } : {}),
      };
    }
  }
  return drawings;
};

/** The name of an icon without its set: `bell` of `mdi:bell`. */
const nameOf = (icon: string): string => icon.slice(icon.indexOf(":") + 1);

/**
 * A name for what a recipe makes, the way Material Design Icons names its
 * own: `bell-off`, `database-clock`, `home-fan`. Turning and mirroring
 * change no name.
 */
export const suggestName = (recipe: IconRecipe): string => {
  const words = [nameOf(recipe.base)];
  for (const step of recipe.steps) {
    if (step.type === "off") {
      words.push("off");
    } else if (step.type === "badge") {
      words.push(step.badge);
    } else if (step.type === "combine") {
      words.push(nameOf(step.icon));
    }
  }
  return words
    .join("-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
};

/** Why a recipe makes no icon, as the panel says it. */
const REFUSAL_CODES = [
  "unknown_icon",
  "unreadable_icon",
  "no_solid",
  "empty",
  "too_big",
  "came_out_wrong",
  "own_base",
  "unavailable",
];

/**
 * The string for why a recipe makes no icon, or a save failed for that.
 * Anything else, like a command that timed out, says that asking failed.
 */
export const composeRefusalKey = (code: string): string =>
  REFUSAL_CODES.includes(code)
    ? `icons_page.compose.refusals.${code}`
    : "icons_page.compose.refusals.unknown";

/** Whether a save failed for the recipe, not for the name or the folder. */
export const isComposeRefusal = (code: string): boolean =>
  REFUSAL_CODES.includes(code);
