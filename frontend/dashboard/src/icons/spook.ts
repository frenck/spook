/**
 * The `spook:` icons: the ghost, in his moods and a few states, and the
 * icons Material Design Icons misses.
 *
 * `design/icons/icons.py` writes them a file a family, and the build cuts
 * them in chunks by the alphabet (`frontend/scripts/spook-icons.ts`). Only
 * where each chunk starts loads with the bundle. The list lives in the
 * integration too, because Spook's repairs read the same names to tell
 * `spook:ghost` from `spook:gohst`. It loads when first needed, and so do
 * the keywords in the user's language, from `design/icons/keywords/`.
 */
import { chunks } from "virtual:spook-icons";
import { defineIconSet } from "../icon-loader";

export default defineIconSet({
  prefix: "spook",
  // With the keywords in the user's language, which come in a chunk of
  // their own, next to the list.
  list: () => import("./spook/list").then((module) => module.iconList()),
  chunks,
});
