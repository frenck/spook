/**
 * The dashboard of Home Assistant on this page: what Spook leans on in it.
 *
 * - `hui-root`, with `lovelace` on it: the configuration on screen and
 *   whether somebody edits it.
 * - `config-refresh` on that element: asks for the configuration again.
 * - `#view` and `.header` in it, to know what is dashboard and what is not.
 */
import { descendants } from "../inspection-elements";

interface Lovelace {
  config?: { views?: unknown[] };
  editMode?: boolean;
  setEditMode?: (editing: boolean) => void;
}

export type Root = HTMLElement & { lovelace?: Lovelace };

/** Not there while the YAML editor of Home Assistant is open. */
export const findRoot = (): Root | undefined => {
  for (const element of descendants(document)) {
    if (element.localName === "hui-root") {
      return element as Root;
    }
  }
  return undefined;
};

export const viewOf = (root?: Root) => root?.shadowRoot?.getElementById("view");

const sleep = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));

/** Waits for something to be there. Says so when it does not come. */
export const until = async <Thing>(
  look: () => Thing | undefined | false,
  time: number,
): Promise<Thing | undefined> => {
  for (const end = performance.now() + time; ; await sleep(15)) {
    const found = look();
    if (found) {
      return found;
    }
    if (performance.now() > end) {
      return undefined;
    }
  }
};

/** Until the cards are done growing, or half a second went by. */
const steady = async (): Promise<void> => {
  let last = -1;
  let calm = 0;
  await until(() => {
    const height = document.documentElement.scrollHeight;
    calm = height === last ? calm + 1 : 0;
    last = height;
    return calm >= 4;
  }, 500);
};

/**
 * Draws what the gate has now. The browser keeps the old picture until the
 * new cards are there, so nothing flashes, and nothing jumps.
 *
 * Returns whether Home Assistant went along.
 */
export const redraw = async (root: Root): Promise<boolean> => {
  const before = root.lovelace;
  const top = window.scrollY;
  let done = false;

  const swap = async () => {
    root.dispatchEvent(new CustomEvent("config-refresh"));
    done = !!(await until(() => root.lovelace !== before, 5000));
    await steady();
    window.scrollTo({ top, behavior: "instant" });
  };

  // Not while the tab is hidden: a browser skips the picture then.
  if (document.visibilityState === "visible" && document.startViewTransition) {
    const transition = document.startViewTransition(swap);
    transition.ready.catch(() => {
      // No picture this time. The dashboard is there all the same.
    });
    await transition.finished;
  } else {
    await swap();
  }
  return done;
};

/** Without this, one picture fades into the other on every letter. */
export const cutAnimations = (): void => {
  const style = document.createElement("style");
  style.textContent =
    "::view-transition-group(*),::view-transition-old(*)," +
    "::view-transition-new(*){animation:none!important}";
  document.head.append(style);
};
