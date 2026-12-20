/**
 * When the Overview asks for a star on GitHub: once Spook proved itself, and
 * never on the first visit.
 *
 * Proved itself is one of two things. Something Spook's happiness counted
 * as failing passes now: a fix, and Spook pointed at it. Or Spook has been
 * installed for a month, and was not uninstalled in that month. Both wait
 * until the user first opened the panel a few days ago, so the first
 * visit, and the days right after, are only about the home.
 *
 * Answered, with a star or a no thanks, it never asks again.
 */
import { referralLink } from "@spook/shared/referral";
import type { HappinessMove } from "@spook/shared/websocket/happiness-list-moves";
import type { SpookStarAsk } from "@spook/shared/websocket/star-ask-get";

const DAY = 24 * 60 * 60 * 1000;

/** How long after their first visit a user can be asked. */
export const ASK_AFTER_FIRST_SEEN = 3 * DAY;

/** How long Spook is installed before that alone is proof enough. */
export const ASK_AFTER_INSTALLED = 30 * DAY;

/** Whether something that failed passes now, in any move of the happiness. */
export const fixedSomething = (moves: HappinessMove[]): boolean =>
  moves.some((move) =>
    move.checks.some(
      (check) => check.from === "failed" && check.to === "passed",
    ),
  );

/** How long ago this was, or 0 for no time at all, or one Spook cannot read. */
const since = (time: string | null, now: Date): number => {
  const then = time ? Date.parse(time) : Number.NaN;
  return Number.isNaN(then) ? 0 : now.getTime() - then;
};

/**
 * Whether this user can be asked at all, before what Spook did comes in:
 * not when they answered, and not this soon after their first visit.
 */
export const mayAskForStar = (ask: SpookStarAsk, now: Date): boolean =>
  !ask.answered && since(ask.first_seen, now) >= ASK_AFTER_FIRST_SEEN;

/** Whether Spook asks this user for a star, now. */
export const shouldAskForStar = (
  ask: SpookStarAsk,
  moves: HappinessMove[],
  now: Date,
): boolean =>
  mayAskForStar(ask, now) &&
  (fixedSomething(moves) || since(ask.installed, now) >= ASK_AFTER_INSTALLED);

/** Where the star goes. */
export const SPOOK_ON_GITHUB = referralLink("https://github.com/frenck/spook");
