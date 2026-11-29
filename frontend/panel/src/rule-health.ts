/**
 * How Spook's rules are doing: how each one last looked, which ones need
 * attention, and how far a look of many rules at once has come. Plain
 * functions, so the tests need no Home Assistant.
 */
import type {
  SpookLastLook,
  SpookRule,
} from "@spook/shared/websocket/rules-list";

/**
 * What the line under a rule says. `looked` is a look with an outcome this
 * panel does not know yet, like one a newer Spook added: it looked, and
 * that is all the panel can honestly say about it.
 */
export type RuleHealth =
  | "switched_off"
  | "failed_to_set_up"
  | "looking"
  | "not_looked_yet"
  | "fine"
  | "nothing_to_look_at"
  | "could_not_look"
  | "failed"
  | "looked";

const KNOWN_OUTCOMES: ReadonlySet<string> = new Set([
  "fine",
  "nothing_to_look_at",
  "could_not_look",
  "failed",
]);

/**
 * How a rule is doing, for the line under it. `asked` is a look this page
 * asked for that has not started yet: the backend waits a moment before it
 * starts one, and the rule should not look idle meanwhile.
 */
export const healthOf = (rule: SpookRule, asked = false): RuleHealth => {
  if (rule.state === "switched_off" || rule.state === "failed_to_set_up") {
    return rule.state;
  }
  if (rule.looking || asked) {
    return "looking";
  }
  if (rule.last_look === null) {
    return "not_looked_yet";
  }

  const { outcome } = rule.last_look;
  return KNOWN_OUTCOMES.has(outcome) ? (outcome as RuleHealth) : "looked";
};

/**
 * Whether a rule needs somebody to have a look at it: its last look could
 * not be done or failed, or it never set up. A rule that looks again right
 * now still does: until that look is done, the last one is all there is.
 */
export const needsAttention = (rule: SpookRule): boolean =>
  rule.state === "failed_to_set_up" ||
  (rule.state === "set_up" &&
    (rule.last_look?.outcome === "could_not_look" ||
      rule.last_look?.outcome === "failed"));

/** When the newest look of any of these rules ended, or undefined if none did. */
export const newestLook = (rules: SpookRule[]): string | undefined => {
  let newest: string | undefined;
  let newestTime = -Infinity;
  for (const rule of rules) {
    if (!rule.last_look) {
      continue;
    }
    const time = new Date(rule.last_look.finished).getTime();
    if (time > newestTime) {
      newest = rule.last_look.finished;
      newestTime = time;
    }
  }
  return newest;
};

/**
 * Whether a rule waits for its first look, like one that waits for the
 * recorder after a start. It lets an ask for a look go, and looks once its
 * time comes.
 */
export const waitsForFirstLook = (rule: SpookRule): boolean =>
  rule.state === "set_up" && rule.last_look === null && !rule.looking;

/** How many rules run and have not looked yet, like right after a start. */
export const notLookedYet = (rules: SpookRule[]): number =>
  rules.filter((rule) => rule.state === "set_up" && rule.last_look === null)
    .length;

/**
 * A look of several rules at once, like the one "look again now" starts on
 * every rule. Looks run one after another, so most of them wait while one
 * looks.
 */
export interface LookRound {
  /** Every rule that is part of it: asked, looking, or done looking. */
  rules: ReadonlySet<string>;
  /** The ones done. Only grows: a rule that looks once more stays done. */
  done: ReadonlySet<string>;
}

/**
 * The round after these rules came in, or undefined when there is none.
 *
 * A round starts when this page asked for looks, or when more than one rule
 * looks at once, like the first look of every rule after a start. One rule
 * looking on its own, because something it looks at changed, is no round:
 * that happens all day, and would only make the page flicker.
 *
 * `asked` holds the rules this page asked that have not started yet. They
 * count from the press on: plenty of rules are done in one go, before the
 * subscription ever says they look, and would otherwise never be counted.
 */
export const followRound = (
  round: LookRound | undefined,
  rules: SpookRule[],
  asked: ReadonlySet<string>,
): LookRound | undefined => {
  const looking = new Set(
    rules
      .filter((rule) => rule.looking && rule.state === "set_up")
      .map((rule) => rule.rule_id),
  );

  if (looking.size === 0 && asked.size === 0) {
    return undefined;
  }
  if (!round && looking.size < 2 && asked.size === 0) {
    return undefined;
  }

  const all = new Set([...(round?.rules ?? []), ...looking, ...asked]);
  const done = new Set(round?.done ?? []);
  for (const ruleId of all) {
    if (!looking.has(ruleId) && !asked.has(ruleId)) {
      done.add(ruleId);
    }
  }
  return { rules: all, done };
};

/**
 * How many things Spook's label kept out of the last look of a rule. Zero
 * from a Spook that does not count them yet.
 */
export const leftOutOf = (rule: SpookRule): number => {
  const look = rule.last_look as (SpookLastLook & { left_out?: number }) | null;
  return look?.left_out ?? 0;
};
