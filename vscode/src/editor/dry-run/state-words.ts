import { t } from "../../i18n.ts";
import { condition } from "../why/question.ts";

// What an entity is, for the states with a plain word: what a step would do to
// it, how it is now, and that nothing changes because it is so already.
const words = {
  on: {
    becomes: (names: string) => t("Would turn on {0}.", names),
    now: () => t("It is on now."),
    already: (name: string) => t("{0} is on already.", name),
  },
  off: {
    becomes: (names: string) => t("Would turn off {0}.", names),
    now: () => t("It is off now."),
    already: (name: string) => t("{0} is off already.", name),
  },
  open: {
    becomes: (names: string) => t("Would open {0}.", names),
    now: () => t("It is open now."),
    already: (name: string) => t("{0} is open already.", name),
  },
  closed: {
    becomes: (names: string) => t("Would close {0}.", names),
    now: () => t("It is closed now."),
    already: (name: string) => t("{0} is closed already.", name),
  },
  locked: {
    becomes: (names: string) => t("Would lock {0}.", names),
    now: () => t("It is locked now."),
    already: (name: string) => t("{0} is locked already.", name),
  },
  unlocked: {
    becomes: (names: string) => t("Would unlock {0}.", names),
    now: () => t("It is unlocked now."),
    already: (name: string) => t("{0} is unlocked already.", name),
  },
};

export function stateWords(entity: Parameters<typeof condition>[0]) {
  const plain = condition(entity);
  if (plain && plain !== "unavailable") return words[plain];
}
