import { t } from "../../i18n.ts";
import type { DryRunAnswer, DryRunQuestion } from "./facts.ts";
import {
  fillIn,
  triggerKey,
  type TypedValues,
  type Value,
  valuesOf,
  type Wording,
} from "./values.ts";

const longest = 1000;

// What the person asking can fill in below an answer, and what they did. That
// stays until they put it back.
export class PretendedValues {
  private values: Value[] = [];
  private readonly typed = new Map<string, string>();
  // The person asking chose to go without a trigger.
  private noTrigger = false;

  get changed() {
    return this.typed.size > 0;
  }

  // For a question about something else.
  forget() {
    this.values = [];
    this.putAllBack();
  }

  putAllBack() {
    this.typed.clear();
    this.noTrigger = false;
  }

  putBack(key: string) {
    this.typed.delete(key);
  }

  // Whether the page sent something this value can be.
  change(key: unknown, typed: unknown) {
    const value = this.values.find((one) => one.key === key);
    if (!value?.input || typeof typed !== "string" || typed.length > longest)
      return false;
    const options = value.input.as === "choice" && value.input.options;
    if (options && !options.some((option) => option.value === typed))
      return false;

    if (value.key === triggerKey) this.noTrigger = !typed;
    // An emptied field has nothing to pretend, so it is as it is now again.
    if (typed === value.really || (!typed && !options))
      this.typed.delete(value.key);
    else this.typed.set(value.key, typed);
    return true;
  }

  // Puts what was filled in into the question, and gives what that was.
  fillIn(question: DryRunQuestion): TypedValues {
    const asked = new Map(this.typed);
    fillIn(question, this.values, asked);
    return asked;
  }

  isAsked(asked: TypedValues) {
    return (
      this.typed.size === asked.size &&
      [...this.typed].every(([key, typed]) => asked.get(key) === typed)
    );
  }

  // Takes over what there is to fill in from an answer.
  settle(answer: DryRunAnswer, wording: Wording) {
    if (answer.told !== "run") return;
    const before = this.values;
    this.values = valuesOf(answer, wording, this.typed, before);
    // A password does not come back in a field that shows its text.
    for (const { key, input } of before)
      if (
        input?.as === "password" &&
        this.values.find((value) => value.key === key)?.input?.as !== "password"
      )
        this.typed.delete(key);
  }

  // Two answers say themselves how to ask better: the trigger that was chosen
  // is gone, or there is only one to choose.
  askBetter(answer: DryRunAnswer) {
    if (answer.told === "nothing" && answer.why.code === "no_trigger_at") {
      this.typed.delete(triggerKey);
      return true;
    }
    if (answer.told !== "run" || !answer.run.asksForTrigger) return false;
    const [only, ...more] = answer.triggers;
    if (!only || more.length || only.enabled === false) return false;
    if (this.noTrigger || this.typed.has(triggerKey)) return false;
    this.typed.set(triggerKey, String(only.index));
    return true;
  }

  // How many values of the home were not real in a question. The clock is told
  // apart.
  countPretended(asked: TypedValues) {
    return this.values.filter(
      ({ key, filledIn }) =>
        asked.has(key) && !filledIn && !key.startsWith("clock "),
    ).length;
  }

  // The way the page draws them.
  rows() {
    return this.values.map(
      ({ key, label, id, input, really, notes, filledIn }) => {
        const typed = this.typed.get(key);
        const changed = filledIn ? t("Filled in") : t("Pretended");
        return {
          key,
          label,
          id,
          input,
          value: typed ?? really,
          notes,
          mark: typed === undefined ? "" : changed,
          back: t("Put back {0}", label),
        };
      },
    );
  }
}
