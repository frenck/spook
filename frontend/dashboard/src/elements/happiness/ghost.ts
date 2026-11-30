/**
 * The ghost, for the happiness card and badge: loaded once for the page,
 * from the chunk the other cards load him from too.
 */
import type { ghostMarkup } from "../common/ghost";

export type GhostMarkup = typeof ghostMarkup;

let loading: Promise<GhostMarkup> | undefined;

export const loadGhost = (): Promise<GhostMarkup> => {
  loading ??= import("../common/ghost").then(
    (module) => module.ghostMarkup,
    (error: unknown) => {
      // Asked again by the next element, rather than never.
      loading = undefined;
      throw error;
    },
  );
  return loading;
};
